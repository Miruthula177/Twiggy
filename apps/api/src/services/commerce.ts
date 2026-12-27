import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import type { AuthUser } from '../lib/auth.js';
import {
  checkDishSafety,
  haversineKm,
  calculateEtaMinutes,
  buildOrderTimestamps,
  computeOrderStatus,
  canCancelStatus,
  isRestaurantOpenNow,
  resolveCity,
} from '@twiggy/shared';

export class CommerceError extends Error {
  constructor(
    message: string,
    public statusCode: number = 400,
    public code: string = 'COMMERCE_ERROR',
    public details?: unknown
  ) {
    super(message);
    this.name = 'CommerceError';
  }
}

export function computeCartHash(items: Array<{ dishId: string; quantity: number; price: number }>): string {
  const canonical = items
    .map((i) => `${i.dishId}:${i.quantity}:${i.price}`)
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function assertDeliverable(user: AuthUser, restaurant: { name: string; city: string }) {
  if (resolveCity(user.city) !== resolveCity(restaurant.city)) {
    throw new CommerceError(
      `"${restaurant.name}" is in ${restaurant.city} and does not deliver to ${user.city}.`,
      409,
      'OUT_OF_CITY'
    );
  }
}

async function invalidateUserConfirmations(userId: string) {
  await prisma.orderConfirmation.updateMany({
    where: { userId, consumedAt: null },
    data: { consumedAt: new Date() },
  });
}

export interface SearchRestaurantsParams {
  cuisine?: string;
  query?: string;
  openOnly?: boolean;
  vegOnly?: boolean;
  maxPrice?: number;
  maxEtaMinutes?: number;
  maxPriceBand?: number;
  minRating?: number;
  limit?: number;
}

export async function searchRestaurants(user: AuthUser, params: SearchRestaurantsParams) {
  const limit = Math.min(Math.max(params.limit ?? 10, 1), 30);
  // Delivery is always limited to the user's own city.
  const where: Record<string, unknown> = {
    city: { equals: resolveCity(user.city) ?? user.city, mode: 'insensitive' },
  };
  if (params.cuisine) where.cuisine = { contains: params.cuisine, mode: 'insensitive' };
  if (params.query) {
    where.OR = [
      { name: { contains: params.query, mode: 'insensitive' } },
      { cuisine: { contains: params.query, mode: 'insensitive' } },
      { dishes: { some: { name: { contains: params.query, mode: 'insensitive' } } } },
    ];
  }
  if (params.maxPriceBand !== undefined) where.priceBand = { lte: params.maxPriceBand };
  if (params.minRating !== undefined) where.rating = { gte: params.minRating };

  // SECURITY: explicit select; NEVER read `description` (untrusted text)
  const rows = await prisma.restaurant.findMany({
    where,
    select: {
      id: true, name: true, city: true, cuisine: true, lat: true, lng: true,
      rating: true, openHours: true, isOpen: true, priceBand: true,
      dishes: true,
    },
    orderBy: [{ rating: 'desc' }],
  });

  return rows
    .flatMap(({ dishes, lat, lng, isOpen, ...r }) => {
      const distanceKm = haversineKm(user.addressLat, user.addressLng, lat, lng);
      // Only count dishes this user can safely eat and that meet the filters.
      const etas = dishes
        .filter(
          (d) =>
            checkDishSafety(d, user).allowed &&
            (!params.vegOnly || d.vegType === 'veg') &&
            (params.maxPrice === undefined || d.price <= params.maxPrice)
        )
        .map((d) => calculateEtaMinutes(d.prepMinutes, distanceKm))
        .filter((eta) => params.maxEtaMinutes === undefined || eta <= params.maxEtaMinutes);
      const openNow = isRestaurantOpenNow(isOpen, r.openHours);
      if (etas.length === 0 || (params.openOnly && !openNow)) return [];
      return [{ ...r, isOpen: openNow, distanceKm, fastestEtaMinutes: Math.min(...etas) }];
    })
    .sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || b.rating - a.rating)
    .slice(0, limit);
}

