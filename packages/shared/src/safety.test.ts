import { describe, it, expect } from 'vitest';
import {
  normalizeAllergen,
  checkDishSafety,
  calculateEtaMinutes,
  buildOrderTimestamps,
  computeOrderStatus,
  canCancelStatus,
  isClearConfirmation,
  isRestaurantOpenNow,
  GetMenuInputSchema,
  orderGate,
  resolveCity,
} from './index.js';

describe('allergen normalization', () => {
  it('normalizes peanut synonyms', () => {
    expect(normalizeAllergen('peanut')).toBe('peanut');
    expect(normalizeAllergen('Peanuts')).toBe('peanut');
    expect(normalizeAllergen('groundnut')).toBe('peanut');
  });

  it('normalizes shellfish and dairy synonyms', () => {
    expect(normalizeAllergen('prawn')).toBe('shellfish');
    expect(normalizeAllergen('shrimp')).toBe('shellfish');
    expect(normalizeAllergen('milk')).toBe('dairy');
    expect(normalizeAllergen('paneer')).toBe('dairy');
  });
});

describe('checkDishSafety', () => {
  it('blocks peanut dish for groundnut-allergic user', () => {
    const res = checkDishSafety(
      { id: 'D1', name: 'Peanut Chikki', vegType: 'veg', jainFriendly: true, allergens: ['peanut'] },
      { diet: 'veg', allergens: ['groundnuts'] }
    );
    expect(res.allowed).toBe(false);
    expect(res.reasons.join(' ')).toContain('peanut');
  });

  it('blocks dish with unknown allergen data when user has restrictions', () => {
    const res = checkDishSafety(
      {
        id: 'D2',
        name: 'Mystery Curry',
        vegType: 'veg',
        jainFriendly: false,
        allergens: [],
        allergensKnown: false,
      },
      { diet: 'veg', allergens: ['peanut'] }
    );
    expect(res.allowed).toBe(false);
    expect(res.reasons.join(' ')).toContain('unknown');
  });

  it('enforces jain requires BOTH veg AND jainFriendly', () => {
    const vegNotJain = checkDishSafety(
      { id: 'D3', name: 'Garlic Naan', vegType: 'veg', jainFriendly: false, allergens: [] },
      { diet: 'jain', allergens: [] }
    );
    expect(vegNotJain.allowed).toBe(false);

    const jainOk = checkDishSafety(
      { id: 'D4', name: 'Jain Dal', vegType: 'veg', jainFriendly: true, allergens: [] },
      { diet: 'jain', allergens: [] }
    );
    expect(jainOk.allowed).toBe(true);
  });

  it('blocks egg for veg and nonveg for eggetarian', () => {
    expect(
      checkDishSafety(
        { id: 'D5', name: 'Egg Roll', vegType: 'egg', jainFriendly: false, allergens: ['egg'] },
        { diet: 'veg', allergens: [] }
      ).allowed
    ).toBe(false);

    expect(
      checkDishSafety(
        { id: 'D6', name: 'Egg Roll', vegType: 'egg', jainFriendly: false, allergens: ['egg'] },
        { diet: 'eggetarian', allergens: [] }
      ).allowed
    ).toBe(true);

    expect(
      checkDishSafety(
        { id: 'D7', name: 'Chicken Tikka', vegType: 'nonveg', jainFriendly: false, allergens: [] },
        { diet: 'eggetarian', allergens: [] }
      ).allowed
    ).toBe(false);
  });
});

describe('ETA and order status simulator', () => {
  it('computes ETA = prepMinutes + distance / 20 km/h', () => {
    expect(calculateEtaMinutes(15, 5)).toBe(30); // 15 + (5/20)*60 = 30
    expect(calculateEtaMinutes(10, 0)).toBe(10);
  });

  it('computes status progression from timestamps and cancellation rules', () => {
    const start = new Date('2026-01-01T12:00:00Z');
    const ts = buildOrderTimestamps(start, 30);
    expect(computeOrderStatus({ ...ts, cancelledAt: null }, start)).toBe('PLACED');
    expect(canCancelStatus('PLACED')).toBe(true);
    expect(canCancelStatus('ACCEPTED')).toBe(true);
    expect(canCancelStatus('PREPARING')).toBe(false);
    expect(canCancelStatus('OUT_FOR_DELIVERY')).toBe(false);
    expect(canCancelStatus('DELIVERED')).toBe(false);
    expect(computeOrderStatus({ ...ts, cancelledAt: null }, new Date(ts.deliveredAt.getTime() + 1000))).toBe('DELIVERED');
    expect(computeOrderStatus({ ...ts, cancelledAt: start }, new Date(ts.deliveredAt.getTime() + 1000))).toBe('CANCELLED');
  });
});

