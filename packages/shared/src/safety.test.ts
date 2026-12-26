import { describe, it, expect } from 'vitest';
import {
  normalizeAllergen,
  checkDishSafety,
  calculateEtaMinutes,
  buildOrderTimestamps,
  computeOrderStatus,
  canCancelStatus,
  isClearConfirmation,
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
  it('accepts clear yes and rejects negations or ambiguous text', () => {
    expect(isClearConfirmation('yes')).toBe(true);
    expect(isClearConfirmation('Yes, place the order')).toBe(true);
    expect(isClearConfirmation('haan kar do')).toBe(true);
    expect(isClearConfirmation('no, cancel')).toBe(false);
    expect(isClearConfirmation('make it two')).toBe(false);
    expect(isClearConfirmation('maybe later')).toBe(false);
  });
});
