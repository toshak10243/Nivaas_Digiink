// Demo mode: an in-memory copy of the server, answering the same paths with the same shapes.
// Used by `npm run dev:demo` / `build:demo`. Business rules mirror server/src/routes/*.
import { buildSeed } from '../../../shared/seed-data.js';
import { calculatePayroll, PAYROLL_DEDUCTION_KEYS } from '../../../shared/payroll.js';
import { costSheet, scheduleFor, inr } from '../lib/pricing.js';
import { SAMPLE } from '../demo/media.js';
import { demoReport, demoReportOptions } from './demo-reports.js';

const S = buildSeed();
let n = 1;
const nid = (p) => `${p}_${n++}`;
let leadNumberCounter = 1;
const nextLeadNumber = () => `NIV-L-${String(leadNumberCounter++).padStart(6, '0')}`;
const now = () => new Date().toISOString();
const clone = (x) => JSON.parse(JSON.stringify(x));
const err = (status, message) => Object.assign(new Error(message), { status });
const norm = (p) =>
  (p || '')
    .replace(/\D/g, '')
    .replace(/^0+/, '')
    .replace(/^(\d{10})$/, '91$1');

// ---------- build tables ----------
const org = { id: 'org', ...S.org, logo_url: null, bridge_secret: 'demo-secret' };
const DEF = {
  routing: {
    assign_on: 'qualified',
    strategy: 'least_loaded',
    include_brokers: false,
    first_response_min: 15,
    respect_availability: true,
  },
  tickets: { sla_hours: 24, urgent_sla_hours: 6, notify_sales_agent: true },
  holds: { hours: 48 },
  booking: { default_booking_pct: 10 },
  emi: { rate: 8.6, tenure_years: 20, down_pct: 20 },
};
const merge = (a, b) => {
  const o = { ...a };
  for (const [k, v] of Object.entries(b || {}))
    o[k] =
      v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object'
        ? merge(a[k], v)
        : v;
  return o;
};
org.settings = merge(DEF, S.org.settings);

const users = S.users.map((u) => ({
  ...u,
  active: true,
  created_at: S.ago(200),
  last_login: S.ago(0.1),
}));
const teams = ['admin', 'sales', 'broker', 'maintenance', 'staff'].map((role) => ({
  id: nid('team'),
  role,
  name: `Existing ${role[0].toUpperCase() + role.slice(1)} Team`,
  created_at: now(),
}));
users.forEach((user) => {
  user.team_id = teams.find((team) => team.role === user.role)?.id || null;
});
const teamMemberHistory = [];
const hrAttendance = [];
const hrAppraisals = [];
const hrLeaveRequests = [];
const hrPayrollDeductions = [];
const hrToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const financePlans = [],
  financeLoans = [],
  financeInstallments = [],
  financeReceipts = [],
  financeAllocations = [],
  financeWaivers = [],
  financeClosures = [],
  financeReversals = [],
  financeDocuments = [];
const U = (id) => users.find((u) => u.id === id);
const media = (f) => `/uploads/sample/${f}`;
const projects = [],
  types = [],
  towers = [],
  units = [],
  mediaRows = [],
  updates = [];
for (const p of S.projects) {
  projects.push({
    id: p.id,
    org_id: 'org',
    name: p.name,
    tagline: p.tagline,
    description: p.description,
    location: p.location,
    city: p.city,
    map_url: p.map_url,
    rera_no: p.rera_no,
    status: p.status,
    possession: p.possession,
    rate_sqft: p.rate_sqft,
    charges: p.charges,
    payment_plan: p.payment_plan,
    amenities: p.amenities,
    highlights: p.highlights,
    cover_url: media(p.cover),
    brochure_url: null,
    sales_pool: p.sales_pool,
    created_at: S.ago(400),
  });
  for (const t of p.types) {
    types.push({ ...t, project_id: p.id, floorplan_url: media(t.floorplan) });
    mediaRows.push({
      id: nid('m'),
      project_id: p.id,
      unit_type_id: t.id,
      kind: 'floorplan',
      url: media(t.floorplan),
      title: `${t.name} floor plan`,
      sort: 50,
    });
  }
  for (const tw of p.towers)
    towers.push({ id: p.id + ':T' + tw.name, project_id: p.id, name: tw.name, floors: tw.floors });
  p.media.forEach(([kind, f, title], i) =>
    mediaRows.push({ id: nid('m'), project_id: p.id, kind, url: media(f), title, sort: i }),
  );
  for (const x of p.updates)
    updates.push({
      id: nid('up'),
      project_id: p.id,
      title: x.title,
      body: x.body,
      created_at: S.ago(x.days),
    });
}
for (const u of S.units)
  units.push({
    id: u.id,
    project_id: u.project,
    tower_id: u.project + ':T' + u.tower,
    unit_type_id: u.type,
    unit_no: u.unit_no,
    floor: u.floor,
    facing: u.facing,
    plc_pct: u.plc_pct,
    price_override: null,
    status: u.status,
    hold_by: u.hold_by || null,
    hold_until: u.hold_hours ? new Date(Date.now() + u.hold_hours * 3600e3).toISOString() : null,
    notes: u.notes || null,
  });
const P = (id) => projects.find((p) => p.id === id),
  T = (id) => types.find((t) => t.id === id),
  UN = (id) => units.find((u) => u.id === id);
const priceOf = (u) => costSheet(P(u.project_id), T(u.unit_type_id), u);

const bookings = [],
  payments = [],
  commissions = [];
const bookingDocuments = [];
const bookingEvents = [];
const possessionRequirements = [],
  possessionWork = [];
const priceQuotes = [];
for (const b of S.bookings) {
  const u = UN(b.unit),
    p = P(u.project_id);
  const deal = priceOf(u).total - b.discount;
  const row = {
    id: b.id,
    org_id: 'org',
    unit_id: u.id,
    lead_id: null,
    customer_id: b.customer,
    sold_by: b.sold_by,
    broker_id: b.broker,
    deal_value: deal,
    discount: b.discount,
    booking_amount: Math.round(deal * 0.1),
    booking_date: S.ago(b.days_ago).slice(0, 10),
    status: b.status,
    schedule: scheduleFor(p, deal),
    notes: null,
    created_at: S.ago(b.days_ago),
  };
  bookings.push(row);
  let paid = 0;
  for (const m of row.schedule) {
    if (paid + m.pct > b.paid_pct) break;
    paid += m.pct;
    payments.push({
      id: nid('pay'),
      booking_id: row.id,
      amount: m.amount,
      paid_on: S.ago(Math.max(1, b.days_ago - paid)).slice(0, 10),
      mode: paid <= 10 ? 'Cheque' : 'NEFT',
      ref: 'UTR' + (100000 + n),
      milestone: m.milestone,
    });
  }
  for (const [who, kind] of [
    [b.sold_by, 'sales_incentive'],
    [b.broker, 'broker_commission'],
  ]) {
    if (!who) continue;
    const rule = kind === 'sales_incentive' ? U(who).profile.incentive : U(who).profile.commission;
    commissions.push({
      id: nid('cm'),
      org_id: 'org',
      booking_id: row.id,
      user_id: who,
      kind,
      basis: rule.type === 'flat' ? `Flat ${inr(rule.value)}` : `${rule.value}% of ${inr(deal)}`,
      amount: rule.type === 'flat' ? rule.value : Math.round((deal * rule.value) / 100),
      status: b.days_ago > 60 ? 'paid' : b.days_ago > 20 ? 'approved' : 'pending',
      paid_on: b.days_ago > 60 ? S.ago(b.days_ago - 30).slice(0, 10) : null,
      created_at: S.ago(b.days_ago),
    });
  }
}

const leads = S.leads.map((l, i) => {
  const fAt =
    i === 0
      ? new Date(Date.now() + 2 * 3600e3).toISOString()
      : i === 1
        ? new Date(Date.now() + 26 * 3600e3).toISOString()
        : i === 2
          ? new Date(Date.now() - 5 * 3600e3).toISOString()
          : null;
  return {
    id: l.id,
    lead_number: nextLeadNumber(),
    org_id: 'org',
    project_id: l.project,
    name: l.name,
    phone: l.phone,
    email: null,
    source: l.source,
    source_ref: null,
    stage: l.stage,
    temperature: l.temperature,
    budget: l.budget,
    config_pref: l.config_pref,
    purpose: l.purpose,
    timeline: l.timeline,
    ai_summary: l.ai_summary,
    notes: null,
    assigned_to: l.assigned,
    assigned_at: l.assigned ? S.ago(l.days_ago) : null,
    first_touch_at: l.assigned && l.stage !== 'qualified' ? S.ago(l.days_ago) : null,
    broker_id: l.broker,
    unit_id: l.unit,
    lost_reason: l.lost_reason,
    reassign_count: 0,
    followup_at: fAt,
    followup_type: fAt ? (i === 1 ? 'whatsapp' : 'call') : null,
    followup_note: fAt
      ? i === 0
        ? 'Discuss 3 BHK corner pricing'
        : i === 1
          ? 'Send updated brochure'
          : 'Call back to check bank loan approval'
      : null,
    created_at: S.ago(l.days_ago),
    updated_at: S.ago(l.days_ago),
  };
});
for (const booking of bookings) {
  const customer = U(booking.customer_id);
  let lead = leads.find(
    (row) => row.phone === customer?.phone && row.project_id === UN(booking.unit_id)?.project_id,
  );
  if (!lead) {
    lead = {
      id: nid('l'),
      lead_number: nextLeadNumber(),
      org_id: 'org',
      project_id: UN(booking.unit_id).project_id,
      unit_id: booking.unit_id,
      name: customer?.name || 'Buyer',
      phone: customer?.phone || null,
      email: customer?.email || null,
      source: 'walk_in',
      stage: 'booked',
      temperature: 'warm',
      assigned_to: booking.sold_by,
      broker_id: booking.broker_id,
      created_at: booking.created_at,
      updated_at: booking.created_at,
    };
    leads.push(lead);
  }
  booking.lead_id = lead.id;
}
// A sample builder-financed flat makes the Finance dashboard and customer EMI portal useful immediately in demo mode.
const demoFinanceBooking = bookings.find(
  (booking) => booking.customer_id === 'c0' && Number(booking.deal_value) > 0,
);
if (demoFinanceBooking) {
  const plan = {
    id: nid('fplan'),
    name: '12 month builder finance',
    months: 12,
    annual_rate: 12,
    down_payment_pct: 20,
    late_fee_flat: 500,
    active: true,
    created_at: now(),
  };
  financePlans.push(plan);
  const sale = Math.round(Number(demoFinanceBooking.deal_value) * 100),
    down = Math.round(sale * 0.2);
  const principal = sale - down,
    interest = Math.round(principal * 0.12);
  const firstDue = new Date(Date.now() - 35 * 864e5).toISOString().slice(0, 10);
  const customer = U('c0');
  const loan = {
    id: nid('floan'),
    booking_id: demoFinanceBooking.id,
    customer_id: customer.id,
    plan_id: plan.id,
    plan_name: plan.name,
    applicant_name: customer.name,
    applicant_phone: customer.phone,
    applicant_email: customer.email,
    applicant: {
      pan: 'ABCDE1234F',
      aadhaar: '123456789012',
      address: 'Demo address, Jaipur',
      monthly_income: 85000,
      bank_name: 'Demo Bank',
      bank_account: '123456789012',
      bank_ifsc: 'DEMO0123456',
    },
    whatsapp_consent: false,
    sale_value: sale / 100,
    down_payment: down / 100,
    principal: principal / 100,
    annual_rate: plan.annual_rate,
    months: plan.months,
    total_interest: interest / 100,
    total_due: (principal + interest) / 100,
    late_fee_flat: plan.late_fee_flat,
    first_due_date: firstDue,
    status: 'active',
    created_at: now(),
  };
  financeLoans.push(loan);
  let pcAssigned = 0,
    icAssigned = 0;
  for (let i = 0; i < plan.months; i += 1) {
    const pc = i === plan.months - 1 ? principal - pcAssigned : Math.floor(principal / plan.months);
    const ic = i === plan.months - 1 ? interest - icAssigned : Math.floor(interest / plan.months);
    pcAssigned += pc;
    icAssigned += ic;
    const start = new Date(`${firstDue}T00:00:00Z`),
      monthIndex = start.getUTCMonth() + i;
    const year = start.getUTCFullYear() + Math.floor(monthIndex / 12),
      month = monthIndex % 12;
    const day = Math.min(start.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    financeInstallments.push({
      id: nid('femi'),
      loan_id: loan.id,
      installment_no: i + 1,
      due_date: new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10),
      principal_due: pc / 100,
      interest_due: ic / 100,
      amount_due: (pc + ic) / 100,
    });
  }
  const paidPart = financeInstallments.find(
    (part) => part.loan_id === loan.id && part.installment_no === 1,
  );
  const receipt = {
    id: nid('fpay'),
    loan_id: loan.id,
    kind: 'payment',
    amount: paidPart.amount_due,
    late_fee_amount: 0,
    paid_on: new Date(Date.now() - 25 * 864e5).toISOString().slice(0, 10),
    mode: 'UPI',
    reference: 'DEMO-EMI-001',
    recorded_by_name: 'Vikram Khandelwal',
    created_at: now(),
  };
  financeReceipts.push(receipt);
  financeAllocations.push({
    receipt_id: receipt.id,
    installment_id: paidPart.id,
    principal_amount: paidPart.principal_due,
    interest_amount: paidPart.interest_due,
  });
}
const events = [];
const leadDocuments = [];
const SRC = {
  leadsathi: 'From LeadSathi AI (WhatsApp)',
  share_link: 'Enquired from a shared link',
  broker: 'Registered by broker',
  walk_in: 'Walk-in at site office',
  whatsapp: 'WhatsApp inquiry',
  manual: 'Added manually',
};
for (const l of leads) {
  events.push({
    id: nid('ev'),
    lead_id: l.id,
    actor_id: null,
    kind: 'created',
    body: SRC[l.source],
    created_at: l.created_at,
  });
  if (l.assigned_to)
    events.push({
      id: nid('ev'),
      lead_id: l.id,
      actor_id: null,
      kind: 'assigned',
      body: `Assigned to ${U(l.assigned_to).name} automatically`,
      created_at: l.assigned_at,
    });
  if (l.source === 'leadsathi' && l.ai_summary)
    events.push({
      id: nid('ev'),
      lead_id: l.id,
      actor_id: null,
      kind: 'ai',
      body: `LeadSathi: ${l.ai_summary}`,
      created_at: l.created_at,
    });
}
const visits = S.visits.map((v, i) => ({
  id: nid('v'),
  org_id: 'org',
  lead_id: v.lead,
  project_id: leads.find((l) => l.id === v.lead)?.project_id || projects[0]?.id || 'saffron',
  agent_id: v.agent,
  scheduled_at: v.when,
  status: v.status,
  feedback: v.feedback || null,
  visitors_count: i === 0 ? 3 : 2,
  transport: i === 0 ? 'cab' : 'self',
  pickup_address: i === 0 ? 'Vaishali Nagar, Jaipur' : null,
  rating: v.status === 'done' ? 5 : null,
  interested_unit: v.status === 'done' ? '302-F' : null,
  created_at: S.ago(2),
}));
const waNumbers = ['rohit', 'neha', 'arjun'].map((a) => ({
  id: 'wa_' + a,
  org_id: 'org',
  user_id: a,
  phone_number_id: 'demo-' + a,
  display: '+' + U(a).phone.replace(/^(\d{2})(\d{5})(\d+)$/, '$1 $2 $3'),
}));
const chats = [],
  chatMsgs = [];
for (const c of S.chats) {
  chats.push({
    id: c.id,
    org_id: 'org',
    lead_id: c.lead,
    wa_number_id: 'wa_' + c.agent,
    agent_id: c.agent,
    ai_enabled: c.ai,
    last_customer_at: new Date(Date.now() - 19 * 60000).toISOString(),
    last_agent_at: null,
    pending_ai_at: null,
  });
  for (const [sender, body, mins] of c.messages)
    chatMsgs.push({
      id: nid('cm'),
      chat_id: c.id,
      sender,
      body,
      created_at: new Date(Date.now() - mins * 60000).toISOString(),
    });
}
const tickets = [],
  ticketFiles = [],
  ticketComments = [];
S.tickets.forEach((t, i) => {
  const b = t.unit ? bookings.find((x) => x.unit_id === t.unit) : bookings[3 + i];
  const created = new Date(Date.now() - t.hours_ago * 3600e3);
  const tk = {
    id: 'tk' + (i + 1),
    number: 101 + i,
    org_id: 'org',
    booking_id: b.id,
    unit_id: b.unit_id,
    customer_id: b.customer_id,
    category: t.category,
    title: t.title,
    description: t.description,
    priority: t.priority,
    status: t.status,
    assigned_to: t.assigned,
    sla_due_at: new Date(
      created.getTime() + (t.priority === 'urgent' ? 6 : 24) * 3600e3,
    ).toISOString(),
    resolved_at: ['resolved', 'closed'].includes(t.status)
      ? new Date(created.getTime() + 20 * 3600e3).toISOString()
      : null,
    rating: t.rating || null,
    created_at: created.toISOString(),
  };
  tickets.push(tk);
  if (i === 0)
    ticketFiles.push({ id: nid('tf'), ticket_id: tk.id, url: media('interior-bedroom.jpg') });
  for (const [who, body, h] of t.comments)
    ticketComments.push({
      id: nid('tc'),
      ticket_id: tk.id,
      author_id: who,
      body,
      internal: false,
      created_at: new Date(Date.now() - h * 3600e3).toISOString(),
    });
});
let ticketNo = 105;
const shares = S.shares.map((s, i) => ({
  id: nid('sh'),
  org_id: 'org',
  token: ['saffron302f', 'aravalisharma', 'saffron502f'][i],
  created_by: s.by,
  project_id: s.project,
  unit_id: s.unit,
  lead_id: s.lead,
  views: s.views,
  last_viewed: S.ago(0.12),
  expires_at: null,
  disabled_at: null,
  created_at: S.ago(3),
}));
const shareOpens = [];
const notifications = [];
const notify = (userId, kind, body, link) => {
  const targets = userId ? [userId] : users.filter((u) => u.role === 'admin').map((u) => u.id);
  for (const t of targets)
    notifications.unshift({
      id: nid('n'),
      user_id: t,
      kind,
      body,
      link,
      read: false,
      created_at: now(),
    });
};
notify('rohit', 'visit', 'Site visit booked by AI: Aarti Joshi, tomorrow 11:00 am', '/leads/l1');
notify('rohit', 'share_view', 'Aarti Joshi opened your 302-F link', '/leads/l1');
notify(
  null,
  'ticket',
  'New complaint. Ticket #102 Â· 102-F: Kitchen socket not working',
  '/tickets/tk2',
);
notify(
  null,
  'booking',
  `${UN('saffron:102-F').unit_no} (Saffron Residency) booked by Neha Jain`,
  '/bookings/' + bookings.find((b) => b.unit_id === 'saffron:102-F').id,
);
notify(
  'ajay',
  'ticket',
  'Ticket #101 assigned to you: Seepage on master bathroom wall',
  '/tickets/tk1',
);
notify('c0', 'update', 'Construction update: 4th floor slab cast', '/portal');
const log = (lead_id, actor_id, kind, body) => {
  events.push({ id: nid('ev'), lead_id, actor_id, kind, body, created_at: now() });
  const l = leads.find((x) => x.id === lead_id);
  if (l) l.updated_at = now();
};

// ---------- who is looking ----------
let me = null;
const DEMO_LOGINS = {
  admin: 'admin',
  sales: 'rohit',
  broker: 'b_sharma',
  maintenance: 'ajay',
  customer: 'c0',
};

// ---------- AI (Claude inside the artifact, else scripted) ----------
let samplePromise = null;
const getSample = () =>
  (samplePromise ??= (async () => {
    try {
      return window.claude?.use ? await window.claude.use('sample') : null;
    } catch {
      return null;
    }
  })());