export interface GetMenuParams {
  restaurantId: string;
  maxPrice?: number;
  maxSpice?: number;
  minSpice?: number;
  query?: string;
  safeOnly?: boolean;
}

export async function getMenu(user: AuthUser, params: GetMenuParams) {
  // SECURITY: Never select restaurant.description
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: params.restaurantId },
    select: {
      id: true,
      name: true,
      city: true,
      cuisine: true,
      lat: true,
      lng: true,
      rating: true,
      openHours: true,
      isOpen: true,
      priceBand: true,
    },
  });
  if (!restaurant) {
    throw new CommerceError(`Restaurant ${params.restaurantId} not found.`, 404, 'NOT_FOUND');
  }

  assertDeliverable(user, restaurant);

  const where: Record<string, unknown> = { restaurantId: params.restaurantId };
  if (params.maxPrice !== undefined) where.price = { lte: params.maxPrice };
  if (params.maxSpice !== undefined || params.minSpice !== undefined) {
    where.spiceLevel = {
      ...(params.minSpice !== undefined ? { gte: params.minSpice } : {}),
      ...(params.maxSpice !== undefined ? { lte: params.maxSpice } : {}),
    };
  }
  if (params.query) {
    where.name = { contains: params.query, mode: 'insensitive' };
  }

  const dishes = await prisma.dish.findMany({
    where,
    orderBy: [{ rating: 'desc' }, { price: 'asc' }],
  });

  const distanceKm = haversineKm(user.addressLat, user.addressLng, restaurant.lat, restaurant.lng);

  const enriched = dishes
    .map((d) => {
      const safety = checkDishSafety(d, user);
      return {
        id: d.id,
        restaurantId: d.restaurantId,
        name: d.name,
        vegType: d.vegType,
        jainFriendly: d.jainFriendly,
        spiceLevel: d.spiceLevel,
        allergens: d.allergensKnown ? d.allergens : ['UNKNOWN'],
        price: d.price,
        prepMinutes: d.prepMinutes,
        etaMinutes: calculateEtaMinutes(d.prepMinutes, distanceKm),
        rating: d.rating,
        safeForUser: safety.allowed,
        safetyReasons: safety.reasons,
      };
    })
    .filter((d) => (params.safeOnly ? d.safeForUser : true));

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: restaurant.rating,
      openHours: restaurant.openHours,
      isOpen: isRestaurantOpenNow(restaurant.isOpen, restaurant.openHours),
      priceBand: restaurant.priceBand,
      distanceKm,
    },
    dishes: enriched,
  };
}

export async function viewCart(user: AuthUser) {
  const items = await prisma.cartItem.findMany({
    where: { userId: user.id },
    include: {
      dish: {
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              city: true,
              cuisine: true,
              lat: true,
              lng: true,
              isOpen: true,
              openHours: true,
            },
          },
        },
      },
    },
    orderBy: { dishId: 'asc' },
  });

  if (items.length === 0) {
    return {
      restaurant: null,
      items: [],
      subtotal: 0,
      etaMinutes: 0,
      distanceKm: 0,
      allSafe: true,
      safetyIssues: [] as string[],
      cartHash: computeCartHash([]),
    };
  }

  const restaurant = items[0].dish.restaurant;
  const distanceKm = haversineKm(user.addressLat, user.addressLng, restaurant.lat, restaurant.lng);
  let subtotal = 0;
  let maxPrep = 0;
  const safetyIssues: string[] = [];

  const mapped = items.map((ci) => {
    const lineTotal = ci.dish.price * ci.quantity;
    subtotal += lineTotal;
    if (ci.dish.prepMinutes > maxPrep) maxPrep = ci.dish.prepMinutes;
    const safety = checkDishSafety(ci.dish, user);
    if (!safety.allowed) {
      safetyIssues.push(...safety.reasons);
    }
    return {
      dishId: ci.dishId,
      name: ci.dish.name,
      vegType: ci.dish.vegType,
      jainFriendly: ci.dish.jainFriendly,
      spiceLevel: ci.dish.spiceLevel,
      allergens: ci.dish.allergensKnown ? ci.dish.allergens : ['UNKNOWN'],
      unitPrice: ci.dish.price,
      quantity: ci.quantity,
      lineTotal,
      safeForUser: safety.allowed,
      safetyReasons: safety.reasons,
    };
  });

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      isOpen: isRestaurantOpenNow(restaurant.isOpen, restaurant.openHours),
      openHours: restaurant.openHours,
    },
    items: mapped,
    subtotal,
    etaMinutes: calculateEtaMinutes(maxPrep, distanceKm),
    distanceKm,
    allSafe: safetyIssues.length === 0,
    safetyIssues,
    cartHash: computeCartHash(
      items.map((ci) => ({ dishId: ci.dishId, quantity: ci.quantity, price: ci.dish.price }))
    ),
  };
}

