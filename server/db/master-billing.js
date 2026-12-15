import { masterPool } from '../src/lib/tenant-db.js';

const defaultFeatures = Object.fromEntries(
  [
    'manager_role',
    'site_survey',
    'quotation_invoice',
    'reports_analytics',
    'csv_import_export',
    'bulk_reassign',
    'advanced_bi',
    'activity_audit_logs',
    'push_notifications',
    'android_app',
    'multi_branch',
    'priority_support',
  ].map((key) => [key, true]),
);

const defaultPlans = [
  ['trial', 'Free Trial', 'Try Nivaas', 0, '/7 days', 7, '3 Users', 'Trial access', false],
  [
    'starter',
    'Starter Tier',
    'Monthly subscription',
    2999,
    '/month',
    30,
    '5 Users',
    '500 Leads/mo',
    false,
  ],
  [
    'professional',
    'Professional Tier',
    'Half-yearly subscription',
    24999,
    '/6 months',
    180,
    '15 Users',
    '2000 Leads/mo',
    false,
  ],
  [
    'business',
    'Business Tier',
    'Annual subscription',
    44999,
    '/year',
    365,
    '50 Users',
    '10000 Leads/mo',
    true,
  ],
  [
    'enterprise',
    'Enterprise Tier',
    'Lifetime access',
    99999,
    'One-time',
    3650,
    'Unlimited Users',
    'Unlimited Leads/mo',
    false,
  ],
];

export async function migrateMasterBilling(db = masterPool) {
  await db.query(`
    ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS review_notes text;
    UPDATE tenants SET subscription_status=CASE
      WHEN plan_type IN ('lifetime','enterprise') OR subscription_ends_at > now() THEN 'active'
      ELSE 'expired' END, updated_at=now()
    WHERE subscription_status='pending_verification';
  `);
  for (const plan of defaultPlans) {
    await db.query(
      `INSERT INTO subscription_plans
      (id,name,tier_subtitle,price,duration_text,duration_days,user_limit,leads_limit,popular,features)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
      [...plan, JSON.stringify(defaultFeatures)],
    );
  }
}