async function twinReply(chat) {
  const lead = leads.find((l) => l.id === chat.lead_id),
    agent = U(chat.agent_id),
    p = P(lead.project_id);
  const avail = units.filter((u) => u.project_id === p.id && u.status === 'available');
  const facts = `${p.name}, ${p.location}. ${p.description} Possession ${p.possession}. RERA ${p.rera_no}.
Types: ${types
    .filter((t) => t.project_id === p.id)
    .map(
      (t) =>
        `${t.name} carpet ${t.carpet_sqft} sq ft, super ${t.super_sqft}, from ${inr(costSheet(p, t, avail.find((u) => u.unit_type_id === t.id) || {}).total)} all-inclusive (stamp duty extra)`,
    )
    .join('; ')}.
Available now: ${avail
    .slice(0, 25)
    .map((u) => `${u.unit_no} (${T(u.unit_type_id).name}, floor ${u.floor}, ${u.facing})`)
    .join(', ')}.
Payment plan: ${p.payment_plan.map((x) => x.milestone + ' ' + x.pct + '%').join(', ')}. Amenities: ${p.amenities.join(', ')}.`;
  const history = chatMsgs
    .filter((m) => m.chat_id === chat.id && m.sender !== 'system')
    .slice(-14)
    .map((m) => (m.sender === 'customer' ? 'CUSTOMER: ' : 'YOU: ') + m.body)
    .join('\n');
  const sample = await getSample();
  let out = null;
  if (sample) {
    try {
      out = await sample.json(
        `You reply on WhatsApp for ${agent.name}, sales manager at ${org.name}, while they are busy. Answer only from these facts, never invent prices or discounts, and try to book a site visit.
FACTS: ${facts}
Lead: ${JSON.stringify({ name: lead.name, budget: lead.budget, config: lead.config_pref })}
CHAT:
${history}
Reply in the customer's language/style (Roman Hinglish â†’ Hinglish), 1–3 short sentences.
Return only JSON: {"reply":"","visit_at":"ISO datetime if a visit day+time was agreed, else empty","summary":"1 sentence for the agent"}`,
        { modelTier: 'quick', cache: false },
      );
    } catch {
      out = null;
    }
  }
  if (!out?.reply) {
    const last = (
      chatMsgs.filter((m) => m.chat_id === chat.id && m.sender === 'customer').at(-1)?.body || ''
    ).toLowerCase();
    const unit = (last.match(/\d{3}-?[a-z]/i) || [])[0];
    if (unit) {
      const u = units.find(
        (x) => x.unit_no.toLowerCase() === unit.replace(/(\d{3})-?([a-z])/i, '$1-$2').toLowerCase(),
      );
      out = {
        reply: u
          ? u.status === 'available'
            ? `Haan, ${u.unit_no} (${T(u.unit_type_id).name}, ${u.facing}) abhi available hai. All-inclusive lagbhag ${inr(priceOf(u).total)} (stamp duty alag). Site visit kab rakhein?`
            : `${u.unit_no} abhi available nahi hai. Same type mein ${avail
                .filter((a) => a.unit_type_id === u.unit_type_id)
                .slice(0, 2)
                .map((a) => a.unit_no)
                .join(' aur ')} available hain. Dekhna chahenge?`
          : 'Ye unit number mujhe list mein nahi mila. Aap 2, 3 ya 4 BHK mein se kya dekh rahe hain?',
      };
    } else if (/kal|tomorrow|sunday|saturday|baje|am|pm/.test(last))
      out = {
        reply:
          'What date and time would you prefer? I will confirm availability with the team before booking.',
      };
    else if (/emi|loan/.test(last))
      out = {
        reply:
          'Loan eligibility, lender tie-ups, and EMI depend on current lender terms and your profile. I will confirm current details with the team.',
      };
    else if (/discount|kam|best price/.test(last))
      out = {
        reply:
          'I will confirm the current price and any applicable offer with the project team before sharing. Which unit or configuration are you considering?',
      };
    else
      out = {
        reply: `${p.name} mein ${types
          .filter((t) => t.project_id === p.id)
          .map((t) => t.name)
          .join(
            ', ',
          )} available hain, possession ${p.possession}. Aapko kaunsa configuration chahiye aur budget kitna hai?`,
      };
  }
  chatMsgs.push({
    id: nid('cm'),
    chat_id: chat.id,
    sender: 'ai',
    body: out.reply,
    created_at: now(),
  });
  if (out.summary) lead.ai_summary = out.summary;
  if (!lead.first_touch_at) lead.first_touch_at = now();
  if (
    out.visit_at &&
    !isNaN(new Date(out.visit_at)) &&
    !visits.some((v) => v.lead_id === lead.id && v.status === 'scheduled')
  ) {
    visits.push({
      id: nid('v'),
      org_id: 'org',
      lead_id: lead.id,
      project_id: lead.project_id,
      agent_id: agent.id,
      scheduled_at: new Date(out.visit_at).toISOString(),
      status: 'scheduled',
      feedback: null,
      created_at: now(),
    });
    if (['new', 'contacted', 'qualified'].includes(lead.stage)) lead.stage = 'visit_scheduled';
    log(
      lead.id,
      null,
      'visit',
      `AI twin booked a site visit for ${new Date(out.visit_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`,
    );
    notify(
      agent.id,
      'visit',
      `Site visit booked by your AI twin: ${lead.name}`,
      `/leads/${lead.id}`,
    );
  }
  return out.reply;
}

function pickAssignee(lead, exclude = []) {
  const p = P(lead.project_id);
  let people = users.filter(
    (u) =>
      u.role === 'sales' &&
      u.active &&
      !exclude.includes(u.id) &&
      (!p?.sales_pool?.length || p.sales_pool.includes(u.id)),
  );
  const available = people.filter((u) => (u.profile?.availability || 'available') === 'available');
  const aiCovered = people.filter(
    (u) =>
      (u.profile?.availability || 'available') !== 'available' &&
      u.profile?.ai_twin?.mode &&
      u.profile.ai_twin.mode !== 'off',
  );
  people = available.length ? available : aiCovered;
  const load = (id) =>
    leads.filter((l) => l.assigned_to === id && !['booked', 'lost'].includes(l.stage)).length;
  return people.sort((a, b) => load(a.id) - load(b.id))[0] || null;
}
function assign(lead, userId, actor, reason = 'auto') {
  const who = userId ? U(userId) : pickAssignee(lead);
  if (!who) throw err(409, 'Nobody available to assign');
  const re = lead.assigned_to && lead.assigned_to !== who.id;
  lead.assigned_to = who.id;
  lead.assigned_at = now();
  lead.first_touch_at = null;
  log(
    lead.id,
    actor,
    re ? 'reassigned' : 'assigned',
    `${re ? 'Reassigned' : 'Assigned'} to ${who.name}${reason === 'auto' ? ' automatically (least busy agent)' : ''}`,
  );
  notify(
    who.id,
    'lead_assigned',
    `New lead: ${lead.name}${lead.config_pref ? ' Â· ' + lead.config_pref : ''}`,
    `/leads/${lead.id}`,
  );
  const num = waNumbers.find((w) => w.user_id === who.id);
  if (num) {
    let chat = chats.find((c) => c.lead_id === lead.id && c.wa_number_id === num.id);
    if (!chat) {
      chat = {
        id: nid('ch'),
        org_id: 'org',
        lead_id: lead.id,
        wa_number_id: num.id,
        agent_id: who.id,
        ai_enabled: true,
        last_customer_at: null,
        last_agent_at: null,
      };
      chats.push(chat);
    }
    chatMsgs.push({
      id: nid('cm'),
      chat_id: chat.id,
      sender: 'system',
      body: `Intro sent from ${who.name}'s WhatsApp: "Namaste ${lead.name}! I'm ${who.name} from ${P(lead.project_id)?.name || org.name}. I'll help you from here."`,
      created_at: now(),
    });
  }
  return who;
}

// ---------- helpers that mirror server joins ----------
const leadSignals = (l) => ({
  recent_share_views: shares.filter(
    (s) =>
      s.lead_id === l.id &&
      s.last_viewed &&
      Date.now() - new Date(s.last_viewed).getTime() <= 30 * 864e5,
  ).length,
  last_customer_message_at:
    chats
      .filter((c) => c.lead_id === l.id)
      .map((c) => c.last_customer_at)
      .filter(Boolean)
      .sort()
      .at(-1) || null,
});
const leadRow = (l) => ({
  ...l,
  assigned_name: U(l.assigned_to)?.name || null,
  assigned_role: U(l.assigned_to)?.role || null,
  broker_name: U(l.broker_id)?.name || null,
  project_name: P(l.project_id)?.name || null,
  ...leadSignals(l),
  unit_no: UN(l.unit_id)?.unit_no || null,
  next_visit:
    visits
      .filter((v) => v.lead_id === l.id && v.status === 'scheduled')
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0]?.scheduled_at || null,
});
const scopeLeads = () =>
  leads.filter(
    (l) =>
      me.role === 'admin' ||
      (me.role === 'sales' && l.assigned_to === me.id) ||
      (me.role === 'broker' && (l.assigned_to === me.id || l.broker_id === me.id)),
  );
const bookingRow = (b) => {
  const u = UN(b.unit_id),
    c = U(b.customer_id);
  return {
    ...b,
    lead_number: leads.find((l) => l.id === b.lead_id)?.lead_number,
    unit_no: u.unit_no,
    project_name: P(u.project_id).name,
    customer_name: c?.name,
    customer_phone: c?.phone,
    customer_email: c?.email,
    sold_by_name: U(b.sold_by)?.name || null,
    broker_name: U(b.broker_id)?.name || null,
    paid: payments.filter((p) => p.booking_id === b.id).reduce((s, p) => s + p.amount, 0),
  };
};
const historyFor = (leadId) => ({
  events: events
    .filter((e) => e.lead_id === leadId)
    .map((e) => ({ ...e, actor: U(e.actor_id)?.name })),
  visits: visits
    .filter((v) => v.lead_id === leadId)
    .map((v) => ({ ...v, project_name: P(v.project_id)?.name, agent: U(v.agent_id)?.name })),
  messages: chatMsgs.filter((m) => chats.some((c) => c.id === m.chat_id && c.lead_id === leadId)),
  documents: leadDocuments.filter((d) => d.lead_id === leadId),
});
const unitRow = (u) => {
  const t = T(u.unit_type_id),
    tw = towers.find((x) => x.id === u.tower_id),
    p = P(u.project_id),
    b = bookings.find((x) => x.unit_id === u.id && x.status !== 'cancelled'),
    cs = priceOf(u);
  return {
    ...u,
    type_name: t?.name,
    bhk: t?.bhk,
    carpet_sqft: t?.carpet_sqft,
    builtup_sqft: t?.builtup_sqft,
    super_sqft: t?.super_sqft,
    floorplan_url: t?.floorplan_url,
    tower: tw?.name,
    project_name: p.name,
    rate_sqft: p.rate_sqft,
    hold_by_name: U(u.hold_by)?.name || null,
    booking_id: b?.id || null,
    sold_by_name: U(b?.sold_by)?.name || null,
    broker_name: U(b?.broker_id)?.name || null,
    booking_date: b?.booking_date || null,
    customer_name: ['admin', 'sales'].includes(me.role) ? U(b?.customer_id)?.name || null : null,
    price: cs.total,
    base_price: cs.base,
  };
};
const ticketRow = (t) => {
  const u = UN(t.unit_id),
    c = U(t.customer_id);
  return {
    ...t,
    unit_no: u?.unit_no,
    project_name: P(u?.project_id)?.name,
    customer_name: c?.name,
    customer_phone: c?.phone,
    assigned_name: U(t.assigned_to)?.name || null,
    thumb: ticketFiles.find((f) => f.ticket_id === t.id)?.url || null,
    comments: ticketComments.filter((x) => x.ticket_id === t.id).length,
  };
};

// ---------- routes ----------
const routes = [];
const on = (method, pattern, fn) =>
  routes.push({
    method,
    re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/?]+)') + '(?:\\?.*)?$'),
    fn,
  });
const need = (...roles) => {
  if (!roles.includes(me.role)) throw err(403, 'You do not have access to this');
};
const needModule = (module) => {
  if (me.role !== 'admin' && me.profile?.module_access?.[module] !== true)
    throw err(403, 'You do not have access to this module');
};

on('GET', '/api/me', () => ({
  user: { ...clone(me), whatsapp: waNumbers.find((w) => w.user_id === me.id) || null },
  org: clone({ ...org, bridge_secret: undefined }),
  publicUrl: location.origin,
}));
on('PATCH', '/api/me/profile', (_, b) => {
  if (b.availability) me.profile.availability = b.availability;
  if (b.ai_twin) me.profile.ai_twin = { ...me.profile.ai_twin, ...b.ai_twin };
  return clone(me);
});

on('GET', '/api/reports/options', () => {
  need('admin');
  return clone(demoReportOptions({ projects, users, leads }));
});
on('GET', '/api/reports/analytics', (query) => {
  need('admin');
  return clone(
    demoReport({ projects, users, leads, visits, bookings, payments, units, commissions }, query),
  );
});

on('GET', '/api/dashboard/analytics', (query) => {
  need('admin');
  const months = Number(query.months || 6);
  if (![6, 12].includes(months)) throw err(400, 'Dashboard period must be 6 or 12 months');
  const live = bookings.filter(
    (b) => b.status !== 'cancelled' && (b.booking_origin || 'sale') === 'sale',
  );
  const rows = Array.from({ length: months }, (_, index) => {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - (months - 1 - index));
    const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const bs = live.filter((b) => b.booking_date?.startsWith(month));
    const vs = visits.filter((v) => v.scheduled_at?.startsWith(month));
    return {
      month,
      leads: leads.filter((l) => l.created_at?.startsWith(month)).length,
      visits_scheduled: vs.filter((v) => ['scheduled', 'confirmed', 'done'].includes(v.status))
        .length,
      visits_completed: vs.filter((v) => v.status === 'done').length,
      units: bs.length,
      sales_value: bs.reduce((sum, b) => sum + Number(b.deal_value), 0),
      collections: payments
        .filter((p) => p.paid_on?.startsWith(month) && live.some((b) => b.id === p.booking_id))
        .reduce((sum, p) => sum + Number(p.amount), 0),
    };
  });
  const counts = new Map();
  for (const lead of leads.filter((l) => l.created_at?.slice(0, 7) >= rows[0].month))
    counts.set(lead.source, (counts.get(lead.source) || 0) + 1);
  return clone({
    months,
    rows,
    sources: [...counts]
      .map(([source, leads]) => ({ source, leads }))
      .sort((a, b) => b.leads - a.leads),
  });
});

on('GET', '/api/dashboard', (query) => {
  const month =
    query.month ||
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
  const inRange = (value) => {
    const day = String(value || '').slice(0, 10);
    return query.from && query.to ? day >= query.from && day <= query.to : day.startsWith(month);
  };
  const live = bookings.filter(
    (b) => b.status !== 'cancelled' && (b.booking_origin || 'sale') === 'sale',
  );
  if (me.role === 'admin') {
    const count = (arr, k) =>
      Object.entries(arr.reduce((a, x) => ({ ...a, [x[k]]: (a[x[k]] || 0) + 1 }), {})).map(
        ([key, n]) => ({ [k]: key, n }),
      );
    const trend = Array.from({ length: 6 }, (_, i) => {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - (5 - i));
      const m = d.toISOString().slice(0, 7);
      const bs = live.filter((b) => b.booking_date.startsWith(m));
      return { month: m, value: bs.reduce((s, b) => s + b.deal_value, 0), units: bs.length };
    });
    const mb = live.filter((b) => inRange(b.booking_date));
    const visitRows = visits.filter(
      (v) =>
        ['scheduled', 'confirmed'].includes(v.status) &&
        new Date(v.scheduled_at) > Date.now() - 4 * 3600e3,
    );
    return {
      role: 'admin',
      inventory: count(units, 'status'),
      sales: { units: mb.length, value: mb.reduce((s, b) => s + b.deal_value, 0) },
      collected: payments.filter((p) => inRange(p.paid_on)).reduce((s, p) => s + p.amount, 0),
      pipeline: count(leads, 'stage'),
      visits: visitRows
        .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
        .slice(0, 8)
        .map((v) => {
          const l = leads.find((x) => x.id === v.lead_id);
          return { ...v, name: l?.name, phone: l?.phone, agent: U(v.agent_id)?.name };
        }),
      visits_count: visitRows.length,
      visits_next_7_days_count: visitRows.filter(
        (v) =>
          new Date(v.scheduled_at) >= Date.now() &&
          new Date(v.scheduled_at) <= Date.now() + 7 * 864e5,
      ).length,
      followups: leads
        .filter((l) => l.followup_at && !['booked', 'lost'].includes(l.stage))
        .sort((a, b) => (a.followup_at || '').localeCompare(b.followup_at || ''))
        .slice(0, 8)
        .map((l) => ({ ...l, agent: U(l.assigned_to)?.name })),
      tickets: {
        open: tickets.filter((t) => ['open', 'in_progress'].includes(t.status)).length,
        late: tickets.filter(
          (t) => ['open', 'in_progress'].includes(t.status) && new Date(t.sla_due_at) < new Date(),
        ).length,
      },
      leaderboard: users
        .filter((u) => ['sales', 'broker'].includes(u.role))
        .map((u) => {
          const bs = mb.filter((b) => b.sold_by === u.id || b.broker_id === u.id);
          return {
            id: u.id,
            name: u.name,
            role: u.role,
            units: bs.length,
            value: bs.reduce((s, b) => s + b.deal_value, 0),
          };
        })
        .sort((a, b) => b.units - a.units || b.value - a.value),
      trend,
    };
  }
  if (['sales', 'broker'].includes(me.role)) {
    const mine = scopeLeads();
    const myLeadIds = new Set(mine.map((l) => l.id));
    const stageCount = Object.entries(
      mine.reduce((a, l) => ({ ...a, [l.stage]: (a[l.stage] || 0) + 1 }), {}),
    ).map(([stage, n]) => ({ stage, n }));
    const mb = live.filter(
      (b) => (b.sold_by === me.id || b.broker_id === me.id) && inRange(b.booking_date),
    );
    const cm = commissions.filter((c) => c.user_id === me.id);
    const visitRows = visits.filter(
      (v) =>
        ['scheduled', 'confirmed'].includes(v.status) &&
        myLeadIds.has(v.lead_id) &&
        new Date(v.scheduled_at) > Date.now() - 4 * 3600e3,
    );
    return {
      role: me.role,
      pipeline: stageCount,
      visits_count: visitRows.length,
      visits: visitRows.slice(0, 8).map((v) => {
        const l = leads.find((x) => x.id === v.lead_id);
        return { ...v, name: l?.name, phone: l?.phone, lead_id: l?.id };
      }),
      followups: mine
        .filter((l) => l.followup_at && !['booked', 'lost'].includes(l.stage))
        .sort((a, b) => (a.followup_at || '').localeCompare(b.followup_at || ''))
        .slice(0, 8),
      sold: { units: mb.length, value: mb.reduce((s, b) => s + b.deal_value, 0) },
      earnings: {
        pending: cm
          .filter((c) => ['pending', 'approved'].includes(c.status))
          .reduce((s, c) => s + c.amount, 0),
        paid: cm.filter((c) => c.status === 'paid').reduce((s, c) => s + c.amount, 0),
        month: cm
          .filter((c) => inRange(c.created_at) && c.status !== 'void')
          .reduce((s, c) => s + c.amount, 0),
      },
      waiting: chats
        .filter((c) => c.agent_id === me.id)
        .map((c) => ({ c, last: chatMsgs.filter((m) => m.chat_id === c.id).at(-1) }))
        .filter((x) => x.last?.sender === 'customer')
        .map(({ c }) => {
          const l = leads.find((x) => x.id === c.lead_id);
          return { id: c.id, name: l.name, phone: l.phone, last_customer_at: c.last_customer_at };
        }),
      target: me.profile.target_units || 0,
    };
  }
  if (me.role === 'maintenance') {
    const open = tickets.filter((t) => ['open', 'in_progress'].includes(t.status));
    return {
      role: 'maintenance',
      tickets: {
        open: open.length,
        mine: open.filter((t) => t.assigned_to === me.id).length,
        late: open.filter((t) => new Date(t.sla_due_at) < new Date()).length,
        resolved_week: tickets.filter(
          (t) => t.resolved_at && Date.now() - new Date(t.resolved_at) < 7 * 864e5,
        ).length,
      },
    };
  }
  return { role: me.role };
});
on('GET', '/api/notifications', () =>
  clone(notifications.filter((x) => x.user_id === me.id).slice(0, 60)),
);
on('POST', '/api/notifications/read', () => {
  notifications.forEach((x) => {
    if (x.user_id === me.id) x.read = true;
  });
  return null;
});