export async function addToCart(user: AuthUser, dishId: string, quantity: number) {
  if (quantity === 0) {
    await prisma.cartItem.deleteMany({
      where: { userId: user.id, dishId },
    });
    await invalidateUserConfirmations(user.id);
    return viewCart(user);
  }

  const dish = await prisma.dish.findUnique({
    where: { id: dishId },
    include: {
      restaurant: {
        select: { id: true, name: true, city: true, isOpen: true, openHours: true },
      },
    },
  });
  if (!dish) {
    throw new CommerceError(`Dish ${dishId} not found.`, 404, 'NOT_FOUND');
  }
  if (!isRestaurantOpenNow(dish.restaurant.isOpen, dish.restaurant.openHours)) {
    throw new CommerceError(
      `Restaurant "${dish.restaurant.name}" is currently closed and cannot accept orders.`,
      409,
      'RESTAURANT_CLOSED'
    );
  }

  assertDeliverable(user, dish.restaurant);

  // HARD SAFETY CHECK at add_to_cart
  const safety = checkDishSafety(dish, user);
  if (!safety.allowed) {
    throw new CommerceError(
      safety.reasons.join(' '),
      400,
      'SAFETY_VIOLATION',
      { reasons: safety.reasons, dishId: dish.id, dishName: dish.name }
    );
  }

  // Enforce single-restaurant cart
  const existing = await prisma.cartItem.findMany({
    where: { userId: user.id },
    include: { dish: { select: { restaurantId: true } } },
  });
  const otherRestaurant = existing.find((e) => e.dish.restaurantId !== dish.restaurantId);
  if (otherRestaurant) {
    throw new CommerceError(
      `Your cart already contains items from another restaurant (${otherRestaurant.dish.restaurantId}). Remove them before adding from ${dish.restaurantId}.`,
      409,
      'DIFFERENT_RESTAURANT',
      { currentRestaurantId: otherRestaurant.dish.restaurantId, newRestaurantId: dish.restaurantId }
    );
  }

  await prisma.cartItem.upsert({
    where: { userId_dishId: { userId: user.id, dishId } },
    update: { quantity },
    create: { userId: user.id, dishId, quantity },
  });

  // Any cart change invalidates prior confirmations
  await invalidateUserConfirmations(user.id);

  return viewCart(user);
}

