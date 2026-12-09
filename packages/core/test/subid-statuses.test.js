import { describe, it, expect } from 'vitest';
import { createSubid, isValidSubid, createSecretKey } from '../src/subid.js';
import { checkTransition, isKnownStatus } from '../src/statuses.js';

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

describe('status transitions (v0.1)', () => {
  it('knows lead and sale only', () => {
    expect(isKnownStatus('lead')).toBe(true);
    expect(isKnownStatus('sale')).toBe(true);
    expect(isKnownStatus('rejected')).toBe(false);
  });

  it('allows lead → sale', () => {
    expect(checkTransition('lead', 'sale')).toBe('allowed');
  });

  it('refuses sale → lead', () => {
    expect(checkTransition('sale', 'lead')).toBe('refused');
  });

  it('reports a repeat of the same status', () => {
    expect(checkTransition('lead', 'lead')).toBe('same');
    expect(checkTransition('sale', 'sale')).toBe('same');
  });
});
