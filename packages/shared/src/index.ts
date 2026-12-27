import { z } from 'zod';

export const Diets = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof Diets)[number];

export const DietSchema = z.enum(Diets);

export const OrderStatuses = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof OrderStatuses)[number];

export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', 'new delhi': 'delhi' };

/** Canonical dataset city name, or null if Twiggy does not serve it. */
export function resolveCity(city: string): string | null {
  const c = city.trim().toLowerCase();
  const wanted = CITY_ALIASES[c] ?? c;
  return Object.keys(CITY_CENTRES).find((k) => k.toLowerCase() === wanted) ?? null;
}

export function getCityCentre(city: string): { lat: number; lng: number } {
  const key = Object.keys(CITY_CENTRES).find(
    (c) => c.toLowerCase() === city.trim().toLowerCase()
  );
  return key ? CITY_CENTRES[key] : CITY_CENTRES.Bengaluru;
}

// Allergen synonym normalization
const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  shrimps: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  paneer: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  pistachio: 'tree_nut',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tofu: 'soy',
  egg: 'egg',
  eggs: 'egg',
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/-/g, '_');
  return ALLERGEN_SYNONYMS[cleaned] ?? cleaned;
}

export function normalizeAllergens(list: string[]): string[] {
  return [...new Set(list.map(normalizeAllergen).filter(Boolean))];
}

export interface SafetyCheckDish {
  id: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
  allergensKnown?: boolean;
}

export interface SafetyCheckUser {
  diet: string;
  allergens: string[];
}

export interface SafetyCheckResult {
  allowed: boolean;
  reasons: string[];
}

/**
 * Hard server-side safety check for diet and allergens.
 * Used at add_to_cart, preview_order, AND place_order.
 */
