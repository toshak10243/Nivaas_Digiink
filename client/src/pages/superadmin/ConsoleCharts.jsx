import React from 'react';
import { money } from '../../lib/format.js';

export default function ConsoleCharts({ payments, tenants }) {
  const now = new Date();
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    return {
      key,
      label: date.toLocaleDateString('en-IN', { month: 'short' }),
      amount: payments
        .filter(
          (p) =>
            p.status === 'approved' &&
            (p.reviewed_at || p.updated_at || p.created_at)?.startsWith(key),
        )
        .reduce((sum, p) => sum + Number(p.amount || 0), 0),
    };
  });
  const maximum = Math.max(1, ...months.map((m) => m.amount));
  const states = [
    ['active', 'Active', 'var(--ok)'],
    ['trial', 'Trial', 'var(--new)'],
    ['expired', 'Expired', 'var(--hot)'],
    ['other', 'Suspended / other', 'var(--cold)'],
  ].map(([key, label, color]) => ({ key, label, color, count: 0 }));
  for (const tenant of tenants) {
    const expired =
      !['enterprise', 'lifetime'].includes(tenant.plan_type) &&
      tenant.subscription_ends_at &&
      Date.parse(tenant.subscription_ends_at) <= Date.now();
    const key = expired
      ? 'expired'
      : ['active', 'trial'].includes(tenant.subscription_status)
        ? tenant.subscription_status
        : 'other';
    states.find((s) => s.key === key).count++;
  }
  let offset = 0;
  const segments = states.map((state) => {
    const start = offset;
    offset += tenants.length ? (state.count / tenants.length) * 100 : 0;
    return `${state.color} ${start}% ${offset}%`;
  });
  return (
    <div className="nc-charts-grid">
      <section className="nc-card">
        <h3>Recent approved collections</h3>
        <p className="muted">Six months from the payment records currently loaded.</p>
        {months.some((m) => m.amount > 0) ? (
          <div
            className="nc-revenue-bars"
            role="img"
            aria-label={months.map((m) => `${m.label}: ${money(m.amount)}`).join(', ')}
          >
            {months.map((m) => (
              <div key={m.key}>
                <b>{money(m.amount)}</b>
                <i
                  style={{ height: `${Math.max(m.amount ? 3 : 0, (m.amount / maximum) * 100)}%` }}
                />
                <span>{m.label}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">
            <p>No approved collections in this period.</p>
          </div>
        )}
      </section>
      <section className="nc-card">
        <h3>Subscription status</h3>
        <p className="muted">Current status of registered workspaces.</p>
        <div className="nc-health-layout">
          <div
            className="nc-health-ring"
            role="img"
            aria-label={states.map((s) => `${s.label}: ${s.count}`).join(', ')}
            style={{
              background: tenants.length ? `conic-gradient(${segments.join(',')})` : 'var(--sunk)',
            }}
          >
            <div>
              <strong>{tenants.length}</strong>
              <span>Workspaces</span>
            </div>
          </div>
          <div className="nc-health-legend">
            {states.map((s) => (
              <div key={s.key}>
                <i style={{ background: s.color }} />
                <span>{s.label}</span>
                <b>{s.count}</b>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
