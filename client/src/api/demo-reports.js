// Reports derive from the same mutable demo records as the CRM screens.
export function demoReportOptions({ projects, users, leads }) {
  return {
    projects: projects.map(({ id, name }) => ({ id, name })),
    salespeople: users
      .filter((u) => u.role === 'sales' && u.active)
      .map(({ id, name }) => ({ id, name })),
    brokers: users.filter((u) => u.role === 'broker').map(({ id, name }) => ({ id, name })),
    sources: [...new Set(leads.map((l) => l.source).filter(Boolean))],
    campaigns: [...new Set(leads.map((l) => l.source_ref).filter(Boolean))].map((value) => ({
      value,
      label: value,
    })),
  };
}

export function demoReport(data, query) {
  const { projects, users, leads, visits, bookings, payments, units, commissions } = data;
  const period = query.period || 'month',
    year = Number(query.year || new Date().getFullYear());
  const month =
    period === 'quarter'
      ? (Number(query.quarter || 1) - 1) * 3
      : Number(query.month || new Date().getMonth() + 1) - 1;
  const start =
    period === 'custom'
      ? query.from
      : new Date(Date.UTC(year, period === 'year' ? 0 : month, 1)).toISOString().slice(0, 10);
  const end =
    period === 'custom'
      ? query.to
      : new Date(Date.UTC(year, period === 'year' ? 12 : month + (period === 'quarter' ? 3 : 1), 0))
          .toISOString()
          .slice(0, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(start || '') ||
    !/^\d{4}-\d{2}-\d{2}$/.test(end || '') ||
    end < start
  )
    throw new Error('Select a valid report date range');
  const previous = (day) => `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
  const inRange = (day, from = start, to = end) =>
    day && day.slice(0, 10) >= from && day.slice(0, 10) <= to;
  const matchesLead = (lead) =>
    lead &&
    (!query.project || lead.project_id === query.project) &&
    (!query.salesperson || lead.assigned_to === query.salesperson) &&
    (!query.broker || lead.broker_id === query.broker) &&
    (!query.source || lead.source === query.source) &&
    (!query.campaign || lead.source_ref === query.campaign);
  const matchesBooking = (booking) =>
    booking.status !== 'cancelled' &&
    (booking.booking_origin || 'sale') === 'sale' &&
    (!query.project || units.find((u) => u.id === booking.unit_id)?.project_id === query.project) &&
    (!query.salesperson || booking.sold_by === query.salesperson) &&
    (!query.broker || booking.broker_id === query.broker) &&
    (!query.source || leads.find((l) => l.id === booking.lead_id)?.source === query.source) &&
    (!query.campaign || leads.find((l) => l.id === booking.lead_id)?.source_ref === query.campaign);
  const validBookings = bookings.filter(matchesBooking);
  const scopedLeads = leads.filter(matchesLead);
  const scopedVisits = visits.filter((v) => matchesLead(leads.find((l) => l.id === v.lead_id)));
  const scopedPayments = payments.filter((p) => validBookings.some((b) => b.id === p.booking_id));
  const ls = scopedLeads.filter((l) => inRange(l.created_at));
  const vs = scopedVisits.filter((v) => inRange(v.scheduled_at));
  const bs = validBookings.filter((b) => inRange(b.booking_date));
  const ps = scopedPayments.filter((p) => inRange(p.paid_on));
  const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  const summarize = (from, to) => {
    const b = validBookings.filter((b) => inRange(b.booking_date, from, to));
    const v = scopedVisits.filter((v) => inRange(v.scheduled_at, from, to));
    return {
      leads: scopedLeads.filter((l) => inRange(l.created_at, from, to)).length,
      visits_scheduled: v.filter((v) => ['scheduled', 'confirmed', 'done'].includes(v.status))
        .length,
      visits_completed: v.filter((v) => v.status === 'done').length,
      sales_units: b.length,
      sales_value: sum(b, 'deal_value'),
      collections: sum(
        scopedPayments.filter((p) => inRange(p.paid_on, from, to)),
        'amount',
      ),
    };
  };
  const group = (rows, key, value) =>
    Object.entries(
      rows.reduce((groups, row) => {
        const label = key(row) || 'Not specified';
        (groups[label] ??= []).push(row);
        return groups;
      }, {}),
    ).map(([label, items]) => value(label, items));
  const projectFor = (booking) =>
    projects.find((p) => p.id === units.find((u) => u.id === booking.unit_id)?.project_id);
  const bookingStats = (id) => {
    const records = bs.filter((b) => b.lead_id === id);
    return { booked: records.length, sales_value: sum(records, 'deal_value') };
  };
  const team = users
    .filter(
      (u) => u.role === 'sales' && u.active && (!query.salesperson || u.id === query.salesperson),
    )
    .map((u) => {
      const own = ls.filter((l) => l.assigned_to === u.id),
        deals = bs.filter((b) => b.sold_by === u.id);
      const contacted = own.filter((l) => l.first_touch_at).length;
      const times = own
        .filter((l) => l.first_touch_at && l.first_touch_at >= l.created_at)
        .map((l) => (Date.parse(l.first_touch_at) - Date.parse(l.created_at)) / 60000);
      const periodMonths = Math.max(
        1,
        (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
          Number(end.slice(5, 7)) -
          Number(start.slice(5, 7)) +
          1,
      );
      return {
        id: u.id,
        name: u.name,
        leads: own.length,
        contacted,
        visits: vs.filter((v) => v.agent_id === u.id || own.some((l) => l.id === v.lead_id)).length,
        bookings: deals.length,
        sales_value: sum(deals, 'deal_value'),
        contact_rate_pct: own.length ? Math.round((contacted / own.length) * 100) : 0,
        conversion_pct: own.length ? Math.round((deals.length / own.length) * 100) : 0,
        target_achievement_pct: u.profile?.target_units
          ? Math.round((deals.length / (u.profile.target_units * periodMonths)) * 100)
          : 0,
        first_response_minutes: times.length
          ? Math.round(times.reduce((a, b) => a + b, 0) / times.length)
          : null,
      };
    });
  return {
    period,
    start,
    end,
    totals: {
      ...summarize(start, end),
      ...Object.fromEntries(
        Object.entries(summarize(previous(start), previous(end))).map(([key, value]) => [
          `${key}_prev`,
          value,
        ]),
      ),
    },
    sources: group(
      ls,
      (l) => l.source,
      (source, items) => ({
        source,
        leads: items.length,
        booked: sum(
          items.map((l) => bookingStats(l.id)),
          'booked',
        ),
      }),
    ),
    campaigns: group(
      ls,
      (l) => `${l.source || 'Not specified'}\u0000${l.source_ref || 'Not specified'}`,
      (key, items) => ({
        source: key.split('\u0000')[0],
        campaign: key.split('\u0000')[1],
        leads: items.length,
        booked: sum(
          items.map((l) => bookingStats(l.id)),
          'booked',
        ),
      }),
    ),
    projects: projects
      .filter((p) => !query.project || p.id === query.project)
      .map((p) => ({
        project: p.name,
        leads: ls.filter((l) => l.project_id === p.id).length,
        visits: vs.filter(
          (v) =>
            leads.find((l) => l.id === v.lead_id)?.project_id === p.id &&
            ['scheduled', 'confirmed', 'done'].includes(v.status),
        ).length,
        bookings: bs.filter((b) => projectFor(b)?.id === p.id).length,
        sales_value: sum(
          bs.filter((b) => projectFor(b)?.id === p.id),
          'deal_value',
        ),
      })),
    brokers: users
      .filter((u) => u.role === 'broker' && (!query.broker || u.id === query.broker))
      .map((u) => {
        const own = bs.filter((b) => b.broker_id === u.id);
        return {
          broker: u.name,
          bookings: own.length,
          sales_value: sum(own, 'deal_value'),
          commission: sum(
            commissions.filter(
              (c) =>
                c.user_id === u.id &&
                c.kind === 'broker_commission' &&
                c.status !== 'void' &&
                own.some((b) => b.id === c.booking_id),
            ),
            'amount',
          ),
        };
      }),
    lostReasons: group(
      scopedLeads.filter((l) => l.stage === 'lost' && inRange(l.updated_at)),
      (l) => l.lost_reason,
      (reason, items) => ({ reason, leads: items.length }),
    ),
    collections: group(
      ps,
      (p) => projectFor(bookings.find((b) => b.id === p.booking_id))?.name,
      (project, items) => ({ project, collected: sum(items, 'amount') }),
    ),
    leadsByMonth: group(
      ls,
      (l) => l.created_at.slice(0, 7),
      (month, items) => ({ month, leads: items.length }),
    ),
    visitsByMonth: group(
      vs,
      (v) => v.scheduled_at.slice(0, 7),
      (month, items) => ({
        month,
        scheduled: items.filter((v) => ['scheduled', 'confirmed', 'done'].includes(v.status))
          .length,
        completed: items.filter((v) => v.status === 'done').length,
      }),
    ),
    salesByMonth: group(
      bs,
      (b) => b.booking_date.slice(0, 7),
      (month, items) => ({ month, units: items.length, sales_value: sum(items, 'deal_value') }),
    ),
    collectionsByMonth: group(
      ps,
      (p) => p.paid_on.slice(0, 7),
      (month, items) => ({ month, collections: sum(items, 'amount') }),
    ),
    salespeople: team,
    salespersonLeads: query.salesperson
      ? ls
          .filter((l) => l.assigned_to === query.salesperson)
          .map((l) => ({
            ...l,
            campaign: l.source_ref,
            project: projects.find((p) => p.id === l.project_id)?.name,
          }))
      : [],
  };
}
