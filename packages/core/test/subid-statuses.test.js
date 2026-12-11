import { describe, it, expect } from 'vitest';
import { createSubid, isValidSubid, createSecretKey } from '../src/subid.js';
import { DEFAULT_TYPES, checkTransition, isKnownStatus } from '../src/statuses.js';

describe('subid', () => {
  it('is 12 lowercase letters or digits', () => {
    for (let i = 0; i < 500; i++) {
      const s = createSubid();
      expect(s).toMatch(/^[0-9a-z]{12}$/);
      expect(isValidSubid(s)).toBe(true);
    }
  });

  it('is practically unique', () => {
    const set = new Set(Array.from({ length: 10000 }, () => createSubid()));
    expect(set.size).toBe(10000);
  });

  it('rejects malformed values', () => {
    expect(isValidSubid('ABCDEFGHIJKL')).toBe(false);
    expect(isValidSubid('short')).toBe(false);
    expect(isValidSubid(undefined)).toBe(false);
  });

  it('creates 16-character secret keys', () => {
    expect(createSecretKey()).toMatch(/^[0-9A-Za-z]{16}$/);
  });
});

describe('status transitions (v0.2)', () => {
  const types = DEFAULT_TYPES;

  it('knows the four statuses', () => {
    for (const s of ['lead', 'sale', 'rejected', 'trash']) expect(isKnownStatus(types, s)).toBe(true);
    expect(isKnownStatus(types, 'bogus')).toBe(false);
  });

  it('allows lead → sale / rejected / trash, sale → rejected and rejected → sale', () => {
    for (const to of ['sale', 'rejected', 'trash']) expect(checkTransition(types, 'lead', to)).toBe('allowed');
    expect(checkTransition(types, 'sale', 'rejected')).toBe('allowed');
    expect(checkTransition(types, 'rejected', 'sale')).toBe('allowed');
  });

  it('refuses sale → lead and anything out of trash', () => {
    expect(checkTransition(types, 'sale', 'lead')).toBe('refused');
    for (const to of ['lead', 'sale', 'rejected']) expect(checkTransition(types, 'trash', to)).toBe('refused');
  });

  it('reports the same status as "same"', () => {
    expect(checkTransition(types, 'lead', 'lead')).toBe('same');
  });

  it('follows an edited table', () => {
    expect(checkTransition({ lead: { next_statuses: [] } }, 'lead', 'sale')).toBe('refused');
  });
});
