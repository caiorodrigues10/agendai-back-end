import { TRIAL_DAYS } from '@/shared/constants/subscription';
import { effectiveTrialEnd, subscriptionGrantsAccess } from '@/shared/utils/subscriptionAccess';

/** Read-only projection of the same calendar/access rules used by the API. */
export function accountAccessSummary(
  shop: { createdAt: Date; active: boolean },
  subscription: { status: string; endDate: Date | null } | null,
  now = new Date(),
  adminPlanGrant: { revokedAt: Date | null } | null = null,
) {
  const calendarEnd = new Date(shop.createdAt);
  calendarEnd.setDate(calendarEnd.getDate() + TRIAL_DAYS);
  const trialEnd = effectiveTrialEnd(subscription, calendarEnd);
  const hasActiveGrant = Boolean(adminPlanGrant && !adminPlanGrant.revokedAt);
  return {
    evaluatedAt: now.toISOString(),
    trialEndDate: trialEnd.toISOString(),
    trialDaysRemaining: Math.max(0, Math.ceil((trialEnd.getTime() - now.getTime()) / 86_400_000)),
    planActive:
      hasActiveGrant ||
      (subscription?.status === 'ACTIVE' && (!subscription.endDate || subscription.endDate > now)),
    subscriptionAccessAllowed:
      shop.active && (hasActiveGrant || subscriptionGrantsAccess(subscription, now, trialEnd).allowed),
  };
}