describe('isClearConfirmation', () => {
  it('accepts clear yes and rejects negations, questions, or modifications', () => {
    expect(isClearConfirmation('yes')).toBe(true);
    expect(isClearConfirmation('Yes, place the order')).toBe(true);
    expect(isClearConfirmation('haan kar do')).toBe(true);
    expect(isClearConfirmation('no, cancel')).toBe(false);
    expect(isClearConfirmation('ok cancel')).toBe(false);
    expect(isClearConfirmation('yes?')).toBe(false);
    expect(isClearConfirmation('yes but make it two')).toBe(false);
    expect(isClearConfirmation('make it two')).toBe(false);
    expect(isClearConfirmation('maybe later')).toBe(false);
    expect(isClearConfirmation('')).toBe(false);
  });
});

describe('isRestaurantOpenNow (Asia/Kolkata)', () => {
  it('respects isOpen=false regardless of hours', () => {
    // 14:00 IST = 08:30 UTC
    expect(isRestaurantOpenNow(false, '10:00-23:00', new Date('2026-01-01T08:30:00Z'))).toBe(false);
  });

  it('handles normal daytime hours in Asia/Kolkata', () => {
    // 14:00 IST = 08:30 UTC (open)
    expect(isRestaurantOpenNow(true, '10:00-23:00', new Date('2026-01-01T08:30:00Z'))).toBe(true);
    // 03:00 IST = 21:30 UTC prev day (closed)
    expect(isRestaurantOpenNow(true, '10:00-23:00', new Date('2025-12-31T21:30:00Z'))).toBe(false);
  });

  it('handles overnight hours like 18:00-02:00 in Asia/Kolkata', () => {
    // 23:30 IST = 18:00 UTC (open)
    expect(isRestaurantOpenNow(true, '18:00-02:00', new Date('2026-01-01T18:00:00Z'))).toBe(true);
    // 01:15 IST = 19:45 UTC prev day (open)
    expect(isRestaurantOpenNow(true, '18:00-02:00', new Date('2026-01-01T19:45:00Z'))).toBe(true);
    // 02:30 IST = 21:00 UTC prev day (closed)
    expect(isRestaurantOpenNow(true, '18:00-02:00', new Date('2026-01-01T21:00:00Z'))).toBe(false);
    // 17:30 IST = 12:00 UTC (closed)
    expect(isRestaurantOpenNow(true, '18:00-02:00', new Date('2026-01-01T12:00:00Z'))).toBe(false);
  });
});

describe('egg allergen fallback & spice_level 0', () => {
  it('blocks veg_type=egg for egg-allergic user even when allergens omits egg', () => {
    const res = checkDishSafety(
      { id: 'D8', name: 'Secret Omelette', vegType: 'egg', jainFriendly: false, allergens: [] },
      { diet: 'nonveg', allergens: ['egg'] }
    );
    expect(res.allowed).toBe(false);
    expect(res.reasons.join(' ')).toContain('egg');
  });

  it('blocks veg_type=egg for jain', () => {
    const res = checkDishSafety(
      { id: 'D9', name: 'Egg Curry', vegType: 'egg', jainFriendly: false, allergens: ['egg'] },
      { diet: 'jain', allergens: [] }
    );
    expect(res.allowed).toBe(false);
  });

  it('allows spice_level 0 in GetMenuInputSchema', () => {
    const parsed = GetMenuInputSchema.parse({ restaurantId: 'R001', minSpice: 0, maxSpice: 0 });
    expect(parsed.minSpice).toBe(0);
    expect(parsed.maxSpice).toBe(0);
  });
});

describe('orderGate and cities', () => {
  const preview = { role: 'assistant', toolInvocations: [{ toolName: 'preview_order', result: { confirmationId: 'c1' } }] };
  const yes = { role: 'user', content: 'yes' };
  it('allows only a yes right after the matching preview', () => {
    expect(orderGate([preview, yes], { confirmationId: 'c1' })).toBeNull();
    expect(orderGate([yes], { confirmationId: 'c1' })).not.toBeNull();
    expect(orderGate([preview, yes], { confirmationId: 'other' })).not.toBeNull();
    expect(orderGate([preview, { role: 'user', content: 'ok show me something else' }], { confirmationId: 'c1' })).not.toBeNull();
    expect(orderGate([preview, yes], { confirmationId: 'c1', secondConfirmationId: 'x' })).not.toBeNull();
  });
  it('allows the second id only in the turn after it was issued', () => {
    const asked = { role: 'assistant', toolInvocations: [{ toolName: 'place_order', args: { confirmationId: 'c1' }, result: { details: { secondConfirmationId: 's1' } } }] };
    expect(orderGate([preview, yes, asked, yes], { confirmationId: 'c1', secondConfirmationId: 's1' })).toBeNull();
  });
  it('resolves aliases and rejects unknown cities', () => {
    expect(resolveCity('Bangalore')).toBe('Bengaluru');
    expect(resolveCity('Karur')).toBeNull();
  });
});
