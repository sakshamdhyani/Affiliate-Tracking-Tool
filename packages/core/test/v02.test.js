import { describe, expect, it } from 'vitest';
import { isPayable, mapParams, mergeMappings, parseConversionCsv, parseCsv, pickPayoutRule } from '../src/index.js';

describe('parameter mapping', () => {
  const mapping = mergeMappings(
    [{ param: 'click_id', field: 'external_id' }, { param: 'aff_sub', field: 'sub_id_2' }],
    [{ param: 'aff_sub', field: 'sub_id_3' }, { param: 'bad', field: 'not_a_field' }],
  );

  it('campaign rows win over source rows; unknown fields are dropped', () => {
    expect(mapping).toEqual([
      { param: 'click_id', field: 'external_id' },
      { param: 'aff_sub', field: 'sub_id_3' },
    ]);
    expect(mergeMappings(null, undefined)).toEqual([]);
  });

  it('maps explicit rows, identity names and keeps the rest as extra', () => {
    const r = mapParams({ click_id: 'T1', aff_sub: 'x', utm_campaign: 'c1', sub_id_7: 'q', placement: 'reels' }, mapping);
    expect(r.fields).toEqual({ external_id: 'T1', sub_id_3: 'x', utm_campaign: 'c1', sub_id_7: 'q' });
    expect(r.extra).toEqual({ placement: 'reels' });
    expect(r.unresolved).toEqual([]);
  });

  it('flags raw macros and stores them empty', () => {
    const r = mapParams({ click_id: '{clickid}', a: '[x]', b: '{{y}}', c: 'ok{x}' }, mapping);
    expect(r.fields.external_id).toBe('');
    expect(r.unresolved).toEqual(['click_id', 'a', 'b']);
    expect(r.extra).toMatchObject({ a: '', b: '', c: 'ok{x}' });
  });

  it('uses the first value of repeated parameters and the first non-empty value for one field', () => {
    expect(mapParams({ click_id: ['A', 'B'] }, mapping).fields.external_id).toBe('A');
    const two = mapParams({ p1: '', p2: 'v' }, [{ param: 'p1', field: 'keyword' }, { param: 'p2', field: 'keyword' }]);
    expect(two.fields.keyword).toBe('v');
  });
});

describe('payout rules', () => {
  const rule = (o) => ({ id: 1, source_id: 1, offer_id: null, country: null, active: true, valid_from: '2026-01-01T00:00:00Z', ...o });
  const at = new Date('2026-06-01T00:00:00Z');

  it('needs the source to match and the rule to be active and started', () => {
    expect(pickPayoutRule([rule({ source_id: 2 })], { sourceId: 1, offerId: 5, at })).toBeNull();
    expect(pickPayoutRule([rule({ active: false })], { sourceId: 1, offerId: 5, at })).toBeNull();
    expect(pickPayoutRule([rule({ valid_from: '2026-07-01T00:00:00Z' })], { sourceId: 1, offerId: 5, at })).toBeNull();
  });

  it('prefers the rule with more matching optional fields; ties go to the newest valid_from', () => {
    const generic = rule({ id: 1 });
    const forOffer = rule({ id: 2, offer_id: 5 });
    const forOfferIn = rule({ id: 3, offer_id: 5, country: 'IN' });
    const newerGeneric = rule({ id: 4, valid_from: '2026-03-01T00:00:00Z' });
    expect(pickPayoutRule([generic, forOffer], { sourceId: 1, offerId: 5, at }).id).toBe(2);
    expect(pickPayoutRule([generic, forOffer], { sourceId: 1, offerId: 6, at }).id).toBe(1);
    expect(pickPayoutRule([generic, forOffer, forOfferIn], { sourceId: 1, offerId: 5, country: 'in', at }).id).toBe(3);
    expect(pickPayoutRule([forOfferIn], { sourceId: 1, offerId: 5, country: null, at })).toBeNull();
    expect(pickPayoutRule([generic, newerGeneric], { sourceId: 1, offerId: 5, at }).id).toBe(4);
  });

  it('payable table', () => {
    const table = { CPL: [true, true, true, false], CPA: [false, true, false, false] };
    for (const [model, expected] of Object.entries(table)) {
      expect(['lead', 'sale', 'rejected', 'trash'].map((s) => isPayable(model, s))).toEqual(expected);
    }
    expect(isPayable(null, 'sale')).toBe(false);
  });
});

describe('csv', () => {
  it('reads quotes, CRLF and blank lines', () => {
    expect(parseCsv('a,b\r\n"x,1","q""r"\r\n\r\n')).toEqual([['a', 'b'], ['x,1', 'q"r']]);
  });

  it('maps rows to header names with 1-based file line numbers', () => {
    const rows = parseConversionCsv('Subid, Status ,revenue\nabc,lead,10\ndef,sale\n');
    expect(rows).toEqual([
      { line: 2, values: { subid: 'abc', status: 'lead', revenue: '10' } },
      { line: 3, values: { subid: 'def', status: 'sale', revenue: '' } },
    ]);
  });

  it('needs subid and status columns', () => {
    expect(() => parseConversionCsv('a,b\n1,2')).toThrow(/subid,status/);
    expect(parseConversionCsv('')).toEqual([]);
  });
});
