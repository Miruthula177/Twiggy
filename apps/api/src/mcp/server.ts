import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../lib/auth.js';
import {
  searchRestaurants,
  getMenu,
  addToCart,
  viewCart,
  previewOrder,
  placeOrder,
  trackOrder,
  cancelOrder,
  CommerceError,
} from '../services/commerce.js';

function okResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function errResult(err: unknown) {
  const message =
    err instanceof CommerceError
      ? err.message
      : err instanceof Error
        ? err.message
        : 'Unexpected error';
  const code = err instanceof CommerceError ? err.code : 'INTERNAL_ERROR';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: message, code }) }],
  };
}

/**
 * Create a per-request MCP server bound strictly to the authenticated user.
 * SECURITY: userId is NEVER accepted as a tool argument.
 */
export function createMcpServerForUser(user: AuthUser): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search restaurants by city, cuisine, name query, open status, price band, or minimum rating. Descriptions are omitted for safety.',
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        query: z.string().optional(),
        openOnly: z.boolean().optional(),
        maxPriceBand: z.number().int().min(1).max(4).optional(),
        minRating: z.number().min(0).max(5).optional(),
        limit: z.number().int().min(1).max(30).default(10),
      },
    },
    async (args) => {
      try {
        const restaurants = await searchRestaurants(user, args);
        return okResult({ restaurants, count: restaurants.length });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Get the menu for a restaurant by id (e.g. R001). Includes diet, allergen, spice level, price, prep time, ETA, and safety compatibility for the authenticated user.',
      inputSchema: {
        restaurantId: z.string().min(1),
        maxPrice: z.number().int().positive().optional(),
        maxSpice: z.number().int().min(0).max(5).optional(),
        minSpice: z.number().int().min(0).max(5).optional(),
        query: z.string().optional(),
        safeOnly: z.boolean().default(false),
      },
    },
    async (args) => {
      try {
        const menu = await getMenu(user, args);
        return okResult(menu);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add or Update Cart Item',
      description:
        'Set the quantity of a dish in the authenticated user cart (quantity=0 removes it). Enforces single-restaurant cart, open restaurant, diet, and allergen rules.',
      inputSchema: {
        dishId: z.string().min(1),
        quantity: z.number().int().min(0).max(50),
      },
    },
    async (args) => {
      try {
        const cart = await addToCart(user, args.dishId, args.quantity);
        return okResult(cart);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current cart, subtotal, ETA, and safety status for the authenticated user.',
      inputSchema: {},
    },
    async () => {
      try {
        const cart = await viewCart(user);
        return okResult(cart);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Generate a cart preview and a single-use confirmationId tied to the cart hash and total (expires in 5 minutes). Orders above Rs 2000 require a second confirmation.',
      inputSchema: {
        requestSecondConfirm: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const preview = await previewOrder(user, args.requestSecondConfirm ?? false);
        return okResult(preview);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place the order using the confirmationId returned by preview_order. For orders above Rs 2000, secondConfirmationId is also required. Consumes confirmation atomically.',
      inputSchema: {
        confirmationId: z.string().min(1),
        secondConfirmationId: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const order = await placeOrder(user, args.confirmationId, args.secondConfirmationId);
        return okResult(order);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description: 'Track an order status (computed from timestamps) for the authenticated user.',
      inputSchema: {
        orderId: z.string().min(1),
      },
    },
    async (args) => {
      try {
        const order = await trackOrder(user, args.orderId);
        return okResult(order);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an order for the authenticated user. Only allowed in PLACED or ACCEPTED status.',
      inputSchema: {
        orderId: z.string().min(1),
      },
    },
    async (args) => {
      try {
        const result = await cancelOrder(user, args.orderId);
        return okResult(result);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  return server;
}

/**
 * Stateless Streamable HTTP handler for /mcp.
 * Each request creates a fresh transport + McpServer bound to req.user.
 */
export async function handleMcpRequest(req: Request, res: Response) {
  const user = req.user;
  if (!user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const server = createMcpServerForUser(user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('MCP request error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'MCP internal error' });
    }
  }
}
