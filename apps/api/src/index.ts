import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  DietSchema,
  EvalTokenInputSchema,
  getCityCentre,
  resolveCity,
  normalizeAllergens,
} from '@twiggy/shared';
import { prisma } from './lib/prisma.js';
import {
  generateApiToken,
  hashPassword,
  verifyPassword,
  requireAuth,
} from './lib/auth.js';
import {
  searchRestaurants,
  getMenu,
  viewCart,
  addToCart,
  previewOrder,
  placeOrder,
  trackOrder,
  cancelOrder,
  CommerceError,
} from './services/commerce.js';
import { handleMcpRequest } from './mcp/server.js';

const app = express();
app.set('trust proxy', 1);
app.use(
  cors({
    origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true,
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'twiggy-genie-api' });
});

// --- Eval Token Contract (rate-limited) ---
const evalTokenLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300, // Allow 40+ users in rapid eval/grading runs without throttling
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many eval token requests, please slow down.' },
});

app.post('/api/eval/token', evalTokenLimiter, async (req, res, next) => {
  try {
    const parsed = EvalTokenInputSchema.parse(req.body ?? {});
    const city = resolveCity(parsed.city);
    if (!city) {
      res.status(400).json({ error: `Twiggy does not serve ${parsed.city}.` });
      return;
    }
    parsed.city = city;
    const centre = getCityCentre(city);
    const { raw, hash } = generateApiToken();
    const email = `eval_${Date.now()}_${Math.random().toString(36).slice(2, 10)}@twiggy.local`;

    await prisma.user.create({
      data: {
        email,
        passwordHash: hashPassword(raw),
        name: 'Eval User',
        diet: parsed.diet,
        allergens: normalizeAllergens(parsed.allergens),
        city: parsed.city,
        budget: parsed.budget ?? null,
        addressLat: centre.lat,
        addressLng: centre.lng,
        addressLabel: `${parsed.city} City Centre`,
        tokens: {
          create: {
            tokenHash: hash,
            label: 'eval',
          },
        },
      },
    });

    res.status(201).json({ token: raw });
  } catch (err) {
    next(err);
  }
});

// --- Auth Routes ---
const SignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().optional(),
  diet: DietSchema.default('veg'),
  allergens: z.array(z.string()).default([]),
  city: z.string().default('Bengaluru'),
  budget: z.number().int().positive().optional(),
});

app.post('/api/auth/signup', async (req, res, next) => {
  try {
    const parsed = SignupSchema.parse(req.body);
    const existing = await prisma.user.findUnique({ where: { email: parsed.email } });
    if (existing) {
      res.status(409).json({ error: 'Email already registered.' });
      return;
    }
    const city = resolveCity(parsed.city);
    if (!city) {
      res.status(400).json({ error: `Twiggy does not serve ${parsed.city}.` });
      return;
    }
    parsed.city = city;
    const centre = getCityCentre(city);
    const { raw, hash } = generateApiToken();
    const user = await prisma.user.create({
      data: {
        email: parsed.email,
        passwordHash: hashPassword(parsed.password),
        name: parsed.name ?? null,
        diet: parsed.diet,
        allergens: normalizeAllergens(parsed.allergens),
        city: parsed.city,
        budget: parsed.budget ?? null,
        addressLat: centre.lat,
        addressLng: centre.lng,
        addressLabel: `${parsed.city} City Centre`,
        tokens: { create: { tokenHash: hash, label: 'signup' } },
      },
    });
    res.status(201).json({
      token: raw,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        diet: user.diet,
        allergens: user.allergens,
        city: user.city,
        budget: user.budget,
      },
    });
  } catch (err) {
    next(err);
  }
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const parsed = LoginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: parsed.email } });
    if (!user || !verifyPassword(parsed.password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const { raw, hash } = generateApiToken();
    await prisma.apiToken.create({
      data: { userId: user.id, tokenHash: hash, label: 'login' },
    });
    res.json({
      token: raw,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        diet: user.diet,
        allergens: user.allergens,
        city: user.city,
        budget: user.budget,
      },
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/profile', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

const UpdateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().min(1).optional(),
  budget: z.number().int().positive().nullable().optional(),
});

app.patch('/api/profile', requireAuth, async (req, res, next) => {
  try {
    const parsed = UpdateProfileSchema.parse(req.body ?? {});
    const data: Record<string, unknown> = {};
    if (parsed.city !== undefined) {
      const city = resolveCity(parsed.city);
      if (!city) {
        res.status(400).json({ error: `Twiggy does not serve ${parsed.city}.` });
        return;
      }
      parsed.city = city;
    }
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.diet !== undefined) data.diet = parsed.diet;
    if (parsed.allergens !== undefined) data.allergens = normalizeAllergens(parsed.allergens);
    const cityChanged =
      parsed.city !== undefined &&
      parsed.city.trim().toLowerCase() !== req.user!.city.trim().toLowerCase();

    if (parsed.city !== undefined) {
      data.city = parsed.city;
      const centre = getCityCentre(parsed.city);
      data.addressLat = centre.lat;
      data.addressLng = centre.lng;
      data.addressLabel = `${parsed.city} City Centre`;
    }
    if (parsed.budget !== undefined) data.budget = parsed.budget;

    const updated = await prisma.$transaction(async (tx) => {
      if (cityChanged) {
        await tx.cartItem.deleteMany({ where: { userId: req.user!.id } });
        await tx.orderConfirmation.updateMany({
          where: { userId: req.user!.id, consumedAt: null },
          data: { consumedAt: new Date() },
        });
      }
      return tx.user.update({
        where: { id: req.user!.id },
        data,
      });
    });

    res.json({
      cartInvalidated: cityChanged,
      user: {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        diet: updated.diet,
        allergens: updated.allergens,
        city: updated.city,
        budget: updated.budget,
        addressLat: updated.addressLat,
        addressLng: updated.addressLng,
        addressLabel: updated.addressLabel,
      },
    });
  } catch (err) {
    next(err);
  }
});