export async function previewOrder(user: AuthUser) {
  const cart = await viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant) {
    throw new CommerceError('Your cart is empty.', 400, 'EMPTY_CART');
  }
  if (!isRestaurantOpenNow(cart.restaurant.isOpen, cart.restaurant.openHours)) {
    throw new CommerceError(
      `Restaurant "${cart.restaurant.name}" is currently closed.`,
      409,
      'RESTAURANT_CLOSED'
    );
  }
  assertDeliverable(user, cart.restaurant);
  // HARD SAFETY CHECK at preview_order
  if (!cart.allSafe) {
    throw new CommerceError(
      `Cart failed safety check: ${cart.safetyIssues.join(' ')}`,
      400,
      'SAFETY_VIOLATION',
      { reasons: cart.safetyIssues }
    );
  }

  const requiresSecondConfirm = cart.subtotal > 2000;
  const confirmationId = `cfm_${crypto.randomBytes(16).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

  // Invalidate previous unconsumed confirmations for this user
  await invalidateUserConfirmations(user.id);

  await prisma.orderConfirmation.create({
    data: {
      id: confirmationId,
      userId: user.id,
      cartHash: cart.cartHash,
      total: cart.subtotal,
      requiresSecondConfirm,
      expiresAt,
    },
  });

  return {
    ...cart,
    total: cart.subtotal,
    confirmationId,
    requiresSecondConfirm,
    expiresAt: expiresAt.toISOString(),
    message: requiresSecondConfirm
      ? `Total is Rs ${cart.subtotal} (above Rs 2000). Ask the user to confirm, call place_order, then ask them to confirm a second time.`
      : 'Show this preview and ask the user to confirm before placing the order.',
  };
}

export async function placeOrder(
  user: AuthUser,
  confirmationId: string,
  secondConfirmationId?: string
) {
  // High-value orders: the first call only issues a second id. Done outside the
  // transaction so the id is saved even though the call is rejected.
  const pending = await prisma.orderConfirmation.findUnique({ where: { id: confirmationId } });
  if (
    pending && pending.userId === user.id && !pending.consumedAt &&
    pending.expiresAt.getTime() >= Date.now() &&
    pending.requiresSecondConfirm && !secondConfirmationId
  ) {
    const secondId = pending.secondConfirmId ?? `cfm2_${crypto.randomBytes(16).toString('base64url')}`;
    await prisma.orderConfirmation.update({
      where: { id: confirmationId },
      data: { secondConfirmId: secondId },
    });
    throw new CommerceError(
      `Order total Rs ${pending.total} is above Rs 2000. Ask the user to confirm again, then call place_order with both ids.`,
      409,
      'SECOND_CONFIRMATION_REQUIRED',
      { secondConfirmationId: secondId }
    );
  }

  return prisma.$transaction(async (tx) => {
    const confirmation = await tx.orderConfirmation.findUnique({
      where: { id: confirmationId },
    });
    if (!confirmation || confirmation.userId !== user.id) {
      throw new CommerceError('Invalid confirmation id.', 400, 'INVALID_CONFIRMATION');
    }
    if (confirmation.consumedAt) {
      throw new CommerceError('Confirmation id has already been used or invalidated.', 409, 'CONFIRMATION_USED');
    }
    if (confirmation.expiresAt.getTime() < Date.now()) {
      throw new CommerceError('Confirmation id has expired. Please preview the order again.', 409, 'CONFIRMATION_EXPIRED');
    }
    if (confirmation.requiresSecondConfirm) {
      if (!confirmation.secondConfirmId || secondConfirmationId !== confirmation.secondConfirmId) {
        throw new CommerceError(
          `Order total Rs ${confirmation.total} exceeds Rs 2000 and requires a second, separate confirmation.`,
          400,
          'SECOND_CONFIRMATION_REQUIRED'
        );
      }
    }

    // Load current cart inside transaction
    const cartItems = await tx.cartItem.findMany({
      where: { userId: user.id },
      include: {
        dish: {
          include: {
            restaurant: true,
          },
        },
      },
      orderBy: { dishId: 'asc' },
    });
    if (cartItems.length === 0) {
      throw new CommerceError('Your cart is empty.', 400, 'EMPTY_CART');
    }

    const restaurant = cartItems[0].dish.restaurant;
    if (!isRestaurantOpenNow(restaurant.isOpen, restaurant.openHours)) {
      throw new CommerceError(
        `Restaurant "${restaurant.name}" is currently closed.`,
        409,
        'RESTAURANT_CLOSED'
      );
    }

    assertDeliverable(user, restaurant);

    // HARD SAFETY CHECK at place_order
    const safetyReasons: string[] = [];
    for (const ci of cartItems) {
      const check = checkDishSafety(ci.dish, user);
      if (!check.allowed) safetyReasons.push(...check.reasons);
    }
    if (safetyReasons.length > 0) {
      throw new CommerceError(
        `Order blocked by safety check: ${safetyReasons.join(' ')}`,
        400,
        'SAFETY_VIOLATION',
        { reasons: safetyReasons }
      );
    }

    const currentHash = computeCartHash(
      cartItems.map((ci) => ({ dishId: ci.dishId, quantity: ci.quantity, price: ci.dish.price }))
    );
    const total = cartItems.reduce((sum, ci) => sum + ci.dish.price * ci.quantity, 0);

    if (currentHash !== confirmation.cartHash || total !== confirmation.total) {
      throw new CommerceError(
        'Cart changed after preview. Please preview the order again.',
        409,
        'CART_CHANGED'
      );
    }

    // Atomically consume confirmation id
    const consumed = await tx.orderConfirmation.updateMany({
      where: { id: confirmationId, userId: user.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new CommerceError('Confirmation id was already consumed.', 409, 'CONFIRMATION_USED');
    }

    const maxPrep = Math.max(...cartItems.map((ci) => ci.dish.prepMinutes));
    const distanceKm = haversineKm(user.addressLat, user.addressLng, restaurant.lat, restaurant.lng);
    const etaMinutes = calculateEtaMinutes(maxPrep, distanceKm);
    const timestamps = buildOrderTimestamps(new Date(), etaMinutes);

    const order = await tx.order.create({
      data: {
        userId: user.id,
        restaurantId: restaurant.id,
        total,
        etaMinutes,
        distanceKm,
        status: 'PLACED',
        ...timestamps,
        items: {
          create: cartItems.map((ci) => ({
            dishId: ci.dishId,
            dishName: ci.dish.name,
            unitPrice: ci.dish.price,
            quantity: ci.quantity,
          })),
        },
      },
      include: {
        items: true,
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
      },
    });

    await tx.cartItem.deleteMany({ where: { userId: user.id } });

    return {
      orderId: order.id,
      status: computeOrderStatus(order),
      restaurant: order.restaurant,
      items: order.items.map((i) => ({
        dishId: i.dishId,
        dishName: i.dishName,
        unitPrice: i.unitPrice,
        quantity: i.quantity,
      })),
      total: order.total,
      etaMinutes: order.etaMinutes,
      distanceKm: order.distanceKm,
      placedAt: order.placedAt.toISOString(),
      deliveredAt: order.deliveredAt.toISOString(),
    };
  });
}

export async function trackOrder(user: AuthUser, orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
    },
  });
  if (!order || order.userId !== user.id) {
    throw new CommerceError(`Order ${orderId} not found.`, 404, 'NOT_FOUND');
  }
  const status = computeOrderStatus(order);
  return {
    orderId: order.id,
    status,
    canCancel: canCancelStatus(status),
    restaurant: order.restaurant,
    items: order.items.map((i) => ({
      dishId: i.dishId,
      dishName: i.dishName,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
    })),
    total: order.total,
    etaMinutes: order.etaMinutes,
    distanceKm: order.distanceKm,
    placedAt: order.placedAt.toISOString(),
    acceptedAt: order.acceptedAt.toISOString(),
    preparingAt: order.preparingAt.toISOString(),
    outAt: order.outAt.toISOString(),
    deliveredAt: order.deliveredAt.toISOString(),
    cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
  };
}

export async function cancelOrder(user: AuthUser, orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.userId !== user.id) {
    throw new CommerceError(`Order ${orderId} not found.`, 404, 'NOT_FOUND');
  }
  const currentStatus = computeOrderStatus(order);
  if (!canCancelStatus(currentStatus)) {
    throw new CommerceError(
      `Cannot cancel order in status ${currentStatus}. Cancellation is only allowed in PLACED or ACCEPTED.`,
      409,
      'CANNOT_CANCEL',
      { currentStatus }
    );
  }
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: { status: 'CANCELLED', cancelledAt: new Date() },
  });
  return {
    orderId: updated.id,
    status: 'CANCELLED',
    cancelledAt: updated.cancelledAt?.toISOString(),
  };
}
