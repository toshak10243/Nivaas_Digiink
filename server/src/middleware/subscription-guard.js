import { hasSubscriptionAccess } from '../lib/subscription-plans.js';

// Subscription Expiry & Paywall Enforcement Guard
export function subscriptionGuard(req, res, next) {
  const tenant = req.tenant;
  if (!tenant) return next();

  // Super-admin portal requests bypass tenant subscription checks
  if (req.isSuperAdminPortal) return next();

  // Billing and Auth endpoints must always remain accessible so tenant can renew
  if (
    req.path.startsWith('/billing') ||
    req.path.startsWith('/auth') ||
    req.path.startsWith('/health')
  ) {
    return next();
  }

  // Read-only queries (GET) are permitted so builders don't lose view access to their data
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  // Mutative actions (POST, PUT, PATCH, DELETE) are locked once subscription expires
  if (!hasSubscriptionAccess(tenant)) {
    return res.status(402).json({
      error:
        'Your subscription or free trial has expired. Please choose a plan and submit renewal proof to continue updating records.',
      code: 'SUBSCRIPTION_EXPIRED',
      plan_type: tenant.plan_type,
      subscription_ends_at: tenant.subscription_ends_at,
    });
  }

  next();
}
