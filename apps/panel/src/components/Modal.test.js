// Release v1.6 — helpers of the pop-up forms (T-1601, T-1602).
import { describe, expect, it } from 'vitest';
import { offerLinkSnippet, tabNamesForCampaign } from './Modal.jsx';

describe('v1.6 pop-up forms', () => {
  it('T-1601: a new campaign has two tabs, a saved one five', () => {
    expect(tabNamesForCampaign(false)).toEqual(['Main', 'Settings']);
    expect(tabNamesForCampaign(true)).toEqual(['Main', 'Settings', 'Flows', 'Postbacks', 'Facebook events']);
  });
  it('T-1602: the offer-link snippet links to {offer}', () => {
    expect(offerLinkSnippet()).toBe('<a href="{offer}">Get the offer</a>');
    expect(offerLinkSnippet('Claim now')).toBe('<a href="{offer}">Claim now</a>');
  });
});