// team
on('GET', '/api/teams', () => {
  need('admin');
  return clone(
    teams.map((team) => ({
      ...team,
      member_count: users.filter((user) => user.team_id === team.id).length,
    })),
  );
});
on('POST', '/api/teams', (_, body) => {
  need('admin');
  if (
    !['admin', 'sales', 'broker', 'maintenance', 'staff'].includes(body.role) ||
    !body.name?.trim()
  )
    throw err(400, 'Choose a team role and name');
  if (
    teams.some(
      (team) =>
        team.role === body.role && team.name.toLowerCase() === body.name.trim().toLowerCase(),
    )
  )
    throw err(409, 'A team with this name already exists for this role');
  const team = { id: nid('team'), role: body.role, name: body.name.trim(), created_at: now() };
  teams.push(team);
  return { ...clone(team), member_count: 0 };
});
on('GET', '/api/team/:id/history', (params) => {
  need('admin');
  if (!U(params.id)) throw err(404, 'Team member not found');
  return clone(
    teamMemberHistory
      .filter((entry) => entry.user_id === params.id)
      .sort((a, b) => b.changed_at.localeCompare(a.changed_at)),
  );
});
on('GET', '/api/team', (q) => {
  if (me.role !== 'admin' && q.role !== 'sales') throw err(403, 'Admins only');
  return clone(
    users
      .filter((u) => !q.role || u.role === q.role)
      .map((u) => ({
        ...u,
        whatsapp: waNumbers.find((w) => w.user_id === u.id)?.display || null,
        open_leads: leads.filter(
          (l) => l.assigned_to === u.id && !['booked', 'lost'].includes(l.stage),
        ).length,
        units_sold: bookings.filter(
          (b) => (b.sold_by === u.id || b.broker_id === u.id) && b.status !== 'cancelled',
        ).length,
        properties:
          u.role === 'customer'
            ? bookings
                .filter((b) => b.customer_id === u.id && b.status !== 'cancelled')
                .map((b) => ({
                  booking_id: b.id,
                  project_id: UN(b.unit_id).project_id,
                  project_name: P(UN(b.unit_id).project_id).name,
                  unit_id: b.unit_id,
                  unit_no: UN(b.unit_id).unit_no,
                  possession_date: b.possession_date || null,
                  lead_number: leads.find((l) => l.id === b.lead_id)?.lead_number,
                  booking_origin: b.booking_origin || 'sale',
                }))
            : [],
      })),
  );
});
on('POST', '/api/team', (_, b) => {
  need('admin');
  if (!['admin', 'sales', 'broker', 'maintenance', 'staff'].includes(b.role))
    throw err(400, 'Pick a staff role');
  if (!teams.some((team) => team.id === b.team_id && team.role === b.role))
    throw err(400, 'Choose a team for this person');
  if (!b.name || !b.email) throw err(400, 'Name and email are required');
  if (users.some((u) => u.email.toLowerCase() === b.email.toLowerCase()))
    throw err(409, 'This email is already registered');
  const defaults =
    b.role === 'sales'
      ? {
          salary: 25000,
          incentive: { type: 'percent', value: 0.25 },
          target_units: 2,
          availability: 'available',
          ai_twin: { mode: 'away', reply_after_min: 5 },
        }
      : b.role === 'broker'
        ? { commission: { type: 'percent', value: 2 }, firm: '' }
        : {};
  const u = {
    id: nid('u'),
    role: b.role,
    team_id: b.team_id,
    name: b.name,
    email: b.email,
    phone: b.phone || '',
    profile: { ...defaults, ...(b.profile || {}) },
    active: true,
    created_at: now(),
    joining_date: hrToday(),
  };
  users.push(u);
  return { ...clone(u), temp_password: 'Nv' + Math.random().toString(36).slice(2, 8) };
});
on('PATCH', '/api/team/:id', (p, b) => {
  need('admin');
  const u = U(p.id);
  if (!u) throw err(404, 'Not found');
  if (b.team_id && !teams.some((team) => team.id === b.team_id && team.role === u.role))
    throw err(400, 'Choose a team matching this person’s role');
  const nextProfile = merge(u.profile, b.profile || {});
  for (const field of ['salary', 'incentive', 'commission', 'target_units']) {
    const oldValue = u.profile?.[field] ?? null,
      newValue = nextProfile?.[field] ?? null;
    if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
    teamMemberHistory.push({
      id: nid('history'),
      user_id: u.id,
      field,
      old_value: oldValue,
      new_value: newValue,
      changed_by_name: me.name,
      changed_at: now(),
    });
    if (field === 'salary' && u.role !== 'customer') {
      const oldSalary = Number(oldValue || 0),
        newSalary = Number(newValue || 0);
      hrAppraisals.push({
        id: nid('appraisal'),
        user_id: u.id,
        appraisal_date: hrToday(),
        old_salary: oldSalary,
        new_salary: newSalary,
        increase_amount: newSalary - oldSalary,
        increase_percent: oldSalary
          ? Math.round(((newSalary - oldSalary) * 10000) / oldSalary) / 100
          : null,
        changed_by_name: me.name,
        created_at: now(),
      });
    }
  }
  Object.assign(u, {
    team_id: b.team_id ?? u.team_id,
    name: b.name ?? u.name,
    email: b.email ?? u.email,
    phone: b.phone ?? u.phone,
    active: b.active ?? u.active,
    profile: nextProfile,
  });
  return clone(u);
});
on('POST', '/api/team/:id/reset-password', () => {
  need('admin');
  return { temp_password: 'Nv' + Math.random().toString(36).slice(2, 8) };
});
on('PATCH', '/api/team/:id/module-access', (p, b) => {
  need('admin');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  if (
    Object.keys(b).some((key) => !['hr', 'finance'].includes(key)) ||
    Object.values(b).some((value) => typeof value !== 'boolean')
  )
    throw err(400, 'Choose valid module access');
  user.profile.module_access = { ...(user.profile.module_access || {}), ...b };
  return { id: user.id, module_access: clone(user.profile.module_access) };
});
on('GET', '/api/hr', () => {
  needModule('hr');
  const staff = users
    .filter((user) => user.role !== 'customer')
    .map((user) => ({
      id: user.id,
      name: user.name,
      role: user.role,
      team_id: user.team_id,
      team_name: teams.find((team) => team.id === user.team_id)?.name || null,
      phone: user.phone,
      email: user.email,
      active: user.active,
      joining_date: user.joining_date || user.created_at.slice(0, 10),
      department: user.profile?.department || null,
      salary: user.profile?.salary || 0,
      last_appraisal_date:
        hrAppraisals
          .filter((row) => row.user_id === user.id)
          .sort((a, b) => b.appraisal_date.localeCompare(a.appraisal_date))[0]?.appraisal_date ||
        null,
    }));
  return clone({
    staff,
    today: hrToday(),
    summary: {
      people: staff.filter((user) => user.active).length,
      present_today: hrAttendance.filter(
        (row) => row.day === hrToday() && row.status === 'present' && U(row.user_id)?.active,
      ).length,
      monthly_salary: staff
        .filter((user) => user.active)
        .reduce((sum, user) => sum + Number(user.salary), 0),
    },
  });
});
on('GET', '/api/hr/attendance', (q) => {
  needModule('hr');
  const month = q.month || hrToday().slice(0, 7);
  return clone(
    hrAttendance.filter(
      (row) => row.day.startsWith(month) && (!q.user_id || row.user_id === q.user_id),
    ),
  );
});
on('PUT', '/api/hr/attendance/:id/:day', (p, b) => {
  need('admin');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  if (!['present', 'absent', 'half_day', 'leave'].includes(b.status))
    throw err(400, 'Choose an attendance status');
  if (p.day < (user.joining_date || user.created_at.slice(0, 10)))
    throw err(400, 'Attendance date is before joining date');
  if (p.day > hrToday() && b.status !== 'leave')
    throw err(400, 'Future attendance can only be marked as leave');
  if (!user.active && p.day >= hrToday())
    throw err(409, 'Reactivate this staff member before marking current attendance');
  let row = hrAttendance.find((item) => item.user_id === user.id && item.day === p.day);
  if (row?.leave_request_id) throw err(409, 'This day belongs to an approved leave request');
  if (!row) {
    row = { id: nid('attendance'), user_id: user.id, day: p.day };
    hrAttendance.push(row);
  }
  Object.assign(row, { status: b.status, marked_by_name: me.name, updated_at: now() });
  return clone(row);
});
on('GET', '/api/hr/leave-requests/mine', () => {
  if (me.role === 'customer') throw err(403, 'No access');
  return clone(
    hrLeaveRequests
      .filter((row) => row.user_id === me.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
  );
});
on('GET', '/api/hr/leave-requests', (q) => {
  need('admin');
  return clone(
    hrLeaveRequests
      .filter((row) => !q.status || row.status === q.status)
      .map((row) => ({
        ...row,
        staff_name: U(row.user_id)?.name,
        role: U(row.user_id)?.role,
        department: U(row.user_id)?.profile?.department,
        decided_by_name: U(row.decided_by)?.name,
      }))
      .sort(
        (a, b) =>
          Number(b.status === 'pending') - Number(a.status === 'pending') ||
          b.created_at.localeCompare(a.created_at),
      ),
  );
});
on('POST', '/api/hr/leave-requests', (_, b) => {
  if (me.role === 'customer') throw err(403, 'No access');
  if (!me.active) throw err(409, 'Only active staff can request leave');
  const start = b.start_day,
    end = b.end_day;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(start || '') ||
    !/^\d{4}-\d{2}-\d{2}$/.test(end || '') ||
    end < start ||
    (Date.parse(end) - Date.parse(start)) / 864e5 + 1 > 366
  )
    throw err(400, 'Leave must cover 1 to 366 days');
  if (start < (me.joining_date || me.created_at.slice(0, 10)))
    throw err(400, 'Leave cannot begin before joining date');
  if (!['annual', 'sick', 'casual', 'unpaid', 'other'].includes(b.leave_type) || !b.reason?.trim())
    throw err(400, 'Choose a leave type and reason');
  if (
    hrLeaveRequests.some(
      (row) =>
        row.user_id === me.id &&
        ['pending', 'approved'].includes(row.status) &&
        row.start_day <= end &&
        row.end_day >= start,
    )
  )
    throw err(409, 'A pending or approved request overlaps these dates');
  const row = {
    id: nid('leave'),
    user_id: me.id,
    start_day: start,
    end_day: end,
    leave_type: b.leave_type,
    reason: b.reason.trim(),
    status: 'pending',
    created_at: now(),
  };
  hrLeaveRequests.push(row);
  return clone(row);
});
on('POST', '/api/hr/leave-requests/:id/cancel', (p) => {
  if (me.role === 'customer') throw err(403, 'No access');
  const row = hrLeaveRequests.find(
    (item) => item.id === p.id && item.user_id === me.id && item.status === 'pending',
  );
  if (!row) throw err(409, 'Only your pending request can be cancelled');
  row.status = 'cancelled';
  return clone(row);
});
on('POST', '/api/hr/leave-requests/:id/decision', (p, b) => {
  need('admin');
  const row = hrLeaveRequests.find((item) => item.id === p.id);
  if (!row) throw err(404, 'Leave request not found');
  if (row.status !== 'pending') throw err(409, 'This leave request has already been decided');
  if (!['approved', 'rejected'].includes(b.decision)) throw err(400, 'Choose approve or reject');
  if (b.decision === 'rejected' && !b.note?.trim()) throw err(400, 'Give a reason for rejection');
  if (b.decision === 'approved') {
    if (!U(row.user_id)?.active)
      throw err(409, 'Reactivate this staff member before approving leave');
    const days = [];
    for (let day = Date.parse(row.start_day); day <= Date.parse(row.end_day); day += 864e5)
      days.push(new Date(day).toISOString().slice(0, 10));
    const conflict = hrAttendance.find(
      (item) =>
        item.user_id === row.user_id &&
        days.includes(item.day) &&
        (['present', 'half_day'].includes(item.status) || item.leave_request_id),
    );
    if (conflict) throw err(409, `Attendance on ${conflict.day} conflicts with this leave request`);
    for (const day of days) {
      let attendance = hrAttendance.find(
        (item) => item.user_id === row.user_id && item.day === day,
      );
      if (!attendance) {
        attendance = { id: nid('attendance'), user_id: row.user_id, day };
        hrAttendance.push(attendance);
      }
      Object.assign(attendance, {
        status: 'leave',
        leave_request_id: row.id,
        marked_by_name: me.name,
        updated_at: now(),
      });
    }
  }
  Object.assign(row, {
    status: b.decision,
    decision_note: b.note || null,
    decided_by: me.id,
    decided_at: now(),
  });
  return clone(row);
});
// Payroll mirrors the server's calendar-day calculation and immutable revisions.
on('GET', '/api/hr/payroll', (q) => {
  need('admin');
  const month = q.month || hrToday().slice(0, 7);
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) || month > hrToday().slice(0, 7))
    throw err(400, 'Invalid payroll month');
  return clone({
    month,
    salary_basis: 'current_at_export',
    policy: 'calendar_days_paid_leave_manual_statutory',
    rows: users
      .filter(
        (user) =>
          user.role !== 'customer' &&
          (user.joining_date || user.created_at.slice(0, 10)) < `${month}-32`,
      )
      .map((user) => {
        const records = hrAttendance.filter(
          (row) => row.user_id === user.id && row.day.startsWith(month),
        );
        const count = (status) => records.filter((row) => row.status === status).length;
        const latest = hrPayrollDeductions
          .filter((row) => row.user_id === user.id && row.month === month)
          .at(-1);
        return calculatePayroll(
          {
            id: user.id,
            name: user.name,
            role: user.role,
            department: user.profile?.department || null,
            joining_date: user.joining_date || user.created_at.slice(0, 10),
            active: user.active,
            current_monthly_salary: user.profile?.salary || 0,
            present_days: count('present'),
            absent_days: count('absent'),
            half_days: count('half_day'),
            leave_days: count('leave'),
            unpaid_leave_days: records.filter(
              (row) =>
                row.status === 'leave' &&
                hrLeaveRequests.find((request) => request.id === row.leave_request_id)
                  ?.leave_type === 'unpaid',
            ).length,
            recorded_days: records.length,
            ...Object.fromEntries(
              PAYROLL_DEDUCTION_KEYS.map((key) => [`${key}_deduction`, latest?.[key] || 0]),
            ),
            deduction_revision_id: latest?.id || null,
            deduction_note: latest?.note || null,
          },
          month,
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});
on('GET', '/api/hr/payroll/:month/:id/deductions', (p) => {
  need('admin');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  return clone(
    hrPayrollDeductions.filter((row) => row.user_id === user.id && row.month === p.month).reverse(),
  );
});
on('POST', '/api/hr/payroll/:month/:id/deductions', (p, b) => {
  need('admin');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(p.month) || p.month > hrToday().slice(0, 7))
    throw err(400, 'Invalid payroll month');
  if (Object.keys(b).some((key) => ![...PAYROLL_DEDUCTION_KEYS, 'note'].includes(key)))
    throw err(400, 'Unsupported payroll deduction field');
  const amounts = Object.fromEntries(
    PAYROLL_DEDUCTION_KEYS.map((key) => {
      const value = Number(b[key]);
      if (
        b[key] === undefined ||
        !Number.isFinite(value) ||
        value < 0 ||
        Math.abs(Math.round(value * 100) - value * 100) > 0.000001
      )
        throw err(400, 'Enter valid deduction amounts');
      return [key, value];
    }),
  );
  if (amounts.other > 0 && !b.note?.trim()) throw err(400, 'Explain other deductions in the note');
  const row = {
    id: nid('payroll-deduction'),
    user_id: user.id,
    month: p.month,
    ...amounts,
    note: b.note?.trim() || null,
    changed_by_name: me.name,
    created_at: now(),
  };
  hrPayrollDeductions.push(row);
  return clone(row);
});
on('PATCH', '/api/hr/staff/:id', (p, b) => {
  need('admin');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  if (b.joining_date) user.joining_date = b.joining_date;
  if (b.department) user.profile.department = b.department;
  if (b.active !== undefined) user.active = b.active;
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    joining_date: user.joining_date,
    department: user.profile.department,
    active: user.active,
  };
});
on('GET', '/api/hr/appraisals/:id', (p) => {
  needModule('hr');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  return clone(
    hrAppraisals
      .filter((row) => row.user_id === user.id)
      .sort((a, b) => b.appraisal_date.localeCompare(a.appraisal_date)),
  );
});
on('POST', '/api/hr/appraisals/:id', (p, b) => {
  need('admin');
  const user = U(p.id);
  if (!user || user.role === 'customer') throw err(404, 'Staff member not found');
  const oldSalary = Number(user.profile.salary || 0),
    newSalary = Number(b.new_salary);
  if (!Number.isFinite(newSalary) || newSalary < 0 || newSalary === oldSalary || !b.appraisal_date)
    throw err(400, 'Enter a different valid salary and appraisal date');
  if (b.appraisal_date > hrToday()) throw err(400, 'Appraisal date cannot be in the future');
  if (hrAppraisals.some((row) => row.user_id === user.id && row.appraisal_date > b.appraisal_date))
    throw err(409, 'Appraisal date must follow the latest appraisal');
  const row = {
    id: nid('appraisal'),
    user_id: user.id,
    appraisal_date: b.appraisal_date,
    old_salary: oldSalary,
    new_salary: newSalary,
    increase_amount: newSalary - oldSalary,
    increase_percent: oldSalary
      ? Math.round(((newSalary - oldSalary) * 10000) / oldSalary) / 100
      : null,
    changed_by_name: me.name,
    created_at: now(),
  };
  hrAppraisals.push(row);
  user.profile.salary = newSalary;
  teamMemberHistory.push({
    id: nid('history'),
    user_id: user.id,
    field: 'salary',
    old_value: oldSalary,
    new_value: newSalary,
    changed_by_name: me.name,
    changed_at: now(),
  });
  return clone(row);
});
const financeReversal = (receiptId) => financeReversals.find((row) => row.receipt_id === receiptId);
const financePart = (part) => {
  const applied = financeAllocations.filter(
    (row) => row.installment_id === part.id && !financeReversal(row.receipt_id),
  );
  const principalPaid = applied.reduce((sum, row) => sum + Number(row.principal_amount), 0);
  const interestPaid = applied.reduce((sum, row) => sum + Number(row.interest_amount), 0);
  const interestWaived = financeWaivers
    .filter(
      (row) =>
        row.installment_id === part.id &&
        !financeReversals.some((reversal) => reversal.closure_id === row.closure_id),
    )
    .reduce((sum, row) => sum + Number(row.interest_amount), 0);
  const principalLeft = Math.max(
    0,
    Math.round((Number(part.principal_due) - principalPaid) * 100) / 100,
  );
  const interestLeft = Math.max(
    0,
    Math.round((Number(part.interest_due) - interestPaid - interestWaived) * 100) / 100,
  );
  const remaining = Math.round((principalLeft + interestLeft) * 100) / 100;
  const lastReceipt = financeReceipts
    .filter((receipt) => applied.some((row) => row.receipt_id === receipt.id))
    .at(-1);
  return {
    ...part,
    principal_paid: principalPaid,
    interest_paid: interestPaid,
    interest_waived: interestWaived,
    principal_left: principalLeft,
    interest_left: interestLeft,
    remaining_amount: remaining,
    amount_paid: principalPaid + interestPaid,
    payment_id: lastReceipt?.id || null,
    paid_on: lastReceipt?.paid_on || null,
    mode: lastReceipt?.mode || null,
    reference: lastReceipt?.reference || null,
    late_fee: lastReceipt?.late_fee_amount || 0,
    is_partial: principalPaid + interestPaid > 0 && remaining > 0,
    status:
      remaining === 0
        ? interestWaived
          ? 'settled'
          : 'paid'
        : part.due_date < hrToday()
          ? 'overdue'
          : principalPaid + interestPaid > 0
            ? 'partial'
            : 'pending',
  };
};
const financeRows = () =>
  financeLoans.map((loan) => {
    const booking = bookings.find((row) => row.id === loan.booking_id),
      unit = UN(booking.unit_id);
    const parts = financeInstallments.filter((row) => row.loan_id === loan.id).map(financePart);
    const collected = financeReceipts
      .filter((row) => row.loan_id === loan.id && !financeReversal(row.id))
      .reduce((sum, row) => sum + Number(row.amount), 0);
    const unpaid = parts.filter((part) => part.remaining_amount > 0);
    return {
      ...loan,
      unit_no: unit.unit_no,
      project_name: P(unit.project_id).name,
      lead_number: leads.find((row) => row.id === booking.lead_id)?.lead_number,
      collected,
      pending: unpaid.reduce((sum, row) => sum + Number(row.remaining_amount), 0),
      overdue_count: unpaid.filter((row) => row.due_date < hrToday()).length,
    };
  });
const financeDetail = (id) => {
  const loan = financeRows().find((row) => row.id === id);
  if (!loan) throw err(404, 'Finance record not found');
  const canSeeAll = me.role === 'admin' || me.profile?.module_access?.finance === true;
  if (!canSeeAll && !(me.role === 'customer' && loan.customer_id === me.id))
    throw err(403, 'No access to this loan');
  const { applicant, ...safe } = loan;
  return clone({
    ...safe,
    ...(canSeeAll ? { applicant } : {}),
    installments: financeInstallments.filter((row) => row.loan_id === id).map(financePart),
    ledger: financeReceipts
      .filter((row) => row.loan_id === id)
      .slice()
      .reverse()
      .map((row) => ({
        ...row,
        ...(financeReversal(row.id)
          ? {
              reversal_id: financeReversal(row.id).id,
              reversal_reason: financeReversal(row.id).reason,
              reversed_at: financeReversal(row.id).reversed_at,
              reversed_by_name: financeReversal(row.id).reversed_by_name,
            }
          : {}),
        allocations: financeAllocations
          .filter((part) => part.receipt_id === row.id)
          .map((part) => ({
            ...part,
            installment_no: financeInstallments.find((item) => item.id === part.installment_id)
              ?.installment_no,
          })),
      })),
    closure:
      financeClosures
        .filter(
          (row) =>
            row.loan_id === id &&
            !financeReversals.some((reversal) => reversal.closure_id === row.id),
        )
        .at(-1) || null,
    closure_history: financeClosures
      .filter((row) => row.loan_id === id)
      .map((row) => {
        const reversal = financeReversals.find((item) => item.closure_id === row.id);
        return {
          ...row,
          ...(reversal
            ? {
                reversal_id: reversal.id,
                reversal_reason: reversal.reason,
                reversed_at: reversal.reversed_at,
                reversed_by_name: reversal.reversed_by_name,
              }
            : {}),
        };
      }),
    outstanding: loan.pending,
    documents: financeDocuments.filter((row) => row.loan_id === id),
  });
};
on('GET', '/api/finance/plans', () => {
  needModule('finance');
  return clone(financePlans);
});
on('POST', '/api/finance/plans', (_, b) => {
  need('admin');
  if (!b.name?.trim() || Number(b.months) < 1 || Number(b.months) > 360)
    throw err(400, 'Enter a valid EMI plan');
  const plan = {
    id: nid('fplan'),
    name: b.name.trim(),
    months: Number(b.months),
    annual_rate: Number(b.annual_rate),
    down_payment_pct: Number(b.down_payment_pct),
    late_fee_flat: Number(b.late_fee_flat || 0),
    active: true,
    created_at: now(),
  };
  financePlans.push(plan);
  return clone(plan);
});
on('PATCH', '/api/finance/plans/:id', (p, b) => {
  need('admin');
  const plan = financePlans.find((row) => row.id === p.id);
  if (!plan) throw err(404, 'Plan not found');
  plan.active = !!b.active;
  return clone(plan);
});
on('GET', '/api/finance/bookings', () => {
  needModule('finance');
  return clone(
    bookings
      .filter(
        (b) =>
          b.status !== 'cancelled' &&
          (b.booking_origin || 'sale') === 'sale' &&
          Number(b.deal_value) > 0 &&
          !financeLoans.some((loan) => loan.booking_id === b.id),
      )
      .map((b) => ({
        id: b.id,
        deal_value: b.deal_value,
        booking_date: b.booking_date,
        customer_id: b.customer_id,
        unit_no: UN(b.unit_id).unit_no,
        project_name: P(UN(b.unit_id).project_id).name,
        lead_number: leads.find((lead) => lead.id === b.lead_id)?.lead_number,
        customer_name: U(b.customer_id)?.name || '',
        customer_email: U(b.customer_id)?.email || '',
      })),
  );
});
on('GET', '/api/finance', () => {
  needModule('finance');
  const loans = financeRows();
  return clone({
    loans,
    summary: {
      total_given: loans.reduce((sum, row) => sum + Number(row.principal), 0),
      total_collected: loans.reduce((sum, row) => sum + Number(row.collected), 0),
      total_pending: loans.reduce((sum, row) => sum + Number(row.pending), 0),
      overdue_customers: loans.filter((row) => row.overdue_count > 0),
    },
  });
});
on('GET', '/api/finance/mine', () => {
  need('customer');
  return financeLoans
    .filter((row) => row.customer_id === me.id)
    .map((row) => financeDetail(row.id));
});
on('GET', '/api/finance/loans/:id', (p) => financeDetail(p.id));
on('POST', '/api/finance/loans', (_, b) => {
  need('admin');
  const booking = bookings.find((row) => row.id === b.booking_id),
    plan = financePlans.find((row) => row.id === b.plan_id && row.active);
  if (
    !booking ||
    booking.status === 'cancelled' ||
    (booking.booking_origin || 'sale') !== 'sale' ||
    Number(booking.deal_value) <= 0
  )
    throw err(409, 'Finance requires a recorded property sale');
  if (!plan) throw err(404, 'Active EMI plan not found');
  if (financeLoans.some((row) => row.booking_id === booking.id))
    throw err(409, 'This booking already has a finance plan');
  if (
    !b.name ||
    !b.phone ||
    !b.email ||
    !b.pan ||
    !b.aadhaar ||
    !b.address ||
    !b.monthly_income ||
    !b.bank_name ||
    !b.bank_account ||
    !b.bank_ifsc
  )
    throw err(400, 'Complete all customer details');
  if (b.first_due_date < booking.booking_date)
    throw err(400, 'First EMI date cannot be before booking');
  let customer = U(booking.customer_id),
    fresh = false;
  if (customer && customer.email.toLowerCase() !== b.email.toLowerCase())
    throw err(409, 'Use the buyer login email already linked to this booking');
  if (!customer) {
    customer = users.find((user) => user.email.toLowerCase() === b.email.toLowerCase());
    if (customer && customer.role !== 'customer') throw err(409, 'This email belongs to staff');
    if (!customer) {
      customer = {
        id: nid('u'),
        role: 'customer',
        name: b.name,
        email: b.email,
        phone: norm(b.phone),
        profile: {},
        active: true,
        created_at: now(),
        must_change_password: true,
      };
      users.push(customer);
      fresh = true;
    }
    booking.customer_id = customer.id;
  }
  const sale = Math.round(Number(booking.deal_value) * 100),
    down = Math.round((sale * Number(plan.down_payment_pct)) / 100);
  const principal = sale - down,
    interest = Math.round((principal * Number(plan.annual_rate) * Number(plan.months)) / 1200);
  const loan = {
    id: nid('floan'),
    booking_id: booking.id,
    customer_id: customer.id,
    plan_id: plan.id,
    plan_name: plan.name,
    applicant_name: b.name,
    applicant_phone: norm(b.phone),
    applicant_email: b.email,
    applicant: {
      pan: b.pan,
      aadhaar: b.aadhaar,
      address: b.address,
      monthly_income: b.monthly_income,
      bank_name: b.bank_name,
      bank_account: b.bank_account,
      bank_ifsc: b.bank_ifsc,
    },
    whatsapp_consent: !!b.whatsapp_consent,
    sale_value: sale / 100,
    down_payment: down / 100,
    principal: principal / 100,
    annual_rate: plan.annual_rate,
    months: plan.months,
    total_interest: interest / 100,
    total_due: (principal + interest) / 100,
    late_fee_flat: plan.late_fee_flat,
    first_due_date: b.first_due_date,
    status: 'active',
    created_at: now(),
  };
  financeLoans.push(loan);
  let assignedPrincipal = 0,
    assignedInterest = 0;
  for (let i = 0; i < plan.months; i += 1) {
    const pc =
      i === plan.months - 1 ? principal - assignedPrincipal : Math.floor(principal / plan.months);
    const ic =
      i === plan.months - 1 ? interest - assignedInterest : Math.floor(interest / plan.months);
    assignedPrincipal += pc;
    assignedInterest += ic;
    const first = new Date(`${b.first_due_date}T00:00:00Z`),
      monthIndex = first.getUTCMonth() + i;
    const year = first.getUTCFullYear() + Math.floor(monthIndex / 12),
      month = monthIndex % 12;
    const day = Math.min(first.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    financeInstallments.push({
      id: nid('femi'),
      loan_id: loan.id,
      installment_no: i + 1,
      due_date: new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10),
      principal_due: pc / 100,
      interest_due: ic / 100,
      amount_due: (pc + ic) / 100,
    });
  }
  return {
    id: loan.id,
    booking_id: booking.id,
    customer_id: customer.id,
    principal: loan.principal,
    total_due: loan.total_due,
    first_due_date: b.first_due_date,
    status: loan.status,
    lead_number: leads.find((row) => row.id === booking.lead_id)?.lead_number,
    unit_no: UN(booking.unit_id).unit_no,
    customer_login: fresh
      ? { email: customer.email, temp_password: 'Nv' + Math.random().toString(36).slice(2, 12) }
      : null,
  };
});
const recordDemoReceipt = (loan, b, onlyInstallment = null, kind = 'payment') => {
  if (!loan) throw err(404, 'Finance record not found');
  if (loan.status !== 'active') throw err(409, 'Loan is closed');
  const amount = Math.round(Number(b.amount) * 100),
    fee = Math.round(Number(b.late_fee || 0) * 100);
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(fee) ||
    fee < 0 ||
    fee > amount
  )
    throw err(400, 'Enter a valid payment amount');
  const previous = financeReceipts.find((row) => row.request_id && row.request_id === b.request_id);
  if (previous) {
    if (financeReversal(previous.id))
      throw err(409, 'This payment was reversed; use a new request ID for the correction');
    return clone({ ...previous, replayed: true });
  }
  let remaining = amount - fee;
  const parts = financeInstallments
    .filter((row) => row.loan_id === loan.id && (!onlyInstallment || row.id === onlyInstallment))
    .sort((a, c) => a.due_date.localeCompare(c.due_date));
  const allocations = [];
  for (const part of parts) {
    if (!remaining) break;
    const balance = financePart(part);
    const interest = Math.min(remaining, Math.round(balance.interest_left * 100));
    remaining -= interest;
    const principal = Math.min(remaining, Math.round(balance.principal_left * 100));
    remaining -= principal;
    if (interest || principal)
      allocations.push({
        installment_id: part.id,
        interest_amount: interest / 100,
        principal_amount: principal / 100,
      });
  }
  if (remaining || (amount === fee && kind !== 'settlement'))
    throw err(409, 'Payment exceeds the remaining EMI balance');
  const receipt = {
    id: nid('fpay'),
    loan_id: loan.id,
    request_id: b.request_id || null,
    kind,
    amount: amount / 100,
    late_fee_amount: fee / 100,
    paid_on: b.paid_on || hrToday(),
    mode: b.mode,
    reference: b.reference || null,
    note: b.note || null,
    recorded_by_name: me.name,
    created_at: now(),
  };
  financeReceipts.push(receipt);
  allocations.forEach((part) => financeAllocations.push({ receipt_id: receipt.id, ...part }));
  if (
    kind === 'payment' &&
    financeInstallments
      .filter((row) => row.loan_id === loan.id)
      .every((row) => financePart(row).remaining_amount === 0)
  ) {
    loan.status = 'closed';
    financeClosures.push({
      id: nid('fclose'),
      loan_id: loan.id,
      final_receipt_id: receipt.id,
      waived_interest: 0,
      late_fee_due: 0,
      waived_late_fee: 0,
      reason: 'All scheduled EMIs paid',
      closed_on: receipt.paid_on,
      closed_by_name: me.name,
      created_at: now(),
    });
  }
  return clone({ ...receipt, allocations, customer_id: loan.customer_id, replayed: false });
};
on('POST', '/api/finance/loans/:id/payments', (p, b) => {
  need('admin');
  if (!b.request_id) throw err(400, 'Payment request ID is required');
  return recordDemoReceipt(
    financeLoans.find((row) => row.id === p.id),
    b,
  );
});
on('POST', '/api/finance/installments/:id/pay', (p, b) => {
  need('admin');
  const part = financeInstallments.find((row) => row.id === p.id);
  if (!part) throw err(404, 'Installment not found');
  const balance = financePart(part);
  if (!balance.remaining_amount) throw err(409, 'This EMI is already paid');
  const loan = financeLoans.find((row) => row.id === part.loan_id),
    fee = Number(b.late_fee ?? (b.paid_on > part.due_date ? loan.late_fee_flat : 0));
  return recordDemoReceipt(
    loan,
    { ...b, amount: b.amount ?? balance.remaining_amount + fee, late_fee: fee },
    part.id,
  );
});
on('POST', '/api/finance/loans/:id/receipts/:receiptId/reverse', (p, b) => {
  need('admin');
  if (Object.keys(b || {}).some((key) => key !== 'reason') || !b.reason?.trim())
    throw err(400, 'Reversal reason is required');
  const loan = financeLoans.find((row) => row.id === p.id);
  if (!loan) throw err(404, 'Finance record not found');
  const latest = financeReceipts
    .filter((row) => row.loan_id === loan.id && !financeReversal(row.id))
    .at(-1);
  if (!latest || latest.id !== p.receiptId)
    throw err(409, 'Reverse the newest active receipt first');
  const closure = financeClosures
    .filter(
      (row) =>
        row.loan_id === loan.id &&
        !financeReversals.some((reversal) => reversal.closure_id === row.id),
    )
    .at(-1);
  if (loan.status === 'closed' && closure?.final_receipt_id !== latest.id)
    throw err(409, 'A closed loan can only reopen by reversing its final receipt');
  const reversal = {
    id: nid('frev'),
    loan_id: loan.id,
    receipt_id: latest.id,
    closure_id: closure?.final_receipt_id === latest.id ? closure.id : null,
    amount: latest.amount,
    late_fee_amount: latest.late_fee_amount,
    reason: b.reason.trim(),
    reversed_at: now(),
    reversed_by_name: me.name,
  };
  financeReversals.push(reversal);
  if (reversal.closure_id) loan.status = 'active';
  notify(
    loan.customer_id,
    'payment',
    `Finance receipt was reversed. Your EMI balance has been updated.`,
    '/finance-portal',
  );
  return clone(reversal);
});
on('POST', '/api/finance/loans/:id/close', (p, b) => {
  need('admin');
  const loan = financeLoans.find((row) => row.id === p.id);
  if (!loan) throw err(404, 'Finance record not found');
  if (loan.status !== 'active') throw err(409, 'Loan is closed');
  if (!b.reason?.trim()) throw err(400, 'Settlement reason is required');
  const parts = financeInstallments.filter((row) => row.loan_id === loan.id).map(financePart);
  const interest = parts.reduce((sum, row) => sum + Number(row.interest_left), 0);
  const principal = parts.reduce((sum, row) => sum + Number(row.principal_left), 0);
  const waiver = Number(b.waive_interest || 0),
    feeDue = Number(b.late_fee_due || 0),
    feeWaiver = Number(b.waive_late_fee || 0);
  if (waiver < 0 || waiver > interest || feeDue < 0 || feeWaiver < 0 || feeWaiver > feeDue)
    throw err(400, 'Invalid settlement waiver');
  const expected = Math.round((principal + interest - waiver + feeDue - feeWaiver) * 100) / 100;
  if (Math.abs(Number(b.final_amount) - expected) > 0.001)
    throw err(409, 'Final amount does not match settlement');
  const closureId = nid('fclose');
  let left = Math.round(waiver * 100);
  for (const part of parts.slice().reverse()) {
    const amount = Math.min(left, Math.round(part.interest_left * 100));
    left -= amount;
    if (amount)
      financeWaivers.push({
        loan_id: loan.id,
        closure_id: closureId,
        installment_id: part.id,
        interest_amount: amount / 100,
      });
  }
  const receipt = expected
    ? recordDemoReceipt(
        loan,
        { ...b, amount: expected, late_fee: feeDue - feeWaiver },
        null,
        'settlement',
      )
    : null;
  loan.status = 'closed';
  const closure = {
    id: closureId,
    loan_id: loan.id,
    final_receipt_id: receipt?.id || null,
    waived_interest: waiver,
    late_fee_due: feeDue,
    waived_late_fee: feeWaiver,
    reason: b.reason,
    closed_on: b.paid_on || hrToday(),
    closed_by_name: me.name,
    created_at: now(),
  };
  financeClosures.push(closure);
  return clone({ ...closure, receipt });
});
on('POST', '/api/finance/loans/:id/documents', (p, b) => {
  need('admin');
  if (!financeLoans.some((row) => row.id === p.id)) throw err(404, 'Loan not found');
  const files = b.getAll('files');
  const rows = files.map((file) => {
    const row = {
      id: nid('fdoc'),
      loan_id: p.id,
      receipt_id: b.get('receipt_id') || b.get('payment_id') || null,
      category: b.get('category') || 'other',
      title: file.name,
      file_name: file.name,
      mime_type: file.type,
      size_bytes: file.size,
      created_at: now(),
      url: URL.createObjectURL(file),
    };
    financeDocuments.push(row);
    return row;
  });
  return clone(rows);
});
on('POST', '/api/homeowners', (_, b) => {
  need('admin');
  const unit = UN(b.unit_id),
    project = P(b.project_id),
    ownerPhone = norm(b.phone);
  if (
    !b.name?.trim() ||
    !b.email?.trim() ||
    ownerPhone.length < 10 ||
    !project ||
    !unit ||
    unit.project_id !== project.id ||
    !/^\d{4}-\d{2}-\d{2}$/.test(b.possession_date || '')
  )
    throw err(400, 'Enter the owner, project, flat and possession date');
  if (unit.status === 'hold') throw err(409, 'Release the unit hold before adding a home owner');
  let booking = bookings.find((row) => row.unit_id === unit.id && row.status !== 'cancelled');
  if (booking?.customer_id) throw err(409, 'This flat already has a home owner');
  let lead = booking ? leads.find((row) => row.id === booking.lead_id) : null;
  if (booking && b.lead_number && lead?.lead_number !== b.lead_number.toUpperCase())
    throw err(409, 'The flat is already linked to a different Lead Number');
  if (!lead && b.lead_number) {
    lead = leads.find((row) => row.lead_number === b.lead_number.toUpperCase());
    if (!lead) throw err(404, 'Lead Number not found');
  }
  if (lead?.project_id && lead.project_id !== project.id)
    throw err(400, 'Lead Number belongs to another project');
  if (!lead) {
    const matches = leads.filter(
      (row) => row.phone === ownerPhone && (!row.project_id || row.project_id === project.id),
    );
    if (matches.length > 1)
      throw err(409, 'More than one lead has this phone. Enter the Lead Number');
    if (
      matches[0] &&
      matches[0].email?.toLowerCase() !== b.email.toLowerCase() &&
      matches[0].name?.trim().toLowerCase() !== b.name.trim().toLowerCase()
    )
      throw err(409, 'This phone belongs to another lead. Enter the Lead Number');
    lead = matches[0];
  }
  if (!lead) {
    lead = {
      id: nid('l'),
      lead_number: nextLeadNumber(),
      org_id: 'org',
      project_id: project.id,
      name: b.name.trim(),
      phone: ownerPhone,
      email: b.email.toLowerCase(),
      source: 'walk_in',
      stage: 'booked',
      temperature: 'warm',
      created_at: now(),
      updated_at: now(),
    };
    leads.push(lead);
  }
  let owner = users.find((user) => user.email.toLowerCase() === b.email.toLowerCase());
  if (owner && owner.role !== 'customer') throw err(409, 'This email belongs to a staff account');
  const fresh = !owner;
  if (owner) Object.assign(owner, { name: b.name.trim(), phone: ownerPhone, active: true });
  else {
    owner = {
      id: nid('u'),
      org_id: 'org',
      role: 'customer',
      team_id: null,
      name: b.name.trim(),
      phone: ownerPhone,
      email: b.email.toLowerCase(),
      profile: {},
      active: true,
      must_change_password: true,
      created_at: now(),
    };
    users.push(owner);
  }
  const takenPossession = b.possession_date <= new Date().toISOString().slice(0, 10);
  if (booking) {
    booking.customer_id = owner.id;
    booking.possession_date = b.possession_date;
  } else {
    booking = {
      id: nid('bk'),
      org_id: 'org',
      unit_id: unit.id,
      lead_id: lead.id,
      customer_id: owner.id,
      sold_by: null,
      broker_id: null,
      deal_value: 0,
      discount: 0,
      booking_amount: 0,
      booking_date: b.possession_date,
      status: takenPossession ? 'possession' : 'booked',
      schedule: [],
      possession_date: b.possession_date,
      booking_origin: 'home_owner',
      notes: 'Imported home ownership; sale amount not recorded',
      created_at: now(),
    };
    bookings.push(booking);
    unit.status = takenPossession ? 'sold' : 'booked';
  }
  lead.stage = 'booked';
  lead.unit_id = unit.id;
  log(lead.id, me.id, 'stage', `Home owner ${owner.name} linked to ${unit.unit_no}`);
  return {
    id: owner.id,
    name: owner.name,
    phone: owner.phone,
    email: owner.email,
    active: owner.active,
    project_id: project.id,
    unit_id: unit.id,
    unit_no: unit.unit_no,
    possession_date: b.possession_date,
    booking_id: booking.id,
    booking_origin: booking.booking_origin || 'sale',
    lead_number: lead.lead_number,
    temp_password: fresh ? 'Nv' + Math.random().toString(36).slice(2, 10) : null,
  };
});
on('PATCH', '/api/homeowners/:id', (p, b) => {
  need('admin');
  const owner = U(p.id);
  if (!owner || owner.role !== 'customer') throw err(404, 'Home owner not found');
  if (
    b.email &&
    users.some((user) => user.id !== owner.id && user.email.toLowerCase() === b.email.toLowerCase())
  )
    throw err(409, 'An account with this email already exists');
  const property = b.booking_id
    ? bookings.find((row) => row.id === b.booking_id && row.customer_id === owner.id)
    : null;
  if (b.possession_date && !property) throw err(404, 'Home owner property not found');
  if (b.unit_id && property && b.unit_id !== property.unit_id) {
    if (property.booking_origin !== 'home_owner')
      throw err(409, 'Recorded sales cannot be moved from the home owner form');
    const nextUnit = UN(b.unit_id);
    if (!nextUnit || nextUnit.project_id !== b.project_id)
      throw err(400, 'Choose a unit in this project');
    if (
      nextUnit.status === 'hold' ||
      bookings.some((row) => row.unit_id === nextUnit.id && row.status !== 'cancelled')
    )
      throw err(409, 'This flat is unavailable');
    const oldUnit = UN(property.unit_id);
    if (oldUnit) oldUnit.status = 'available';
    nextUnit.status = property.status === 'possession' ? 'sold' : 'booked';
    property.unit_id = nextUnit.id;
    const lead = leads.find((row) => row.id === property.lead_id);
    if (
      lead &&
      !bookings.some(
        (row) => row.id !== property.id && row.lead_id === lead.id && row.status !== 'cancelled',
      )
    ) {
      lead.project_id = b.project_id;
      lead.unit_id = nextUnit.id;
    }
  }
  if (property && b.possession_date) property.possession_date = b.possession_date;
  Object.assign(owner, {
    name: b.name ?? owner.name,
    phone: b.phone ? norm(b.phone) : owner.phone,
    email: b.email?.toLowerCase() ?? owner.email,
    active: b.active ?? owner.active,
  });
  return clone(owner);
});
on('PUT', '/api/org', (_, b) => {
  need('admin');
  Object.assign(org, {
    name: b.name ?? org.name,
    phone: b.phone ?? org.phone,
    email: b.email ?? org.email,
    address: b.address ?? org.address,
    rera_promoter: b.rera_promoter ?? org.rera_promoter,
    settings: merge(org.settings, b.settings || {}),
  });
  return clone(org);
});
on('GET', '/api/integrations', () => {
  need('admin');
  return {
    meta: {
      webhook_url: `${location.origin}/webhooks/meta`,
      verify_token: 'demo-only',
      app_secret_configured: false,
      visit_reminder_template_configured: false,
      pages: [],
    },
    leadsathi: {
      webhook_url: `https://nivaas.yourdomain.com/bridge/leadsathi/${org.id}?secret=${org.bridge_secret}`,
    },
    whatsapp: {
      webhook_url: 'https://nivaas.yourdomain.com/webhooks/whatsapp',
      verify_token: 'nivaas-verify-123',
      webhook_enabled: false,
      numbers: waNumbers.map((w) => ({ ...w, agent: U(w.user_id)?.name || null })),
    },
  };
});
on('GET', '/api/meta-inbox', () => {
  need('admin', 'sales');
  return [];
});
on('POST', '/api/integrations/meta-pages', () => {
  need('admin');
  throw err(400, 'Use a real workspace to connect external provider accounts.');
});
on('POST', '/api/integrations/whatsapp', (_, b) => {
  need('admin');
  if (!b.phone_number_id || !b.access_token)
    throw err(400, 'Phone number ID and access token are required');
  let w = waNumbers.find((number) => number.phone_number_id === b.phone_number_id);
  if (w)
    Object.assign(w, {
      user_id: b.user_id || null,
      waba_id: b.waba_id || null,
      display: b.display,
      access_token: b.access_token,
    });
  else {
    w = {
      id: nid('wa'),
      org_id: 'org',
      user_id: b.user_id || null,
      phone_number_id: b.phone_number_id,
      waba_id: b.waba_id || null,
      display: b.display,
      access_token: b.access_token,
    };
    waNumbers.push(w);
  }
  return {
    id: w.id,
    display: w.display,
    phone_number_id: w.phone_number_id,
    waba_id: w.waba_id,
    user_id: w.user_id,
  };
});
on('DELETE', '/api/integrations/whatsapp/:id', (p) => {
  const i = waNumbers.findIndex((w) => w.id === p.id);
  if (i >= 0) waNumbers.splice(i, 1);
  return null;
});
on('POST', '/api/integrations/rotate-secret', () => {
  org.bridge_secret = Math.random().toString(16).slice(2);
  return null;
});

