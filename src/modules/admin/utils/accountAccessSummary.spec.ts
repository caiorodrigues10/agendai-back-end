import { describe, expect, it } from 'vitest';
import { accountAccessSummary } from './accountAccessSummary';

const shop = { createdAt: new Date('2026-10-01T12:00:00Z'), active: true };
const now = new Date('2026-10-26T12:00:00Z');

describe('accountAccessSummary', () => {
  it('reports the extended trial date and days using the same rule as access checks', () => {
    expect(accountAccessSummary(shop, { status: 'TRIALING', endDate: new Date('2026-12-01T12:00:00Z') }, new Date('2026-11-01T12:00:00Z')))
      .toMatchObject({ trialDaysRemaining: 30, trialEndDate: '2026-12-01T12:00:00.000Z', subscriptionAccessAllowed: true });
  });
  it('includes the free calendar even without a subscription', () => {
    expect(accountAccessSummary(shop, null, now)).toMatchObject({
      trialDaysRemaining: 5, trialEndDate: '2026-10-31T12:00:00.000Z',
      planActive: false, subscriptionAccessAllowed: true,
    });
  });
  it('never shows negative trial days or an expired paid plan as active', () => {
    expect(accountAccessSummary(shop, { status: 'ACTIVE', endDate: now }, new Date('2026-11-02T12:00:00Z')))
      .toMatchObject({ trialDaysRemaining: 0, planActive: false, subscriptionAccessAllowed: false });
  });
  it('distinguishes a paid active plan from the free period', () => {
    expect(accountAccessSummary(shop, { status: 'ACTIVE', endDate: null }, new Date('2026-11-02T12:00:00Z')))
      .toMatchObject({ trialDaysRemaining: 0, planActive: true, subscriptionAccessAllowed: true });
  });
  it('preserves delinquency blocking even when trial days remain', () => {
    expect(accountAccessSummary(shop, { status: 'PAST_DUE', endDate: null }, now))
      .toMatchObject({ trialDaysRemaining: 5, planActive: false, subscriptionAccessAllowed: false });
  });
  it('does not confuse account inactivity or a canceled paid period with plan activity', () => {
    expect(accountAccessSummary({ ...shop, active: false }, { status: 'ACTIVE', endDate: null }, now))
      .toMatchObject({ planActive: true, subscriptionAccessAllowed: false });
    expect(accountAccessSummary(shop, { status: 'CANCELED', endDate: new Date('2026-12-01T12:00:00Z') }, new Date('2026-11-02T12:00:00Z')))
      .toMatchObject({ planActive: false, subscriptionAccessAllowed: true });
  });
});
