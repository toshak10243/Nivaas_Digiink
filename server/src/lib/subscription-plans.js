import { fail } from './auth.js';

const aliases = new Map([
  ['monthly', 'starter'],
  ['half_yearly', 'professional'],
  ['yearly', 'business'],
  ['lifetime', 'enterprise'],
]);
export const canonicalPlanId = (id) => aliases.get(id) ?? id;
export const isLifetimePlan = (id) => canonicalPlanId(id) === 'enterprise';

export function hasSubscriptionAccess(tenant, now = Date.now()) {
  if (!['active', 'pending_verification'].includes(tenant.subscription_status)) return false;
  return isLifetimePlan(tenant.plan_type) || Date.parse(tenant.subscription_ends_at) > now;
}

export async function requireCatalogPlan(db, id, { paid = false } = {}) {
  if (typeof id !== 'string' || !/^[a-z_]{1,32}$/.test(id))
    throw fail(400, 'Select a valid subscription plan.');
  const plan = await db.one('SELECT * FROM subscription_plans WHERE id=$1', [canonicalPlanId(id)]);
  if (!plan || (paid && (plan.id === 'trial' || Number(plan.price) <= 0)))
    throw fail(400, 'This subscription plan is unavailable.');
  return plan;
}

export function checkoutPlan(plan) {
  const enabledFeatures = Object.entries(plan.features || {})
    .filter(([, enabled]) => enabled === true)
    .map(([key]) => key.replaceAll('_', ' '));
  return {
    id: plan.id,
    name: plan.name,
    price: Number(plan.price),
    durationDays: plan.duration_days,
    discountNote: isLifetimePlan(plan.id) ? 'Lifetime access' : `${plan.duration_days} days`,
    popular: plan.popular,
    lifetime: isLifetimePlan(plan.id),
    features: [plan.user_limit, plan.leads_limit, ...enabledFeatures].filter(Boolean),
  };
}