// projects & inventory
const projectFull = (id) => {
  const p = P(id);
  if (!p) throw err(404, 'Project not found');
  const us = units.filter((u) => u.project_id === id);
  return clone({
    ...p,
    towers: towers.filter((t) => t.project_id === id),
    unit_types: types.filter((t) => t.project_id === id),
    media: mediaRows.filter((m) => m.project_id === id).sort((a, b) => a.sort - b.sort),
    updates: updates
      .filter((u) => u.project_id === id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    stats: {
      total: us.length,
      available: us.filter((u) => u.status === 'available').length,
      hold: us.filter((u) => u.status === 'hold').length,
      sold: us.filter((u) => ['booked', 'sold'].includes(u.status)).length,
    },
  });
};
on('GET', '/api/projects', () => {
  need('admin', 'sales', 'broker');
  return clone(
    projects.map((p) => {
      const us = units.filter((u) => u.project_id === p.id);
      const ts = types.filter((t) => t.project_id === p.id);
      return {
        ...p,
        total: us.length,
        available: us.filter((u) => u.status === 'available').length,
        sold: us.filter((u) => ['booked', 'sold'].includes(u.status)).length,
        from_price: Math.min(...ts.map((t) => t.super_sqft * p.rate_sqft)),
        bhks: [...new Set(ts.map((t) => t.bhk))].join(', '),
      };
    }),
  );
});
on('GET', '/api/projects/:id', (p) => {
  need('admin', 'sales', 'broker');
  return projectFull(p.id);
});
on('POST', '/api/projects', (_, b) => {
  need('admin');
  if (!b.name) throw err(400, 'Project name is required');
  const p = {
    id: nid('p'),
    org_id: 'org',
    name: b.name,
    city: b.city || 'Jaipur',
    rate_sqft: Number(b.rate_sqft) || 0,
    status: 'pre_launch',
    charges: {
      parking: 300000,
      club: 150000,
      maintenance_deposit: 75000,
      gst_pct: 5,
      stamp_pct: 6,
      registration: 30000,
    },
    payment_plan: S.projects[0].payment_plan,
    amenities: [],
    highlights: [],
    sales_pool: [],
    created_at: now(),
  };
  projects.push(p);
  return projectFull(p.id);
});
on('PUT', '/api/projects/:id', (p, b) => {
  need('admin');
  Object.assign(P(p.id), b);
  return projectFull(p.id);
});
on('POST', '/api/projects/:id/unit-types', (p, b) => {
  need('admin');
  const t = { id: nid('t'), project_id: p.id, bathrooms: 2, balconies: 1, ...b };
  types.push(t);
  return t;
});
on('PUT', '/api/unit-types/:id', (p, b) => {
  need('admin');
  const t = T(p.id);
  Object.assign(t, b);
  return t;
});
on('POST', '/api/projects/:id/towers', (p, b) => {
  need('admin');
  if (!b.name || !b.floors || !b.per_floor)
    throw err(400, 'Tower name, floors and units per floor are required');
  const tw = { id: nid('tw'), project_id: p.id, name: b.name, floors: Number(b.floors) };
  towers.push(tw);
  for (let f = 1; f <= tw.floors; f++)
    for (let k = 1; k <= Number(b.per_floor); k++) {
      const no = `${f}${String(k).padStart(2, '0')}-${b.name}`;
      if (units.some((u) => u.project_id === p.id && u.unit_no === no))
        throw err(409, `${no} already exists`);
      units.push({
        id: nid('un'),
        project_id: p.id,
        tower_id: tw.id,
        unit_type_id:
          (b.types || [])[k - 1] ||
          (b.types || [])[0] ||
          types.find((t) => t.project_id === p.id)?.id,
        unit_no: no,
        floor: f,
        facing: (b.facing || [])[k - 1] || null,
        plc_pct: Number((b.plc || [])[k - 1] || 0),
        price_override: null,
        status: 'available',
      });
    }
  return tw;
});
on('POST', '/api/projects/:id/media', (p, b) => {
  need('admin');
  const out = [];
  for (const f of b.getAll ? b.getAll('files') : []) {
    const m = {
      id: nid('m'),
      project_id: p.id,
      unit_type_id: b.get('unit_type_id') || null,
      unit_id: b.get('unit_id') || null,
      kind: f.type.startsWith('video')
        ? 'video'
        : f.type === 'application/pdf'
          ? 'brochure'
          : b.get('kind') === 'floorplan'
            ? 'floorplan'
            : 'image',
      url: URL.createObjectURL(f),
      title: b.get('title') || f.name.replace(/\.[^.]+$/, ''),
      sort: 99,
    };
    mediaRows.push(m);
    out.push(m);
  }
  return out;
});
on('DELETE', '/api/media/:id', (p) => {
  const i = mediaRows.findIndex((m) => m.id === p.id);
  if (i >= 0) mediaRows.splice(i, 1);
  return null;
});
on('POST', '/api/projects/:id/updates', (p, b) => {
  need('admin', 'sales');
  if (!b.title) throw err(400, 'Title is required');
  const tw = towers.find((t) => t.id === b.tower_id);
  const u = {
    id: nid('up'),
    project_id: p.id,
    title: b.title,
    body: b.body || null,
    tower_id: b.tower_id || null,
    tower_name: tw?.name || null,
    stage_name: b.stage_name || null,
    progress_pct: Number(b.progress_pct || 0),
    media_url: b.media_url || null,
    media_urls: b.media_urls || (b.media_url ? [b.media_url] : []),
    created_at: now(),
  };
  updates.unshift(u);
  return clone(u);
});
on('DELETE', '/api/projects/:projectId/updates/:updateId', (p) => {
  const i = updates.findIndex((u) => u.id === p.updateId);
  if (i >= 0) updates.splice(i, 1);
  return { ok: true };
});
on('GET', '/api/units', (q) => {
  need('admin', 'sales', 'broker');
  return clone(
    units
      .filter(
        (u) =>
          (!q.project_id || u.project_id === q.project_id) && (!q.status || u.status === q.status),
      )
      .map(unitRow),
  );
});
on('GET', '/api/finance/reminders', () => {
  need('admin');
  return [];
});
on('POST', '/api/finance/reminders/:id/review', () => {
  need('admin');
  throw err(404, 'Reminder not found');
});

on('PATCH', '/api/units/:id', (p, b) => {
  const u = UN(p.id);
  if (!u) throw err(404, 'Unit not found');
  if (b.action === 'hold') {
    const expired =
      u.status === 'hold' && (!u.hold_until || Date.parse(u.hold_until) <= Date.now());
    if (u.status !== 'available' && !expired) throw err(409, `${u.unit_no} is not available`);
    Object.assign(u, {
      status: 'hold',
      hold_by: me.id,
      hold_until: new Date(Date.now() + org.settings.holds.hours * 3600e3).toISOString(),
    });
    notify(
      null,
      'inventory',
      `${me.name} put ${u.unit_no} on hold for ${org.settings.holds.hours} h`,
      '/inventory',
    );
  } else if (b.action === 'extend') {
    if (
      u.status !== 'hold' ||
      Date.parse(u.hold_until) <= Date.now() ||
      (me.role !== 'admin' && u.hold_by !== me.id)
    )
      throw err(409, 'Only the active hold owner (or an admin) can extend this hold');
    u.hold_until = new Date(Date.now() + org.settings.holds.hours * 3600e3).toISOString();
  } else if (b.action === 'release') {
    if (u.status !== 'hold' || Date.parse(u.hold_until) <= Date.now())
      throw err(409, 'Unit is not on an active hold');
    if (me.role !== 'admin' && u.hold_by !== me.id)
      throw err(403, 'Only the person who held it (or an admin) can release it');
    Object.assign(u, { status: 'available', hold_by: null, hold_until: null });
  } else if (b.action === 'block' || b.action === 'unblock') {
    need('admin');
    if (!(b.action === 'block' ? ['available', 'hold'] : ['blocked']).includes(u.status))
      throw err(
        409,
        b.action === 'block'
          ? 'Only available or held units can be blocked'
          : 'Only blocked units can be made available',
      );
    Object.assign(u, {
      status: b.action === 'block' ? 'blocked' : 'available',
      hold_by: null,
      hold_until: null,
    });
  } else {
    need('admin');
    Object.assign(u, {
      plc_pct: b.plc_pct ?? u.plc_pct,
      price_override: b.price_override === '' ? null : (b.price_override ?? u.price_override),
      facing: b.facing ?? u.facing,
      notes: b.notes ?? u.notes,
    });
  }
  return clone(u);
});

on('GET', '/api/quotes', (q) => {
  need('admin', 'sales');
  return clone(
    priceQuotes
      .filter(
        (x) =>
          (me.role === 'admin' || x.created_by === me.id || x.status === 'approved') &&
          (!q.unit_id || x.unit_id === q.unit_id) &&
          (!q.status ||
            (x.status === 'pending' && Date.parse(x.expires_at) <= Date.now()
              ? 'expired'
              : x.status) === q.status),
      )
      .map((x) => ({
        ...x,
        status:
          x.status === 'pending' && Date.parse(x.expires_at) <= Date.now() ? 'expired' : x.status,
        unit_no: UN(x.unit_id).unit_no,
        project_name: P(UN(x.unit_id).project_id).name,
        lead_name: x.lead_id ? leads.find((l) => l.id === x.lead_id)?.name : null,
        created_by_name: U(x.created_by).name,
      })),
  );
});
on('POST', '/api/quotes', (_, b) => {
  need('admin', 'sales');
  const u = UN(b.unit_id);
  if (!u) throw err(404, 'Unit not found');
  const activeHold = u.status === 'hold' && u.hold_until && Date.parse(u.hold_until) > Date.now();
  if (
    !['available', 'hold'].includes(u.status) ||
    (activeHold && u.hold_by !== me.id && me.role !== 'admin')
  )
    throw err(409, 'This unit is not available for an offer');
  const lead = b.lead_id ? leads.find((l) => l.id === b.lead_id) : null;
  if (b.lead_id && !lead) throw err(404, 'Lead not found');
  if (lead?.project_id && lead.project_id !== u.project_id)
    throw err(400, 'Lead and unit must belong to the same project');
  const list = priceOf(u).total,
    discount = Number(b.discount);
  if (!Number.isFinite(discount) || discount < 1 || discount >= list)
    throw err(400, 'Discount must be between 1 and the unit price');
  if (typeof b.note !== 'string' && b.note != null) throw err(400, 'Offer note must be text');
  if ((b.note || '').length > 1000) throw err(400, 'Offer note is too long');
  const quote = {
    id: nid('quote'),
    org_id: 'org',
    unit_id: u.id,
    lead_id: lead?.id || null,
    created_by: me.id,
    list_price: list,
    discount,
    proposed_price: list - discount,
    note: b.note || null,
    status: me.role === 'admin' ? 'approved' : 'pending',
    expires_at: new Date(Date.now() + 7 * 86400e3).toISOString(),
    decided_by: me.role === 'admin' ? me.id : null,
    decided_at: me.role === 'admin' ? now() : null,
    decision_note: null,
    created_at: now(),
  };
  priceQuotes.unshift(quote);
  if (quote.status === 'pending')
    notify(
      null,
      'inventory',
      `Discount approval requested for ${inr(discount)} on ${u.unit_no}`,
      '/inventory',
    );
  return clone(quote);
});
on('PATCH', '/api/quotes/:id', (p, b) => {
  need('admin');
  if (!['approved', 'rejected'].includes(b.status))
    throw err(400, 'Decision must be approved or rejected');
  const quote = priceQuotes.find((x) => x.id === p.id);
  if (!quote) throw err(404, 'Price offer not found');
  if (quote.status !== 'pending') throw err(409, 'This offer has already been decided');
  if (Date.parse(quote.expires_at) <= Date.now()) {
    quote.status = 'expired';
    throw err(409, 'This offer has expired');
  }
  quote.status = b.status;
  quote.decided_by = me.id;
  quote.decided_at = now();
  quote.decision_note = b.decision_note || null;
  notify(null, 'inventory', `Your price offer was ${quote.status}`, '/inventory');
  return clone(quote);
});

// leads
const timelineFor = (leadId, customer = false, limited = false) => {
  const lead = leads.find((row) => row.id === leadId);
  if (!lead) return [];
  const related = bookings.filter(
      (row) =>
        row.lead_id === leadId &&
        (me.role === 'admin' ||
          (me.role === 'customer' && row.customer_id === me.id) ||
          (me.role === 'sales' && row.sold_by === me.id) ||
          (me.role === 'broker' && row.broker_id === me.id)),
    ),
    ids = new Set(related.map((row) => row.id));
  const rows = [
    {
      id: `lead-${lead.id}`,
      kind: 'lead',
      label: 'Lead created',
      detail: lead.lead_number,
      at: lead.created_at,
    },
  ];
  for (const b of related) {
    const unit = UN(b.unit_id);
    rows.push({
      id: `booking-${b.id}`,
      kind: 'booking',
      label: 'Flat booked',
      detail: unit?.unit_no,
      at: b.created_at,
      booking_id: b.id,
    });
    if (
      b.status !== 'booked' &&
      !bookingEvents.some((row) => row.booking_id === b.id && row.kind === 'status')
    )
      rows.push({
        id: `booking-current-${b.id}`,
        kind: 'handover',
        label: 'Current booking status',
        detail: `${unit?.unit_no}: ${b.status}`,
        at: b.updated_at || b.created_at,
        booking_id: b.id,
      });
  }
  for (const e of bookingEvents.filter((row) => ids.has(row.booking_id)))
    rows.push({
      ...e,
      actor: U(e.actor_id)?.name,
      label:
        e.kind === 'handover'
          ? 'Handover updated'
          : e.kind === 'status'
            ? 'Booking status changed'
            : 'Buyer record updated',
      at: e.created_at,
    });
  for (const p of payments.filter((row) => ids.has(row.booking_id)))
    rows.push({
      id: p.id,
      kind: 'payment',
      label: 'Payment received',
      detail: `${UN(bookings.find((b) => b.id === p.booking_id)?.unit_id)?.unit_no}: INR ${Number(p.amount).toLocaleString('en-IN')}${p.milestone ? ` · ${p.milestone}` : ''}`,
      at: p.created_at || p.paid_on,
      booking_id: p.booking_id,
    });
  for (const d of bookingDocuments.filter((row) => ids.has(row.booking_id)))
    rows.push({
      id: d.id,
      kind: 'document',
      label: 'Buyer document added',
      detail: d.title,
      at: d.created_at,
      booking_id: d.booking_id,
    });
  for (const r of financeReceipts.filter((row) =>
    financeLoans.some((f) => f.id === row.loan_id && ids.has(f.booking_id)),
  )) {
    const f = financeLoans.find((x) => x.id === r.loan_id);
    rows.push({
      id: r.id,
      kind: 'emi',
      label: 'EMI payment received',
      detail: `${UN(bookings.find((b) => b.id === f.booking_id)?.unit_id)?.unit_no}: INR ${Number(r.amount).toLocaleString('en-IN')}`,
      at: r.created_at || r.paid_on,
      booking_id: f.booking_id,
    });
  }
  for (const c of financeClosures.filter((row) =>
    financeLoans.some((f) => f.id === row.loan_id && ids.has(f.booking_id)),
  )) {
    const f = financeLoans.find((x) => x.id === c.loan_id);
    rows.push({
      id: `closure-${c.id}`,
      kind: 'handover',
      label: 'Finance closed',
      detail: c.reason,
      at: c.created_at || c.closed_on,
      booking_id: f.booking_id,
    });
  }
  for (const reversal of financeReversals.filter((row) =>
    financeLoans.some((f) => f.id === row.loan_id && ids.has(f.booking_id)),
  )) {
    const loan = financeLoans.find((row) => row.id === reversal.loan_id),
      booking = bookings.find((row) => row.id === loan.booking_id);
    rows.push({
      id: reversal.id,
      kind: 'emi',
      label: reversal.closure_id ? 'Finance reopened; receipt reversed' : 'EMI receipt reversed',
      detail: `${UN(booking.unit_id)?.unit_no}: INR ${Number(reversal.amount).toLocaleString('en-IN')} · ${reversal.reason}`,
      at: reversal.reversed_at,
      actor: reversal.reversed_by_name,
      booking_id: booking.id,
    });
  }
  if (!customer) {
    for (const e of events.filter((row) => row.lead_id === leadId))
      rows.push({
        id: e.id,
        kind: e.kind,
        label: e.kind === 'call' ? 'Call' : e.kind === 'note' ? 'Note' : 'Lead activity',
        detail: e.body,
        at: e.created_at,
        actor: U(e.actor_id)?.name,
      });
    for (const v of visits.filter((row) => row.lead_id === leadId))
      rows.push({
        id: v.id,
        kind: 'visit',
        label: 'Site visit',
        detail: `${P(v.project_id)?.name || 'Project'} · ${v.status}`,
        at: v.scheduled_at,
      });
    if (!limited) {
      for (const m of chatMsgs.filter((row) =>
        chats.some((c) => c.id === row.chat_id && c.lead_id === leadId),
      ))
        rows.push({
          id: m.id,
          kind: 'message',
          label: m.sender === 'customer' ? 'WhatsApp from client' : 'WhatsApp message',
          detail: m.body,
          at: m.created_at,
        });
      for (const d of leadDocuments.filter((row) => row.lead_id === leadId))
        rows.push({
          id: d.id,
          kind: 'document',
          label: 'Lead document added',
          detail: d.title,
          at: d.created_at,
        });
    }
  }
  return rows.sort(
    (a, b) => new Date(b.at) - new Date(a.at) || String(b.id).localeCompare(String(a.id)),
  );
};
on('GET', '/api/leads', (q) => {
  need('admin', 'sales', 'broker');
  if (
    q.stage &&
    ![
      'new',
      'contacted',
      'qualified',
      'visit_scheduled',
      'visit_done',
      'negotiation',
      'booked',
      'lost',
    ].includes(q.stage)
  )
    throw err(400, 'Invalid lead stage');
  if (q.temperature && !['hot', 'warm', 'cold'].includes(q.temperature))
    throw err(400, 'Invalid lead temperature');
  if (q.source && q.source.length > 100) throw err(400, 'Lead source is too long');
  if (q.q && q.q.length > 160) throw err(400, 'Lead search is too long');
  const filtered = scopeLeads().filter((lead) => {
    if (
      !['stage', 'project_id', 'source', 'temperature'].every(
        (key) => !q[key] || lead[key] === q[key],
      )
    )
      return false;
    if (
      q.assigned_to &&
      (q.assigned_to === 'unassigned' ? lead.assigned_to : lead.assigned_to !== q.assigned_to)
    )
      return false;
    const assignee = U(lead.assigned_to);
    if (q.assigned_role && assignee?.role !== q.assigned_role) return false;
    if (q.project_team) {
      const project = P(lead.project_id);
      if (project?.id !== q.project_team) return false;
      if (
        project.sales_pool?.length
          ? !project.sales_pool.includes(lead.assigned_to)
          : assignee?.role !== 'sales'
      )
        return false;
    }
    return (
      !q.q ||
      `${lead.name} ${lead.phone} ${lead.lead_number}`.toLowerCase().includes(q.q.toLowerCase())
    );
  });
  return clone(filtered.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(leadRow));
});
on('GET', '/api/leads/duplicates', (q) => {
  need('admin', 'sales', 'broker');
  const phone = norm(q.phone);
  if (phone.length < 10 || phone.length > 15) throw err(400, 'Enter a valid phone number');
  const all = leads.filter((row) => row.phone === phone),
    visible = scopeLeads();
  return {
    matches: all
      .filter((row) => visible.includes(row))
      .slice(0, 5)
      .map((row) => ({
        id: row.id,
        lead_number: row.lead_number,
        name: row.name,
        stage: row.stage,
        created_at: row.created_at,
        project_name: P(row.project_id)?.name,
      })),
    other_match_exists: all.some((row) => !visible.includes(row)),
  };
});
on('GET', '/api/leads/:id', (p) => {
  const l = scopeLeads().find((x) => x.id === p.id || x.lead_number === p.id);
  if (!l) throw err(404, 'Lead not found');
  return clone({
    ...l,
    events: events
      .filter((e) => e.lead_id === l.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((e) => ({ ...e, actor: U(e.actor_id)?.name || null })),
    ...leadSignals(l),
    visits: visits
      .filter((v) => v.lead_id === l.id)
      .map((v) => ({ ...v, agent: U(v.agent_id)?.name })),
    chats: chats
      .filter((c) => c.lead_id === l.id)
      .map((c) => ({
        id: c.id,
        ai_enabled: c.ai_enabled,
        display: waNumbers.find((w) => w.id === c.wa_number_id)?.display,
        agent: U(c.agent_id)?.name,
      })),
    shares: shares
      .filter((s) => s.lead_id === l.id)
      .map((s) => ({ ...s, unit_no: UN(s.unit_id)?.unit_no })),
    documents: leadDocuments.filter((d) => d.lead_id === l.id),
    assigned: U(l.assigned_to)
      ? {
          id: l.assigned_to,
          name: U(l.assigned_to).name,
          role: U(l.assigned_to).role,
          phone: U(l.assigned_to).phone,
        }
      : null,
    broker: U(l.broker_id)
      ? { id: l.broker_id, name: U(l.broker_id).name, firm: U(l.broker_id).profile.firm }
      : null,
    project: P(l.project_id) ? { id: l.project_id, name: P(l.project_id).name } : null,
    unit: UN(l.unit_id)
      ? { id: l.unit_id, unit_no: UN(l.unit_id).unit_no, status: UN(l.unit_id).status }
      : null,
    timeline: timelineFor(l.id, false, me.role === 'broker'),
  });
});
on('POST', '/api/leads', (_, b) => {
  need('admin', 'sales', 'broker');
  const phone = norm(b.phone);
  if (!b.name || phone.length < 10) throw err(400, 'Name and a valid phone number are required');
  const d = leads.find((l) => l.phone === phone && l.stage !== 'lost');
  if (d)
    throw err(
      409,
      `This customer is already registered${U(d.broker_id || d.assigned_to) ? ' with ' + U(d.broker_id || d.assigned_to).name : ''}.`,
    );
  const isB = me.role === 'broker';
  if (b.lead_number) throw err(400, 'Lead Number is assigned automatically');
  const l = {
    id: nid('l'),
    lead_number: nextLeadNumber(),
    org_id: 'org',
    project_id: b.project_id || projects[0].id,
    name: b.name,
    phone,
    email: b.email || null,
    source: isB ? 'broker' : b.source || 'manual',
    stage: 'contacted',
    temperature: 'warm',
    budget: b.budget || null,
    config_pref: b.config_pref || null,
    purpose: b.purpose || null,
    timeline: b.timeline || null,
    notes: b.notes || null,
    ai_summary: null,
    broker_id: isB ? me.id : null,
    assigned_to: me.role === 'admin' ? b.assigned_to || null : me.id,
    assigned_at: now(),
    first_touch_at: now(),
    unit_id: null,
    created_at: now(),
    updated_at: now(),
  };
  leads.push(l);
  log(l.id, me.id, 'created', isB ? `Registered by broker ${me.name}` : `Added by ${me.name}`);
  if (me.role === 'admin' && !l.assigned_to && b.auto_assign) assign(l, null, me.id);
  return clone(l);
});
on('PATCH', '/api/leads/:id', (p, b) => {
  const l = scopeLeads().find((x) => x.id === p.id);
  if (!l) throw err(404, 'Lead not found');
  if (b.lead_number) throw err(400, 'Lead Number cannot be changed');
  const old = l.stage;
  for (const k of [
    'name',
    'email',
    'budget',
    'config_pref',
    'purpose',
    'timeline',
    'notes',
    'stage',
    'temperature',
    'project_id',
    'unit_id',
    'lost_reason',
    'followup_at',
    'followup_type',
    'followup_note',
  ])
    if (b[k] !== undefined) l[k] = b[k];
  if (l.assigned_to === me.id && !l.first_touch_at) l.first_touch_at = now();
  l.updated_at = now();
  if (b.stage && b.stage !== old)
    log(
      l.id,
      me.id,
      'stage',
      `Stage: ${old.replace('_', ' ')} → ${b.stage.replace('_', ' ')}${b.lost_reason ? ` (${b.lost_reason})` : ''}`,
    );
  if (b.stage && b.stage !== old)
    log(
      l.id,
      me.id,
      'stage',
      `Stage: ${old.replace('_', ' ')} â†’ ${b.stage.replace('_', ' ')}${b.lost_reason ? ` (${b.lost_reason})` : ''}`,
    );
  if (b.followup_at)
    log(
      l.id,
      me.id,
      'note',
      `Scheduled follow-up for ${new Date(b.followup_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} (${b.followup_type || 'call'})`,
    );
  return clone(l);
});
on('DELETE', '/api/leads/:id', (p) => {
  if (bookings.some((b) => b.lead_id === p.id)) throw err(409, 'Booked leads cannot be deleted');
  const idx = leads.findIndex((x) => x.id === p.id);
  if (idx !== -1) leads.splice(idx, 1);
  return null;
});
on('POST', '/api/leads/:id/documents', (p, form) => {
  const lead = scopeLeads().find((row) => row.id === p.id);
  if (!lead) throw err(404, 'Lead not found');
  const files = form.getAll('files');
  if (!files.length) throw err(400, 'Choose at least one document');
  return files.map((file) => {
    const document = {
      id: nid('ld'),
      lead_id: lead.id,
      title: file.name,
      file_name: file.name,
      mime_type: file.type,
      size_bytes: file.size,
      created_at: now(),
      url: URL.createObjectURL(file),
    };
    leadDocuments.push(document);
    return clone(document);
  });
});
on('POST', '/api/leads/:id/assign', (p, b) => {
  need('admin');
  return clone(
    assign(
      leads.find((l) => l.id === p.id),
      b.user_id || null,
      me.id,
      b.user_id ? 'manual' : 'auto',
    ),
  );
});
on('POST', '/api/leads/:id/events', (p, b) => {
  if (!b.body) throw err(400, 'Write something');
  log(p.id, me.id, b.kind === 'call' ? 'call' : 'note', b.body);
  const l = leads.find((x) => x.id === p.id);
  if (b.kind === 'call') {
    l.first_touch_at ||= now();
    if (l.stage === 'new') l.stage = 'contacted';
  }
  return null;
});
on('GET', '/api/visits', () =>
  clone(
    visits
      .filter((v) => scopeLeads().some((l) => l.id === v.lead_id))
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
      .map((v) => {
        const l = leads.find((x) => x.id === v.lead_id);
        const p = P(v.project_id);
        return {
          ...v,
          name: l?.name,
          phone: l?.phone,
          config_pref: l?.config_pref,
          project_name: p?.name,
          project_location: p?.location,
          project_map_url: p?.map_url,
          agent: U(v.agent_id)?.name,
        };
      }),
  ),
);
on('POST', '/api/visits', (_, b) => {
  let lead = b.lead_id ? leads.find((l) => l.id === b.lead_id) : null;
  if (!lead && b.name && b.phone) {
    lead = {
      id: nid('l'),
      lead_number: nextLeadNumber(),
      org_id: 'org',
      project_id: b.project_id || projects[0]?.id,
      name: b.name,
      phone: norm(b.phone),
      source: 'manual',
      stage: 'visit_scheduled',
      temperature: 'warm',
      assigned_to: me.id,
      created_at: now(),
      updated_at: now(),
    };
    leads.unshift(lead);
    log(lead.id, me.id, 'created', `Added lead and booked visit by ${me.name}`);
  }
  if (!lead) throw err(400, 'Please select or provide client details');
  const v = {
    id: nid('v'),
    org_id: 'org',
    lead_id: lead.id,
    project_id: b.project_id || lead.project_id,
    agent_id: lead.assigned_to || me.id,
    scheduled_at: new Date(b.scheduled_at).toISOString(),
    visitors_count: Number(b.visitors_count) || 1,
    transport: b.transport || 'self',
    pickup_address: b.pickup_address || null,
    status: 'scheduled',
    feedback: null,
    created_at: now(),
  };
  visits.unshift(v);
  if (['new', 'contacted', 'qualified'].includes(lead.stage)) lead.stage = 'visit_scheduled';
  log(
    lead.id,
    me.id,
    'visit',
    `Site visit booked for ${new Date(b.scheduled_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`,
  );
  return clone(v);
});
on('POST', '/api/leads/:id/visits', (p, b) => {
  const l = leads.find((x) => x.id === p.id);
  if (!b.scheduled_at) throw err(400, 'Pick a date and time');
  const v = {
    id: nid('v'),
    org_id: 'org',
    lead_id: l.id,
    project_id: l.project_id,
    agent_id: l.assigned_to || me.id,
    scheduled_at: new Date(b.scheduled_at).toISOString(),
    visitors_count: Number(b.visitors_count) || 1,
    transport: b.transport || 'self',
    pickup_address: b.pickup_address || null,
    status: 'scheduled',
    feedback: null,
    created_at: now(),
  };
  visits.unshift(v);
  if (['new', 'contacted', 'qualified'].includes(l.stage)) l.stage = 'visit_scheduled';
  log(
    l.id,
    me.id,
    'visit',
    `Site visit scheduled for ${new Date(b.scheduled_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`,
  );
  return clone(v);
});
on('PATCH', '/api/visits/:id', (p, b) => {
  const v = visits.find((x) => x.id === p.id);
  if (!v) throw err(404, 'Visit not found');
  Object.assign(v, {
    status: b.status ?? v.status,
    feedback: b.feedback ?? v.feedback,
    rating: b.rating ?? v.rating,
    interested_unit: b.interested_unit ?? v.interested_unit,
    transport: b.transport ?? v.transport,
    pickup_address: b.pickup_address ?? v.pickup_address,
    visitors_count: b.visitors_count ?? v.visitors_count,
  });
  if (b.reschedule_at) v.scheduled_at = new Date(b.reschedule_at).toISOString();
  const l = leads.find((x) => x.id === v.lead_id);
  if (l && b.status === 'done' && ['visit_scheduled', 'qualified', 'contacted'].includes(l.stage))
    l.stage = 'visit_done';
  if (l)
    log(l.id, me.id, 'visit', `Visit marked ${b.status}${b.feedback ? ': ' + b.feedback : ''}`);
  return clone(v);
});

// AI endpoints (objection, handover, passport, smart allocation)
on('POST', '/api/leads/:id/ai-objection', (p, b) => {
  const l = leads.find((x) => x.id === p.id);
  const pr = P(l?.project_id);
  const obj = b.objection || 'General inquiry';
  const script = `Namaste ${l?.name?.split(' ')[0] || 'there'}, thanks for sharing your concern about "${obj}". Iâ€™ll confirm the relevant details with the project team and get back to you. Please let me know if you would like to discuss this further.`;
  const keyFacts = [
    pr?.name && `Project record: ${pr.name}`,
    pr?.location && `Location on project record: ${pr.location}`,
    pr?.rate_sqft && `Rate on project record: ${pr.rate_sqft}`,
    pr?.possession && `Possession on project record: ${pr.possession}`,
    pr?.rera_no && `RERA number listed on project record: ${pr.rera_no}`,
    Array.isArray(pr?.amenities) &&
      pr.amenities.length &&
      `Amenities listed: ${pr.amenities.join(', ')}`,
    pr?.payment_plan && `Payment plan on project record: ${pr.payment_plan}`,
  ].filter(Boolean);
  return {
    objectionTitle: obj,
    key_facts: keyFacts,
    pitch_script: script,
    responseScript: script,
    whatsapp_message: script,
    isDraft: true,
    reviewNotice:
      'Draft for review. Project record details may be incomplete; confirm facts with the responsible project representative before sharing.',
  };
});

on('POST', '/api/leads/:id/ai-handover', (p, b) => {
  const l = leads.find((x) => x.id === p.id);
  const pr = P(l?.project_id);
  const brief = {
    summary: `CRM handover draft for ${l?.name || 'lead'}. Stage: ${l?.stage || 'not recorded'}. Configuration preference: ${l?.config_pref || 'not recorded'}. Buyer budget recorded: ${l?.budget || 'not recorded'}. Review the source activity before handover.`,
    keyInterest: [l?.config_pref, pr?.name].filter(Boolean).join(', ') || 'Not recorded',
    offeredPrice: 'No quote recorded in this draft. Review source activity.',
    criticalNotes: [
      'Confirm buyer preferences, quoted terms, approvals, and commitments from the source records.',
    ],
    recommendedAction:
      'Review the CRM timeline and confirm the next step with the assigned team member.',
    isDraft: true,
    reviewNotice:
      'AI generated draft. Check the lead timeline and source records before relying on or sharing this summary.',
  };
  if (l) l.handover_summary = brief;
  return brief;
});

on('POST', '/api/visits/:id/ai-passport', (p, b) => {
  const v = visits.find((x) => x.id === p.id);
  const passport = {
    flats_shown: b.flats_shown || '',
    price_quoted: b.price_quoted || '',
    commitments: b.commitments || '',
    questions: b.questions || '',
    record_id: p.id,
    recorded_at: now(),
    isDraft: true,
    reviewNotice: 'CRM-entered visit notes; these details are not independently verified.',
  };
  if (v) v.evidence_passport = passport;
  return { passport };
});

on('GET', '/api/visits/allocation-suggestions', (q) => {
  const t = q.time ? new Date(q.time).getTime() : Date.now();
  const salesUsers = users.filter((u) => u.role === 'sales' && u.active);
  const busy = [];
  const available = [];
  for (const u of salesUsers) {
    const conflict = visits.find(
      (v) =>
        v.agent_id === u.id &&
        ['scheduled', 'confirmed'].includes(v.status) &&
        Math.abs(new Date(v.scheduled_at).getTime() - t) < 90 * 60000,
    );
    if (conflict)
      busy.push({ user_id: u.id, name: u.name, conflicting_visit_at: conflict.scheduled_at });
    else available.push({ user_id: u.id, name: u.name });
  }
  return { busy, available };
});

// share
on('POST', '/api/share', (_, b) => {
  let s = shares.find(
    (x) =>
      x.created_by === me.id &&
      x.project_id === b.project_id &&
      (x.unit_id || null) === (b.unit_id || null) &&
      (x.lead_id || null) === (b.lead_id || null) &&
      !x.disabled_at &&
      (!x.expires_at || new Date(x.expires_at) > new Date()),
  );
  if (!s) {
    s = {
      id: nid('sh'),
      org_id: 'org',
      token: Math.random().toString(36).slice(2, 10),
      created_by: me.id,
      project_id: b.project_id,
      unit_id: b.unit_id || null,
      lead_id: b.lead_id || null,
      views: 0,
      last_viewed: null,
      expires_at: new Date(Date.now() + 30 * 864e5).toISOString(),
      disabled_at: null,
      created_at: now(),
    };
    shares.unshift(s);
    if (b.lead_id) log(b.lead_id, me.id, 'share', 'Shared a project link');
  }
  return { ...clone(s), url: `${location.origin}${location.pathname}#/s/${s.token}` };
});
on('GET', '/api/share', () =>
  clone(
    shares
      .filter((s) => me.role === 'admin' || s.created_by === me.id)
      .map((s) => ({
        ...s,
        project_name: P(s.project_id).name,
        unit_no: UN(s.unit_id)?.unit_no,
        lead_name: leads.find((l) => l.id === s.lead_id)?.name,
        lead_number: leads.find((l) => l.id === s.lead_id)?.lead_number,
        recent_opens: shareOpens
          .filter((row) => row.share_link_id === s.id)
          .map((row) => row.opened_at)
          .reverse()
          .slice(0, 20),
      })),
  ),
);
on('PATCH', '/api/share/:id', (p, b) => {
  need('admin');
  const s = shares.find((row) => row.id === p.id);
  if (!s) throw err(404, 'Share link not found');
  if (Object.keys(b).length !== 1 || !['expires_at', 'disabled'].includes(Object.keys(b)[0]))
    throw err(400, 'Set an expiry date or disable the link');
  if (b.disabled !== undefined) {
    if (b.disabled !== true) throw err(400, 'A disabled link cannot be re-enabled');
    s.disabled_at ||= now();
    s.disabled_by ||= me.id;
    return clone(s);
  }
  if (s.disabled_at) throw err(404, 'Active share link not found');
  if (b.expires_at !== null) {
    if (typeof b.expires_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.expires_at))
      throw err(400, 'Choose an expiry date');
    const expiry = new Date(`${b.expires_at}T23:59:59+05:30`);
    if (!Number.isFinite(expiry.getTime()) || expiry <= new Date())
      throw err(400, 'Expiry must be in the future');
    s.expires_at = expiry.toISOString();
  } else s.expires_at = null;
  return clone(s);
});
on('POST', '/api/share/:id/send-whatsapp', (p, b) => {
  const s = shares.find((x) => x.id === p.id && x.lead_id);
  if (!s) throw err(404, 'Choose a lead and create a tracked link first');
  if (s.disabled_at || (s.expires_at && new Date(s.expires_at) <= new Date()))
    throw err(409, 'This link is disabled or expired. Create a new link before sending.');
  const lead = leads.find((l) => l.id === s.lead_id);
  const chat = chats.find((c) => c.lead_id === s.lead_id);
  if (lead?.whatsapp_consent === 'opted_out')
    throw err(409, 'This client opted out of WhatsApp messages');
  if (!chat?.last_customer_at || Date.now() - new Date(chat.last_customer_at) > 24 * 3600e3)
    throw err(
      409,
      'The client must message this WhatsApp number within the last 24 hours before photos and videos can be sent',
    );
  const scope = UN(s.unit_id)?.unit_type_id;
  const items = mediaRows.filter(
    (m) =>
      m.project_id === s.project_id &&
      ['image', 'video'].includes(m.kind) &&
      (!s.unit_id ||
        m.unit_id === s.unit_id ||
        (!m.unit_id && (!m.unit_type_id || m.unit_type_id === scope))),
  );
  chatMsgs.push({
    id: nid('cm'),
    chat_id: chat.id,
    sender: 'agent',
    body: b.message,
    created_at: now(),
  });
  for (const m of items)
    chatMsgs.push({
      id: nid('cm'),
      chat_id: chat.id,
      sender: 'agent',
      body: `${m.kind}: ${m.title}`,
      created_at: now(),
    });
  log(
    s.lead_id,
    me.id,
    'share',
    `Sent ${UN(s.unit_id)?.unit_no || P(s.project_id).name} link on WhatsApp with ${items.length} media file(s)`,
  );
  return {
    link_sent: true,
    media: items.map((m) => ({ kind: m.kind, title: m.title, sent: true })),
  };
});

// chats
on('GET', '/api/chats', () => {
  need('admin', 'sales');
  return clone(
    chats
      .filter((c) => me.role === 'admin' || c.agent_id === me.id)
      .map((c) => {
        const l = leads.find((x) => x.id === c.lead_id);
        const ms = chatMsgs.filter((m) => m.chat_id === c.id);
        const last = ms.at(-1);
        return {
          ...c,
          name: l?.name,
          phone: l?.phone,
          stage: l?.stage,
          temperature: l?.temperature,
          display: waNumbers.find((w) => w.id === c.wa_number_id)?.display,
          agent: U(c.agent_id)?.name,
          last_body: last?.body,
          last_sender: last?.sender,
          last_at: last?.created_at,
        };
      })
      .sort((a, b) => (b.last_at || '').localeCompare(a.last_at || '')),
  );
});

on('POST', '/api/chats', (_, b) => {
  need('admin', 'sales');
  let lead = b.lead_id ? leads.find((l) => l.id === b.lead_id) : null;
  if (!lead && b.phone) {
    const ph = String(b.phone).replace(/\D/g, '');
    lead = leads.find((l) => l.phone === ph);
    if (!lead) {
      lead = {
        id: nid('l'),
        lead_number: nextLeadNumber(),
        org_id: 'org',
        name: b.name || 'Client',
        phone: ph,
        source: 'whatsapp',
        stage: 'contacted',
        temperature: 'warm',
        assigned_to: me.id,
        created_at: now(),
        updated_at: now(),
      };
      leads.unshift(lead);
      log(lead.id, me.id, 'created', `Started new WhatsApp chat by ${me.name}`);
    }
  }
  if (!lead) throw new Error('Please select a lead or enter a valid mobile number');
  const num = waNumbers.find((w) => w.user_id === me.id) || waNumbers[0];
  let chat = chats.find((c) => c.lead_id === lead.id);
  if (!chat) {
    chat = {
      id: nid('ch'),
      org_id: 'org',
      lead_id: lead.id,
      wa_number_id: num.id,
      agent_id: me.id,
      ai_enabled: true,
      last_customer_at: now(),
      last_agent_at: b.initial_message ? now() : null,
      pending_ai_at: null,
    };
    chats.unshift(chat);
  }
  if (b.initial_message?.trim()) {
    chatMsgs.push({
      id: nid('cm'),
      chat_id: chat.id,
      sender: 'agent',
      body: b.initial_message.trim(),
      created_at: now(),
    });
    chat.last_agent_at = now();
  }
  return clone({
    ...chat,
    name: lead.name,
    phone: lead.phone,
    display: num.display,
    messages: chatMsgs.filter((m) => m.chat_id === chat.id),
  });
});
on('GET', '/api/chats/:id', (p) => {
  const c = chats.find((x) => x.id === p.id);
  const l = leads.find((x) => x.id === c.lead_id);
  return clone({
    ...c,
    name: l.name,
    phone: l.phone,
    display: waNumbers.find((w) => w.id === c.wa_number_id)?.display,
    messages: chatMsgs.filter((m) => m.chat_id === c.id),
  });
});
on('POST', '/api/chats/:id/messages', (p, b) => {
  const c = chats.find((x) => x.id === p.id);
  const m = { id: nid('cm'), chat_id: c.id, sender: 'agent', body: b.text, created_at: now() };
  chatMsgs.push(m);
  c.last_agent_at = now();
  const l = leads.find((x) => x.id === c.lead_id);
  l.first_touch_at ||= now();
  return m;
});
on('PATCH', '/api/chats/:id', (p, b) => {
  const c = chats.find((x) => x.id === p.id);
  c.ai_enabled = !!b.ai_enabled;
  chatMsgs.push({
    id: nid('cm'),
    chat_id: c.id,
    sender: 'system',
    body: c.ai_enabled ? 'AI twin is back on for this chat' : `${me.name} took over this chat`,
    created_at: now(),
  });
  return null;
});
/** demo only: pretend the customer wrote on WhatsApp */
on('POST', '/demo/chats/:id/customer', async (p, b) => {
  const c = chats.find((x) => x.id === p.id);
  chatMsgs.push({
    id: nid('cm'),
    chat_id: c.id,
    sender: 'customer',
    body: b.text,
    created_at: now(),
  });
  c.last_customer_at = now();
  const agent = U(c.agent_id),
    twin = agent.profile.ai_twin || { mode: 'away' };
  if (!c.ai_enabled) return { replied: false };
  if (twin.mode === 'off') return { replied: false };
  if (twin.mode === 'away' && agent.profile.availability !== 'away' && !b.force) {
    c.pending_ai_at = new Date(Date.now() + (twin.reply_after_min || 5) * 60000).toISOString();
    return { replied: false, pending: twin.reply_after_min || 5 };
  }
  await twinReply(c);
  c.pending_ai_at = null;
  return { replied: true };
});
on('POST', '/demo/chats/:id/ai-now', async (p) => {
  const c = chats.find((x) => x.id === p.id);
  await twinReply(c);
  c.pending_ai_at = null;
  return { replied: true };
});
/** demo only: simulate LeadSathi sending a qualified lead */
on('POST', '/demo/leadsathi', () => {
  const names = ['Abhishek Tiwari', 'Megha Rathi', 'Kunal Bhatia', 'Sonal Pareek'];
  const name = names[Math.floor(Math.random() * names.length)];
  const l = {
    id: nid('l'),
    lead_number: nextLeadNumber(),
    org_id: 'org',
    project_id: 'saffron',
    name,
    phone: '91970' + Math.floor(1e6 + Math.random() * 9e6),
    email: null,
    source: 'leadsathi',
    stage: 'qualified',
    temperature: 'hot',
    budget: '₹95 L–1.05 Cr',
    config_pref: '3 BHK',
    purpose: 'Self use',
    timeline: 'Within 2 months',
    ai_summary:
      'Wants a 3 BHK at Saffron Residency on a middle floor, budget about ₹1 Cr, self use. Asked for a weekend site visit.',
    broker_id: null,
    assigned_to: null,
    unit_id: null,
    created_at: now(),
    updated_at: now(),
  };
  leads.unshift(l);
  log(l.id, null, 'created', 'From LeadSathi AI (WhatsApp ad)');
  log(l.id, null, 'ai', 'LeadSathi qualified: ' + l.ai_summary);
  const who = assign(l, null, null);
  return { lead: clone(l), assigned: who.name };
});

// bookings
const checklistFor = (booking) => {
  for (const [category, label] of [
    ['agreement', 'Sale agreement'],
    ['registry', 'Registered deed'],
    ['noc', 'No objection certificate'],
  ]) {
    if (
      !possessionRequirements.some(
        (row) => row.booking_id === booking.id && row.category === category,
      )
    )
      possessionRequirements.push({
        id: nid('preq'),
        booking_id: booking.id,
        category,
        label,
        waived_at: null,
        waiver_reason: null,
        created_at: now(),
      });
  }
  const documents = possessionRequirements
    .filter((row) => row.booking_id === booking.id)
    .map((row) => {
      const doc = bookingDocuments
        .filter((item) => item.booking_id === booking.id && item.category === row.category)
        .at(-1);
      return {
        ...row,
        document_id: doc?.id || null,
        document_title: doc?.title || null,
        state: row.waived_at ? 'waived' : doc ? 'received' : 'missing',
      };
    });
  const work = possessionWork.filter((row) => row.booking_id === booking.id);
  const missing = documents.filter((row) => row.state === 'missing').map((row) => row.label);
  const open = work.filter((row) => row.status === 'open').map((row) => row.title);
  return {
    documents,
    work,
    ready: !missing.length && !open.length,
    missing_documents: missing,
    open_work: open,
  };
};
const editableChecklist = (id) => {
  need('admin');
  const b = bookings.find((row) => row.id === id && row.status !== 'cancelled');
  if (!b) throw err(404, 'Booking not found');
  if (b.handover_status === 'completed') throw err(409, 'Handover is already complete');
  checklistFor(b);
  return b;
};
on('GET', '/api/bookings', () =>
  clone(
    bookings
      .filter(
        (b) =>
          me.role === 'admin' ||
          b.sold_by === me.id ||
          b.broker_id === me.id ||
          b.customer_id === me.id,
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(bookingRow),
  ),
);
on('GET', '/api/bookings/:id', (p) => {
  const b = bookings.find((x) => x.id === p.id);
  if (!b || (me.role === 'customer' && b.customer_id !== me.id))
    throw err(404, 'Booking not found');
  const u = UN(b.unit_id),
    t = T(u.unit_type_id);
  return clone({
    ...bookingRow(b),
    floor: u.floor,
    facing: u.facing,
    type_name: t.name,
    carpet_sqft: t.carpet_sqft,
    super_sqft: t.super_sqft,
    project_id: u.project_id,
    documents: bookingDocuments.filter((x) => x.booking_id === b.id),
    payments: payments.filter((x) => x.booking_id === b.id),
    possession_checklist: checklistFor(b),
    lead_history: ['customer', 'broker'].includes(me.role) ? undefined : historyFor(b.lead_id),
    timeline: timelineFor(b.lead_id, ['customer', 'broker'].includes(me.role)),
    commissions:
      me.role === 'customer'
        ? []
        : commissions
            .filter((c) => c.booking_id === b.id && (me.role === 'admin' || c.user_id === me.id))
            .map((c) => ({ ...c, name: U(c.user_id).name })),
  });
});
on('POST', '/api/bookings', (_, b) => {
  need('admin', 'sales');
  const u = UN(b.unit_id);
  if (!u) throw err(404, 'Unit not found');
  if (!['available', 'hold'].includes(u.status))
    throw err(409, `${u.unit_no} is already ${u.status}`);
  const activeHold = u.status === 'hold' && u.hold_until && Date.parse(u.hold_until) > Date.now();
  if (activeHold && u.hold_by !== me.id && me.role !== 'admin')
    throw err(409, `${u.unit_no} is on hold by someone else`);
  let lead = b.lead_id ? leads.find((l) => l.id === b.lead_id) : null;
  const name = b.customer_name || lead?.name,
    email = (b.customer_email || '').trim();
  if (!name || !email)
    throw err(400, 'Customer name and email are needed (the email becomes their portal login)');
  const listPrice = priceOf(u).total,
    discount = Number(b.discount || 0);
  let quote = null;
  if (discount > 0 || b.price_quote_id) {
    quote = priceQuotes.find((x) => x.id === b.price_quote_id && x.unit_id === u.id);
    if (!quote) throw err(409, 'An approved price offer is required for a discount');
    if (quote.status !== 'approved' || Date.parse(quote.expires_at) <= Date.now())
      throw err(409, 'This price offer is not approved or has expired');
    if (quote.lead_id && quote.lead_id !== (lead?.id || null))
      throw err(409, 'This offer was approved for a different lead');
    if (Number(quote.discount) !== discount || Number(quote.list_price) !== listPrice)
      throw err(409, 'The approved offer no longer matches this price');
  }
  const deal = listPrice - discount;
  let cust = users.find((x) => x.email.toLowerCase() === email.toLowerCase());
  const fresh = !cust;
  if (!cust) {
    cust = {
      id: nid('c'),
      role: 'customer',
      name,
      email,
      phone: norm(b.customer_phone || lead?.phone),
      profile: {},
      active: true,
      created_at: now(),
    };
    users.push(cust);
  }
  const soldBy = me.role === 'sales' ? me.id : b.sold_by || lead?.assigned_to || null,
    brokerId = b.broker_id || lead?.broker_id || null;
  if (!lead) {
    const matched = leads.find(
      (row) =>
        row.phone === norm(b.customer_phone) &&
        row.project_id === u.project_id &&
        row.stage !== 'lost',
    );
    if (matched) lead = matched;
    else {
      lead = {
        id: nid('l'),
        lead_number: nextLeadNumber(),
        org_id: 'org',
        project_id: u.project_id,
        unit_id: u.id,
        name,
        phone: norm(b.customer_phone) || null,
        email,
        source: 'walk_in',
        stage: 'booked',
        temperature: 'warm',
        assigned_to: soldBy,
        broker_id: brokerId,
        created_at: now(),
        updated_at: now(),
      };
      leads.push(lead);
      log(lead.id, me.id, 'created', 'Created during booking');
    }
  }
  const bk = {
    id: nid('bk'),
    org_id: 'org',
    unit_id: u.id,
    lead_id: lead?.id || null,
    customer_id: cust.id,
    sold_by: soldBy,
    broker_id: brokerId,
    deal_value: deal,
    discount,
    price_quote_id: quote?.id || null,
    booking_amount: Number(b.booking_amount || 0),
    booking_date: new Date().toISOString().slice(0, 10),
    status: 'booked',
    schedule: scheduleFor(P(u.project_id), deal),
    notes: b.notes || null,
    created_at: now(),
  };
  bookings.push(bk);
  Object.assign(u, { status: 'booked', hold_by: null, hold_until: null });
  if (quote) quote.status = 'converted';
  if (bk.booking_amount)
    payments.push({
      id: nid('pay'),
      booking_id: bk.id,
      amount: bk.booking_amount,
      paid_on: bk.booking_date,
      mode: b.payment_mode || 'NEFT',
      ref: b.payment_ref || '',
      milestone: 'Booking amount',
    });
  if (lead) {
    lead.stage = 'booked';
    lead.unit_id = u.id;
    log(lead.id, me.id, 'stage', `Booked ${u.unit_no} for ${inr(deal)}`);
  }
  for (const [who, kind] of [
    [soldBy, 'sales_incentive'],
    [brokerId, 'broker_commission'],
  ]) {
    if (!who) continue;
    const rule = kind === 'sales_incentive' ? U(who).profile.incentive : U(who).profile.commission;
    if (!rule?.value) continue;
    commissions.push({
      id: nid('cm'),
      org_id: 'org',
      booking_id: bk.id,
      user_id: who,
      kind,
      basis:
        rule.type === 'flat'
          ? `Flat ${inr(rule.value)} per unit`
          : `${rule.value}% of ${inr(deal)}`,
      amount: rule.type === 'flat' ? rule.value : Math.round((deal * rule.value) / 100),
      status: 'pending',
      paid_on: null,
      created_at: now(),
    });
  }
  notify(
    null,
    'booking',
    `${u.unit_no} (${P(u.project_id).name}) booked for ${inr(deal)} by ${me.name}`,
    `/bookings/${bk.id}`,
  );
  return {
    ...clone(bk),
    lead_number: lead.lead_number,
    customer_login: fresh
      ? { email, temp_password: 'home' + Math.floor(1000 + Math.random() * 9000) }
      : null,
  };
});
on('PATCH', '/api/bookings/:id', (p, b) => {
  need('admin', 'sales');
  const bk = bookings.find((x) => x.id === p.id);
  const oldStatus = bk.status,
    oldHandover = bk.handover_status || 'pending';
  if (b.status === 'possession' || b.handover_status === 'completed') {
    if (me.role !== 'admin') throw err(403, 'Only an admin can hand over a booking');
    if (
      b.handover_status === 'completed' &&
      b.status !== 'possession' &&
      bk.status !== 'possession'
    )
      throw err(409, 'Complete possession before marking handover complete');
    const checklist = checklistFor(bk);
    if (!checklist.ready)
      throw err(
        409,
        `Complete the possession checklist first: ${[...checklist.missing_documents, ...checklist.open_work].join(', ')}`,
      );
  }
  Object.assign(bk, {
    status: b.status ?? bk.status,
    notes: b.notes ?? bk.notes,
    handover_status:
      b.status === 'possession' ? 'completed' : (b.handover_status ?? bk.handover_status),
    handover_docs: b.handover_docs ?? bk.handover_docs,
    registry_checklist: b.registry_checklist ?? bk.registry_checklist,
  });
  if (b.status === 'possession') bk.possession_date ||= hrToday();
  bk.updated_at = now();
  if (b.status && b.status !== oldStatus)
    bookingEvents.push({
      id: nid('be'),
      booking_id: bk.id,
      actor_id: me.id,
      kind: 'status',
      detail: `Status changed from ${oldStatus} to ${b.status}`,
      created_at: now(),
    });
  if ((b.handover_status && b.handover_status !== oldHandover) || b.handover_docs !== undefined)
    bookingEvents.push({
      id: nid('be'),
      booking_id: bk.id,
      actor_id: me.id,
      kind: 'handover',
      detail: `Handover ${b.handover_status || oldHandover}${b.handover_docs !== undefined ? ' · documents updated' : ''}`,
      created_at: now(),
    });
  if (b.registry_checklist !== undefined)
    bookingEvents.push({
      id: nid('be'),
      booking_id: bk.id,
      actor_id: me.id,
      kind: 'registry',
      detail: 'Registry checklist updated',
      created_at: now(),
    });
  if (b.status === 'cancelled') {
    UN(bk.unit_id).status = 'available';
    commissions
      .filter((c) => c.booking_id === bk.id && c.status !== 'paid')
      .forEach((c) => (c.status = 'void'));
  } else if (['registered', 'possession'].includes(b.status)) UN(bk.unit_id).status = 'sold';
  return clone(bk);
});
on('POST', '/api/bookings/:id/payments', (p, b) => {
  need('admin');
  if (!(Number(b.amount) > 0)) throw err(400, 'Enter the amount received');
  const x = {
    id: nid('pay'),
    booking_id: p.id,
    amount: Number(b.amount),
    paid_on: b.paid_on || new Date().toISOString().slice(0, 10),
    mode: b.mode,
    ref: b.ref,
    milestone: b.milestone,
    created_at: now(),
  };
  payments.push(x);
  return x;
});
on('POST', '/api/bookings/:id/possession/requirements', (p, b) => {
  const booking = editableChecklist(p.id);
  if (
    !['allotment', 'agreement', 'payment', 'noc', 'identity', 'registry', 'other'].includes(
      b.category,
    ) ||
    !b.label?.trim()
  )
    throw err(400, 'Choose a document category and label');
  if (
    possessionRequirements.some(
      (row) => row.booking_id === booking.id && row.category === b.category,
    )
  )
    throw err(409, 'This document category is already required');
  const row = {
    id: nid('preq'),
    booking_id: booking.id,
    category: b.category,
    label: b.label.trim(),
    waived_at: null,
    waiver_reason: null,
    created_at: now(),
  };
  possessionRequirements.push(row);
  bookingEvents.push({
    id: nid('be'),
    booking_id: booking.id,
    actor_id: me.id,
    kind: 'handover',
    detail: `Required document added: ${row.label}`,
    created_at: now(),
  });
  return clone(row);
});
on('PATCH', '/api/bookings/:id/possession/requirements/:itemId', (p, b) => {
  editableChecklist(p.id);
  const row = possessionRequirements.find(
    (item) => item.id === p.itemId && item.booking_id === p.id,
  );
  if (!row) throw err(404, 'Document requirement not found');
  if (typeof b.waived !== 'boolean' || (b.waived && !b.reason?.trim()))
    throw err(400, 'Give a waiver reason');
  row.waived_at = b.waived ? now() : null;
  row.waiver_reason = b.waived ? b.reason.trim() : null;
  bookingEvents.push({
    id: nid('be'),
    booking_id: p.id,
    actor_id: me.id,
    kind: 'handover',
    detail: b.waived
      ? `Document waived: ${row.label} (${row.waiver_reason})`
      : `Document waiver removed: ${row.label}`,
    created_at: now(),
  });
  return clone(row);
});
on('POST', '/api/bookings/:id/possession/work', (p, b) => {
  editableChecklist(p.id);
  if (!b.title?.trim()) throw err(400, 'Work title is required');
  const row = {
    id: nid('pwork'),
    booking_id: p.id,
    title: b.title.trim(),
    detail: b.detail || null,
    status: 'open',
    created_at: now(),
  };
  possessionWork.push(row);
  bookingEvents.push({
    id: nid('be'),
    booking_id: p.id,
    actor_id: me.id,
    kind: 'handover',
    detail: `Outstanding work added: ${row.title}`,
    created_at: now(),
  });
  return clone(row);
});
on('PATCH', '/api/bookings/:id/possession/work/:itemId', (p, b) => {
  editableChecklist(p.id);
  const row = possessionWork.find((item) => item.id === p.itemId && item.booking_id === p.id);
  if (!row) throw err(404, 'Work item not found');
  if (
    !['open', 'resolved'].includes(b.status) ||
    (b.status === 'resolved' && !b.resolution_note?.trim())
  )
    throw err(400, 'Give a resolution note');
  Object.assign(row, {
    status: b.status,
    resolution_note: b.status === 'resolved' ? b.resolution_note.trim() : null,
    resolved_at: b.status === 'resolved' ? now() : null,
    resolved_by_name: b.status === 'resolved' ? me.name : null,
  });
  bookingEvents.push({
    id: nid('be'),
    booking_id: p.id,
    actor_id: me.id,
    kind: 'handover',
    detail:
      b.status === 'resolved'
        ? `Outstanding work resolved: ${row.title}`
        : `Outstanding work reopened: ${row.title}`,
    created_at: now(),
  });
  return clone(row);
});
on('GET', '/api/commissions', () =>
  clone(
    commissions
      .filter((c) => me.role === 'admin' || c.user_id === me.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((c) => {
        const b = bookings.find((x) => x.id === c.booking_id);
        const u = UN(b.unit_id);
        return {
          ...c,
          name: U(c.user_id).name,
          role: U(c.user_id).role,
          deal_value: b.deal_value,
          booking_date: b.booking_date,
          unit_no: u.unit_no,
          project_name: P(u.project_id).name,
        };
      }),
  ),
);
on('PATCH', '/api/commissions/:id', (p, b) => {
  need('admin');
  const c = commissions.find((x) => x.id === p.id);
  c.status = b.status;
  if (b.status === 'paid') c.paid_on = new Date().toISOString().slice(0, 10);
  return clone(c);
});
on('GET', '/api/payroll', (q) => {
  need('admin');
  if (q.month !== undefined && !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(q.month))
    throw err(400, 'Payroll month must be YYYY-MM with a valid month');
  const month = q.month || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
  return {
    month,
    rows: users
      .filter((u) => ['sales', 'broker'].includes(u.role) && u.active)
      .map((u) => {
        const bs = bookings.filter(
          (b) =>
            (b.sold_by === u.id || b.broker_id === u.id) &&
            b.status !== 'cancelled' &&
            b.booking_date.startsWith(month),
        );
        const cs = commissions.filter(
          (c) => c.user_id === u.id && c.status !== 'void' && c.created_at.startsWith(month),
        );
        const salary = u.role === 'sales' ? Number(u.profile.salary || 0) : 0;
        const variable = cs.reduce((s, c) => s + c.amount, 0);
        return {
          id: u.id,
          name: u.name,
          role: u.role,
          profile: u.profile,
          units: bs.length,
          sales_value: bs.reduce((s, b) => s + b.deal_value, 0),
          variable,
          variable_paid: cs.filter((c) => c.status === 'paid').reduce((s, c) => s + c.amount, 0),
          salary,
          target: u.profile.target_units || 0,
          total: salary + variable,
        };
      }),
  };
});

// after-sales & buyer handover
on('GET', '/api/portal', () => {
  const allowed =
    me.role === 'customer'
      ? bookings.filter((b) => b.customer_id === me.id && b.status !== 'cancelled')
      : bookings.filter(
          (b) =>
            b.status !== 'cancelled' &&
            (me.role === 'admin' || (me.role === 'sales' && b.sold_by === me.id)),
        );
  return clone({
    bookings: allowed.map((b) => {
      const u = UN(b.unit_id),
        t = T(u.unit_type_id),
        p = P(u.project_id);
      const visitRows = b.lead_id
        ? visits
            .filter((v) => v.lead_id === b.lead_id)
            .map((v) => ({
              ...v,
              project_name: P(v.project_id)?.name,
              agent_name: U(v.agent_id)?.name,
              agent_phone: U(v.agent_id)?.phone,
            }))
        : [];
      return {
        ...bookingRow(b),
        floor: u.floor,
        facing: u.facing,
        type_name: t.name,
        carpet_sqft: t.carpet_sqft,
        builtup_sqft: t.builtup_sqft,
        super_sqft: t.super_sqft,
        floorplan_url: t.floorplan_url,
        project_id: p.id,
        location: p.location,
        possession: p.possession,
        cover_url: p.cover_url,
        brochure_url: p.brochure_url,
        documents: bookingDocuments.filter((x) => x.booking_id === b.id),
        possession_checklist: checklistFor(b),
        lead_history: me.role === 'customer' ? undefined : historyFor(b.lead_id),
        timeline: timelineFor(b.lead_id, me.role === 'customer'),
        visits: visitRows,
        agent_name: U(b.sold_by)?.name,
        agent_phone: U(b.sold_by)?.phone,
        payments: payments.filter((x) => x.booking_id === b.id),
        updates: updates
          .filter((x) => x.project_id === p.id)
          .sort((a, c) => c.created_at.localeCompare(a.created_at)),
      };
    }),
  });
});
on('PATCH', '/api/portal/visits/:id', (p, b) => {
  need('customer');
  const visit = visits.find((x) => x.id === p.id);
  const owned =
    visit &&
    bookings.some(
      (x) => x.customer_id === me.id && x.lead_id === visit.lead_id && x.status !== 'cancelled',
    );
  if (
    !owned ||
    !['scheduled', 'confirmed'].includes(visit.status) ||
    Date.parse(visit.scheduled_at) <= Date.now()
  )
    throw err(404, 'Upcoming visit not found');
  if (b.action === 'confirm') visit.status = 'confirmed';
  else if (b.action === 'reschedule') {
    const timestamp = Date.parse(b.scheduled_at);
    if (!Number.isFinite(timestamp) || timestamp <= Date.now())
      throw err(400, 'New visit date and time must be in the future');
    if (typeof b.reason !== 'string' || b.reason.length > 500)
      throw err(400, 'Reschedule reason must be at most 500 characters');
    visit.scheduled_at = new Date(timestamp).toISOString();
    visit.status = 'scheduled';
    visit.feedback = b.reason
      ? 'Buyer requested reschedule: ' + b.reason
      : 'Buyer requested reschedule';
  } else throw err(400, 'Visit action must be confirm or reschedule');
  log(
    visit.lead_id,
    me.id,
    'visit',
    b.action === 'confirm' ? 'Buyer confirmed the site visit' : 'Buyer rescheduled the site visit',
  );
  return clone(visit);
});
on('POST', '/api/bookings/:id/documents', (p, form) => {
  need('admin');
  const booking = bookings.find((x) => x.id === p.id && x.status !== 'cancelled');
  if (!booking) throw err(404, 'Booking not found');
  const files = form.getAll('files');
  if (!files.length) throw err(400, 'Choose at least one document');
  const category = form.get('category') || 'other';
  const docs = files.map((file, index) => {
    if (!file.type.startsWith('image/') && file.type !== 'application/pdf')
      throw err(400, 'Buyer documents must be PDFs or images');
    const document = {
      id: nid('doc'),
      booking_id: booking.id,
      category,
      file_name: file.name,
      title: files.length === 1 ? file.name : file.name + ' (' + (index + 1) + ')',
      mime_type: file.type,
      size_bytes: file.size,
      created_at: now(),
      url: URL.createObjectURL(file),
    };
    bookingDocuments.unshift(document);
    return document;
  });
  return clone(docs);
});
const ticketVisible = (t) =>
  me.role === 'admin' ||
  me.role === 'maintenance' ||
  (me.role === 'customer' && t.customer_id === me.id) ||
  (me.role === 'sales' && bookings.find((b) => b.id === t.booking_id)?.sold_by === me.id);
on('GET', '/api/tickets', (q) =>
  clone(
    tickets
      .filter((t) => ticketVisible(t) && (!q.status || t.status === q.status))
      .sort(
        (a, b) =>
          ['resolved', 'closed'].includes(a.status) - ['resolved', 'closed'].includes(b.status) ||
          a.sla_due_at.localeCompare(b.sla_due_at),
      )
      .map(ticketRow),
  ),
);
on('GET', '/api/tickets/:id', (p) => {
  const t = tickets.find((x) => x.id === p.id);
  if (!t || !ticketVisible(t)) throw err(404, 'Ticket not found');
  return clone({
    ...ticketRow(t),
    files: ticketFiles.filter((f) => f.ticket_id === t.id),
    comments: ticketComments
      .filter((c) => c.ticket_id === t.id && (me.role !== 'customer' || !c.internal))
      .map((c) => ({
        ...c,
        name: U(c.author_id)?.name || null,
        role: U(c.author_id)?.role || null,
      })),
  });
});
on('POST', '/api/tickets', (_, f) => {
  const bk = bookings.find((b) => b.id === f.get('booking_id'));
  if (!bk) throw err(404, 'Booking not found');
  if (me.role === 'customer' && bk.customer_id !== me.id) throw err(404, 'Booking not found');
  if (!f.get('title')) throw err(400, 'Tell us in a few words what the problem is');
  const pri = f.get('priority') || 'normal',
    hrs = pri === 'urgent' ? org.settings.tickets.urgent_sla_hours : org.settings.tickets.sla_hours;
  const techs = users.filter((u) => u.role === 'maintenance');
  const tech = techs.sort(
    (a, b) =>
      tickets.filter((t) => t.assigned_to === a.id && ['open', 'in_progress'].includes(t.status))
        .length -
      tickets.filter((t) => t.assigned_to === b.id && ['open', 'in_progress'].includes(t.status))
        .length,
  )[0];
  const t = {
    id: nid('tk'),
    number: ticketNo++,
    org_id: 'org',
    booking_id: bk.id,
    unit_id: bk.unit_id,
    customer_id: bk.customer_id,
    category: f.get('category'),
    title: f.get('title'),
    description: f.get('description'),
    priority: pri,
    status: 'open',
    assigned_to: tech?.id || null,
    sla_due_at: new Date(Date.now() + hrs * 3600e3).toISOString(),
    resolved_at: null,
    rating: null,
    created_at: now(),
  };
  tickets.unshift(t);
  for (const file of f.getAll('photos'))
    ticketFiles.push({ id: nid('tf'), ticket_id: t.id, url: URL.createObjectURL(file) });
  ticketComments.push({
    id: nid('tc'),
    ticket_id: t.id,
    author_id: null,
    body: `Ticket received. ${tech ? tech.name + ' from our maintenance team will' : 'Our team will'} contact you within ${hrs} hours.`,
    internal: false,
    created_at: now(),
  });
  const msg = `Ticket #${t.number} Â· ${UN(bk.unit_id).unit_no}: ${t.title}`;
  if (tech) notify(tech.id, 'ticket', `New complaint assigned to you. ${msg}`, `/tickets/${t.id}`);
  if (bk.sold_by)
    notify(bk.sold_by, 'ticket', `Your customer raised a complaint. ${msg}`, `/tickets/${t.id}`);
  notify(null, 'ticket', `New complaint. ${msg}`, `/tickets/${t.id}`);
  return clone(t);
});
on('PATCH', '/api/tickets/:id', (p, b) => {
  const t = tickets.find((x) => x.id === p.id);
  if (me.role === 'customer') {
    if (b.rating) {
      t.rating = Number(b.rating);
      t.status = 'closed';
    } else if (b.status === 'open') {
      t.status = 'open';
      t.resolved_at = null;
      t.sla_due_at = new Date(Date.now() + 24 * 3600e3).toISOString();
    }
    return null;
  }
  const old = t.status;
  Object.assign(t, {
    status: b.status ?? t.status,
    assigned_to: b.assigned_to ?? t.assigned_to,
    priority: b.priority ?? t.priority,
  });
  if (['resolved', 'closed'].includes(t.status)) t.resolved_at ||= now();
  const label = {
    in_progress: 'Our team is working on it',
    resolved: 'Marked resolved. Please confirm and rate us',
    closed: 'Closed',
  }[b.status];
  if (b.status && b.status !== old && label) {
    ticketComments.push({
      id: nid('tc'),
      ticket_id: t.id,
      author_id: me.id,
      body: label,
      internal: false,
      created_at: now(),
    });
    notify(t.customer_id, 'ticket', `Ticket #${t.number}: ${label}`, `/tickets/${t.id}`);
  }
  return clone(t);
});
on('POST', '/api/tickets/:id/comments', (p, f) => {
  const t = tickets.find((x) => x.id === p.id);
  const body = (f.get('body') || '').trim();
  const files = f.getAll('photos');
  if (!body && !files.length) throw err(400, 'Write a message or add a photo');
  const c = {
    id: nid('tc'),
    ticket_id: t.id,
    author_id: me.id,
    body: body || '(photo)',
    internal: me.role !== 'customer' && f.get('internal') === 'true',
    created_at: now(),
  };
  ticketComments.push(c);
  for (const file of files)
    ticketFiles.push({ id: nid('tf'), ticket_id: t.id, url: URL.createObjectURL(file) });
  if (me.role !== 'customer' && t.status === 'open') t.status = 'in_progress';
  if (me.role === 'customer' && t.assigned_to)
    notify(t.assigned_to, 'ticket', `Customer replied on #${t.number}`, `/tickets/${t.id}`);
  else if (!c.internal)
    notify(t.customer_id, 'ticket', `Reply on your ticket #${t.number}`, `/tickets/${t.id}`);
  return clone(c);
});

on('POST', '/auth/password', (_, b) => {
  if ((b.next || '').length < 8) throw err(400, 'New password must be 8+ characters');
  return null;
});

// public page
on('GET', '/p/:token', (p) => {
  const s = shares.find(
    (x) =>
      x.token === p.token &&
      !x.disabled_at &&
      (!x.expires_at || new Date(x.expires_at) > new Date()),
  );
  if (!s) throw err(404, 'This link has expired or is not valid');
  if (p.preview !== '1') {
    s.views++;
    s.last_viewed = now();
    shareOpens.push({ share_link_id: s.id, opened_at: s.last_viewed });
  }
  const pr = P(s.project_id),
    ts = types.filter((t) => t.project_id === pr.id),
    sender = U(s.created_by);
  if (p.preview !== '1' && s.lead_id)
    log(s.lead_id, null, 'share_view', `Client viewed ${UN(s.unit_id)?.unit_no || pr.name} link`);
  if (p.preview !== '1' && s.views === 1)
    notify(
      s.created_by,
      'share_view',
      `${leads.find((l) => l.id === s.lead_id)?.name || 'Someone'} opened your ${UN(s.unit_id)?.unit_no || pr.name} link`,
      s.lead_id ? `/leads/${s.lead_id}` : '/share',
    );
  return clone({
    org: {
      name: org.name,
      phone: org.phone,
      address: org.address,
      rera_promoter: org.rera_promoter,
    },
    project: pr,
    unit_types: ts,
    media: mediaRows.filter((m) => m.project_id === pr.id).sort((a, b) => a.sort - b.sort),
    units: units
      .filter((u) => u.project_id === pr.id)
      .map((u) => ({
        id: u.id,
        unit_no: u.unit_no,
        floor: u.floor,
        facing: u.facing,
        status: u.status === 'available' ? 'available' : 'unavailable',
        unit_type_id: u.unit_type_id,
        tower: towers.find((t) => t.id === u.tower_id)?.name,
        plc_pct: u.plc_pct,
        cost: priceOf(u),
      })),
    unit_id: s.unit_id,
    agent: {
      name: sender.name,
      role: sender.role,
      firm: sender.profile.firm || null,
      phone: waNumbers.find((w) => w.user_id === sender.id)?.display || sender.phone,
    },
    emi: org.settings.emi,
  });
});
on('POST', '/p/:token/enquire', (p, b) => {
  const s = shares.find(
    (x) =>
      x.token === p.token &&
      !x.disabled_at &&
      (!x.expires_at || new Date(x.expires_at) > new Date()),
  );
  if (!s) throw err(404, 'This link has expired');
  const phone = norm(b.phone);
  if (!b.name || phone.length < 10)
    throw err(400, 'Please enter your name and a valid mobile number');
  const sender = U(s.created_by);
  const unit = units.find((u) => u.project_id === s.project_id && u.unit_no === b.unit_no);
  let l = leads.find((x) => x.phone === phone && x.stage !== 'lost');
  if (!l) {
    l = {
      id: nid('l'),
      lead_number: nextLeadNumber(),
      org_id: 'org',
      project_id: s.project_id,
      name: b.name,
      phone,
      source: 'share_link',
      stage: 'qualified',
      temperature: 'hot',
      assigned_to: sender.role === 'admin' ? null : sender.id,
      assigned_at: now(),
      broker_id: sender.role === 'broker' ? sender.id : null,
      unit_id: unit?.id || null,
      notes: b.message || null,
      created_at: now(),
      updated_at: now(),
    };
    leads.unshift(l);
    log(
      l.id,
      null,
      'created',
      `Enquired from a shared link${b.unit_no ? ' for ' + b.unit_no : ''}`,
    );
  }
  if (b.visit) log(l.id, null, 'note', `Wants a site visit: ${b.visit}`);
  notify(
    l.assigned_to || sender.id,
    'lead',
    `${b.name} enquired${b.unit_no ? ' about ' + b.unit_no : ''} from your link. Call ${phone}`,
    `/leads/${l.id}`,
  );
  return { ok: true };
});

async function req(method, url, body) {
  const [path, qs] = url.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = path.match(r.re);
    if (!m) continue;
    if (!me && !path.startsWith('/p/')) throw err(401, 'Please log in');
    // Dispatch with the current actor before simulating response latency. Otherwise
    // switching demo roles during that latency can attribute a mutation to the next user.
    const result = await r.fn(
      method === 'GET' ? { ...m.groups, ...query } : m.groups || {},
      method === 'GET' ? query : (body ?? {}),
      query,
    );
    await new Promise((resolve) => setTimeout(resolve, 90));
    return result;
  }
  throw err(404, `Demo has no route for ${method} ${path}`);
}

export const demoApi = {
  mode: 'demo',
  isLoggedIn: () => !!me,
  async login(email) {
    const u = users.find((x) => x.email.toLowerCase() === (email || '').toLowerCase());
    if (!u) throw err(401, 'In the demo, pick a role below');
    me = u;
    return u;
  },
  loginAs(role) {
    me = U(DEMO_LOGINS[role]);
    return me;
  },
  logout() {
    me = null;
  },
  current: () => me,
  get: (p) => req('GET', p),
  post: (p, b) => req('POST', p, b),
  put: (p, b) => req('PUT', p, b),
  patch: (p, b) => req('PATCH', p, b),
  del: (p) => req('DELETE', p),
  media: (url) => (url?.startsWith('/uploads/sample/') ? SAMPLE[url.split('/').pop()] || url : url),
  shareUrl: (token) => `${location.origin}${location.pathname}#/s/${token}`,
};

export default demoApi;
