import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { prisma } from './prisma.js';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function generateApiToken(): { raw: string; hash: string } {
  const raw = `tg_${crypto.randomBytes(24).toString('base64url')}`;
  const hash = hashToken(raw);
  return { raw, hash };
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  diet: string;
  allergens: string[];
  city: string;
  budget: number | null;
  addressLat: number;
  addressLng: number;
  addressLabel: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function authenticateToken(rawToken: string | undefined): Promise<AuthUser | null> {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const apiToken = await prisma.apiToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (!apiToken) return null;
  // Fire-and-forget lastUsed update
  prisma.apiToken
    .update({ where: { id: apiToken.id }, data: { lastUsed: new Date() } })
    .catch(() => {});
  const u = apiToken.user;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    diet: u.diet,
    allergens: u.allergens,
    city: u.city,
    budget: u.budget,
    addressLat: u.addressLat,
    addressLng: u.addressLng,
    addressLabel: u.addressLabel,
  };
}

export function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header) return undefined;
  const [scheme, value] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !value) return undefined;
  return value.trim();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const raw = extractBearer(req);
    const user = await authenticateToken(raw);
    if (!user) {
      res.status(401).json({ error: 'Unauthorized: valid bearer token required.' });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}