export function checkDishSafety(
  dish: SafetyCheckDish,
  user: SafetyCheckUser
): SafetyCheckResult {
  const reasons: string[] = [];
  const diet = (user.diet || 'nonveg').toLowerCase() as Diet;
  const vegType = (dish.vegType || '').toLowerCase();

  // Diet checks
  if (!['veg', 'egg', 'nonveg'].includes(vegType)) {
    reasons.push(`Dish "${dish.name}" has unknown diet classification.`);
  } else if (diet === 'jain') {
    if (vegType !== 'veg' || !dish.jainFriendly) {
      reasons.push(`Dish "${dish.name}" is not Jain-friendly.`);
    }
  } else if (diet === 'veg') {
    if (vegType !== 'veg') {
      reasons.push(`Dish "${dish.name}" is ${vegType}, not vegetarian.`);
    }
  } else if (diet === 'eggetarian') {
    if (vegType === 'nonveg') {
      reasons.push(`Dish "${dish.name}" is non-veg, not allowed for eggetarian diet.`);
    }
  }

  // Allergen checks
  const userAllergens = normalizeAllergens(user.allergens || []);
  if (userAllergens.length > 0) {
    if (dish.allergensKnown === false) {
      reasons.push(
        `Allergen information is unknown for "${dish.name}"; blocked for your safety.`
      );
    } else {
      const dishAllergens = normalizeAllergens(dish.allergens || []);
      for (const ua of userAllergens) {
        if (dishAllergens.includes(ua)) {
          reasons.push(`Dish "${dish.name}" contains your allergen: ${ua}.`);
        }
      }
      // Also guard egg allergen via vegType === 'egg'
      if (userAllergens.includes('egg') && vegType === 'egg' && !dishAllergens.includes('egg')) {
        reasons.push(`Dish "${dish.name}" is egg-based and conflicts with your egg allergen.`);
      }
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

/**
 * Haversine distance in km.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * ETA = prepMinutes + distanceKm / 20 km/h (converted to minutes, rounded up).
 */
export function calculateEtaMinutes(prepMinutes: number, distanceKm: number): number {
  const travelMinutes = Math.ceil((distanceKm / 20) * 60);
  return Math.max(1, prepMinutes + travelMinutes);
}

/**
 * Build status transition timestamps for an order.
 * Compressed slightly so demo/eval sees realistic progression quickly,
 * or proportional to ETA.
 */
export function buildOrderTimestamps(placedAt: Date, etaMinutes: number) {
  const totalMs = Math.max(etaMinutes, 5) * 60 * 1000;
  return {
    placedAt,
    acceptedAt: new Date(placedAt.getTime() + Math.round(totalMs * 0.1)),
    preparingAt: new Date(placedAt.getTime() + Math.round(totalMs * 0.2)),
    outAt: new Date(placedAt.getTime() + Math.round(totalMs * 0.65)),
    deliveredAt: new Date(placedAt.getTime() + totalMs),
  };
}

export function computeOrderStatus(
  order: {
    cancelledAt: Date | null;
    placedAt: Date;
    acceptedAt: Date;
    preparingAt: Date;
    outAt: Date;
    deliveredAt: Date;
  },
  now: Date = new Date()
): OrderStatus {
  if (order.cancelledAt) return 'CANCELLED';
  const t = now.getTime();
  if (t >= order.deliveredAt.getTime()) return 'DELIVERED';
  if (t >= order.outAt.getTime()) return 'OUT_FOR_DELIVERY';
  if (t >= order.preparingAt.getTime()) return 'PREPARING';
  if (t >= order.acceptedAt.getTime()) return 'ACCEPTED';
  return 'PLACED';
}

export function canCancelStatus(status: OrderStatus): boolean {
  return status === 'PLACED' || status === 'ACCEPTED';
}

/**
 * Parse "HH:MM-HH:MM" in Asia/Kolkata and combine with restaurant.isOpen.
 * Handles overnight ranges such as "18:00-02:00".
 */
export function isRestaurantOpenNow(
  isOpen: boolean,
  openHours: string,
  now: Date = new Date()
): boolean {
  if (!isOpen) return false;
  const match = openHours.trim().match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!match) return false;

  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const endMin = Number(match[3]) * 60 + Number(match[4]);

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const currentMin = hour * 60 + minute;

  if (startMin === endMin) return true; // 24-hour window
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight window (e.g. 18:00-02:00)
  return currentMin >= startMin || currentMin < endMin;
}

/**
 * Detect if the user's latest message is a clear, unambiguous confirmation ("yes").
 * Rejects questions ("yes?"), negations ("ok cancel"), and modifications ("yes but make it two").
 */
export function isClearConfirmation(message: string): boolean {
  if (message.includes('?')) return false;
  const m = message.trim().toLowerCase().replace(/[.,!]+/g, ' ').replace(/\s+/g, ' ').trim();
  // The WHOLE message must be affirmative phrases, so "ok show me something else" fails.
  const yes = '(yes|yep|yeah|yup|confirm|confirmed|go ahead|place it|place the order|place order|do it|sure|ok|okay|haan|ha|kar do|order it|proceed|please|thanks)';
  if (/^(please|thanks)( (please|thanks))*$/.test(m)) return false;
  return new RegExp(`^${yes}( ${yes})*$`).test(m);
}

export interface GateMessage {
  role: string;
  content?: unknown;
  toolInvocations?: Array<{ toolName: string; args?: any; result?: any }>;
}

/**
 * Returns null if place_order may run, otherwise the reason it is blocked.
 * The ids must come from the assistant turn just before the user's "yes",
 * so ids created in the current turn can never be used in that turn.
 */
export function orderGate(
  messages: GateMessage[],
  args: { confirmationId: string; secondConfirmationId?: string }
): string | null {
  const last = messages[messages.length - 1];
  const prev = messages[messages.length - 2];
  if (!last || last.role !== 'user' || typeof last.content !== 'string' || !isClearConfirmation(last.content)) {
    return 'The latest user message is not a clear yes.';
  }
  const calls = prev?.role === 'assistant' ? (prev.toolInvocations ?? []) : [];
  const ok = args.secondConfirmationId
    ? calls.some(
        (c) =>
          c.toolName === 'place_order' &&
          c.args?.confirmationId === args.confirmationId &&
          c.result?.details?.secondConfirmationId === args.secondConfirmationId
      )
    : calls.some((c) => c.toolName === 'preview_order' && c.result?.confirmationId === args.confirmationId);
  return ok ? null : 'Show the order preview first and wait for the user to say yes.';
}

// --- Shared Zod schemas for API & MCP ---

export const EvalTokenInputSchema = z.object({
  diet: DietSchema.default('veg'),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).default('Bengaluru'),
  budget: z.number().int().positive().optional(),
});

export const SearchRestaurantsInputSchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  query: z.string().optional(),
  openOnly: z.boolean().optional(),
  maxPriceBand: z.number().int().min(1).max(4).optional(),
  minRating: z.number().min(0).max(5).optional(),
  limit: z.number().int().min(1).max(30).default(10),
});

export const GetMenuInputSchema = z.object({
  restaurantId: z.string().min(1),
  maxPrice: z.number().int().positive().optional(),
  maxSpice: z.number().int().min(0).max(5).optional(),
  minSpice: z.number().int().min(0).max(5).optional(),
  query: z.string().optional(),
  safeOnly: z.boolean().default(false),
});

export const AddToCartInputSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(0).max(50),
});

export const PreviewOrderInputSchema = z.object({
  requestSecondConfirm: z.boolean().optional(),
});

export const PlaceOrderInputSchema = z.object({
  confirmationId: z.string().min(1),
  secondConfirmationId: z.string().optional(),
});

export const TrackOrderInputSchema = z.object({
  orderId: z.string().min(1),
});

export const CancelOrderInputSchema = z.object({
  orderId: z.string().min(1),
});