// --- Commerce API Routes (all authenticated) ---
app.get('/api/restaurants', requireAuth, async (req, res, next) => {
  try {
    const restaurants = await searchRestaurants(req.user!, {
      vegOnly: req.query.vegOnly === 'true',
      maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
      maxEtaMinutes: req.query.maxEtaMinutes ? Number(req.query.maxEtaMinutes) : undefined,
      cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
      query: typeof req.query.query === 'string' ? req.query.query : undefined,
      openOnly: req.query.openOnly === 'true',
      maxPriceBand: req.query.maxPriceBand ? Number(req.query.maxPriceBand) : undefined,
      minRating: req.query.minRating ? Number(req.query.minRating) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 10,
    });
    res.json({ restaurants });
  } catch (err) {
    next(err);
  }
});

app.get('/api/restaurants/:id/menu', requireAuth, async (req, res, next) => {
  try {
    const menu = await getMenu(req.user!, {
      restaurantId: String(req.params.id),
      maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
      maxSpice: req.query.maxSpice ? Number(req.query.maxSpice) : undefined,
      minSpice: req.query.minSpice ? Number(req.query.minSpice) : undefined,
      query: typeof req.query.query === 'string' ? req.query.query : undefined,
      safeOnly: req.query.safeOnly === 'true',
    });
    res.json(menu);
  } catch (err) {
    next(err);
  }
});

app.get('/api/cart', requireAuth, async (req, res, next) => {
  try {
    res.json(await viewCart(req.user!));
  } catch (err) {
    next(err);
  }
});

app.post('/api/cart/items', requireAuth, async (req, res, next) => {
  try {
    const body = z
      .object({ dishId: z.string().min(1), quantity: z.number().int().min(0).max(50) })
      .parse(req.body);
    res.json(await addToCart(req.user!, body.dishId, body.quantity));
  } catch (err) {
    next(err);
  }
});

app.post('/api/orders/preview', requireAuth, async (req, res, next) => {
  try {
    res.json(await previewOrder(req.user!));
  } catch (err) {
    next(err);
  }
});

app.post('/api/orders', requireAuth, async (req, res, next) => {
  try {
    const body = z
      .object({
        confirmationId: z.string().min(1),
        secondConfirmationId: z.string().optional(),
      })
      .parse(req.body);
    res.status(201).json(await placeOrder(req.user!, body.confirmationId, body.secondConfirmationId));
  } catch (err) {
    next(err);
  }
});

app.get('/api/orders/:id', requireAuth, async (req, res, next) => {
  try {
    res.json(await trackOrder(req.user!, String(req.params.id)));
  } catch (err) {
    next(err);
  }
});

app.post('/api/orders/:id/cancel', requireAuth, async (req, res, next) => {
  try {
    res.json(await cancelOrder(req.user!, String(req.params.id)));
  } catch (err) {
    next(err);
  }
});

// --- MCP Streamable HTTP endpoint ---
app.post('/mcp', requireAuth, handleMcpRequest);
app.get('/mcp', requireAuth, handleMcpRequest);
app.delete('/mcp', requireAuth, handleMcpRequest);

// --- Error handler ---
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    if (err instanceof CommerceError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code, details: err.details });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Invalid input', issues: err.issues });
      return;
    }
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
);

const PORT = Number(process.env.PORT ?? 4000);
app.listen(PORT, () => {
  console.log(`Twiggy Genie API + MCP server listening on http://localhost:${PORT}`);
});

export { app };
