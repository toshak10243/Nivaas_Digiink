import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import fs from 'node:fs/promises';
import { one, many, tx } from '../db.js';
import { allow, allowModule, fail, h } from '../lib/auth.js';
import {
  date,
  email as validEmail,
  number,
  phone as validPhone,
  text,
  uuid,
} from '../lib/validate.js';
import { config } from '../config.js';
import { normPhone } from '../services/meta.js';
import { notify } from '../services/notify.js';
import { privateUpload, privateFileKey, verifyUploadedFiles } from './projects.js';
import { signPrivateUrl } from './private-files.js';
import {
  buildFlatInterestSchedule,
  encryptFinanceData,
  decryptFinanceData,
} from '../services/finance.js';
import {
  allocatePayment,
  fromCents,
  installmentBalances,
  moneyCents,
  settlementTotals,
} from '../services/finance-ledger.js';

const r = Router();
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const signedDocument = (row, org) => ({
  ...row,
  url: signPrivateUrl('finance-documents', row.id, org, 3600),
});
const inputCents = (value, label) => {
  try {
    return moneyCents(value);
  } catch {
    throw fail(400, `${label} must have at most two decimal places`);
  }
};

async function loadBalances(db, loanId) {
  return db.many(
    `SELECT fi.id,fi.installment_no,fi.due_date::text AS due_date,fi.principal_due,fi.interest_due,fi.amount_due,
      COALESCE(p.principal_paid,0) AS principal_paid,COALESCE(p.interest_paid,0) AS interest_paid,
      COALESCE(w.interest_waived,0) AS interest_waived
    FROM finance_installments fi
    LEFT JOIN LATERAL (SELECT sum(a.principal_amount) AS principal_paid,sum(a.interest_amount) AS interest_paid
      FROM finance_allocations a WHERE a.installment_id=fi.id
        AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.receipt_id=a.receipt_id)) p ON true
    LEFT JOIN LATERAL (SELECT sum(w.interest_amount) AS interest_waived
      FROM finance_waiver_allocations w WHERE w.installment_id=fi.id
        AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.closure_id=w.closure_id)) w ON true
    WHERE fi.loan_id=$1 ORDER BY fi.due_date,fi.installment_no`,
    [loanId],
  );
}

const paymentInput = (body) => {
  if (
    Object.keys(body).some(
      (key) =>
        !['request_id', 'amount', 'paid_on', 'mode', 'reference', 'note', 'late_fee'].includes(key),
    )
  )
    throw fail(400, 'Unsupported payment field');
  if (body.request_id) uuid(body.request_id, 'Payment request ID');
  const amount = inputCents(body.amount, 'Payment amount');
  if (amount <= 0) throw fail(400, 'Payment amount must be positive');
  const lateFee = inputCents(body.late_fee ?? 0, 'Late fee');
  if (lateFee < 0 || lateFee > amount) throw fail(400, 'Late fee cannot exceed the payment');
  const paidOn = date(body.paid_on || today(), 'Payment date', { optional: false }).slice(0, 10);
  if (paidOn > today()) throw fail(400, 'Payment date cannot be in the future');
  const mode = text(body.mode, 'Payment mode', { optional: false, max: 40 });
  if (!['UPI', 'NEFT', 'RTGS', 'Cheque', 'Cash', 'Other'].includes(mode))
    throw fail(400, 'Choose a payment mode');
  return {
    requestId: body.request_id || null,
    amount,
    lateFee,
    paidOn,
    mode,
    reference:
      body.reference === undefined ? null : text(body.reference, 'Payment reference', { max: 120 }),
    note: body.note === undefined ? null : text(body.note, 'Payment note', { max: 500 }),
  };
};

async function recordReceipt(t, loan, input, targetInstallmentId = null, kind = 'payment') {
  if (input.requestId) {
    const existing = await t.one(
      `SELECT r.id,r.loan_id,r.amount,r.late_fee_amount,r.paid_on::text AS paid_on,r.mode,r.reference,r.note,
      rv.id AS reversal_id FROM finance_receipts r LEFT JOIN finance_receipt_reversals rv ON rv.receipt_id=r.id
      WHERE r.org_id=$1 AND r.request_id=$2`,
      [loan.org_id, input.requestId],
    );
    if (existing) {
      if (existing.reversal_id)
        throw fail(409, 'This payment was reversed; use a new request ID for the correction');
      if (
        existing.loan_id !== loan.id ||
        moneyCents(existing.amount) !== input.amount ||
        moneyCents(existing.late_fee_amount) !== input.lateFee
      )
        throw fail(409, 'Payment request ID was already used for different details');
      return { ...existing, replayed: true };
    }
  }
  const rows = await loadBalances(t, loan.id);
  const selected = targetInstallmentId
    ? rows.filter((row) => row.id === targetInstallmentId)
    : rows;
  if (targetInstallmentId && !selected.length) throw fail(404, 'Installment not found');
  const baseAmount = input.amount - input.lateFee;
  if (baseAmount <= 0) throw fail(400, 'Payment must include an EMI amount');
  const allocation = allocatePayment(selected, baseAmount);
  if (allocation.unapplied_cents) throw fail(409, 'Payment exceeds the remaining EMI balance');
  const receipt = await t.one(
    `INSERT INTO finance_receipts
    (org_id,loan_id,request_id,kind,amount,late_fee_amount,paid_on,mode,reference,note,recorded_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    RETURNING id,loan_id,amount,late_fee_amount,paid_on::text AS paid_on,mode,reference,note,created_at`,
    [
      loan.org_id,
      loan.id,
      input.requestId,
      kind,
      fromCents(input.amount),
      fromCents(input.lateFee),
      input.paidOn,
      input.mode,
      input.reference,
      input.note,
      loan.recorded_by,
    ],
  );
  for (const part of allocation.allocations)
    await t.q(
      `INSERT INTO finance_allocations
    (receipt_id,installment_id,principal_amount,interest_amount) VALUES ($1,$2,$3,$4)`,
      [receipt.id, part.installment_id, part.principal_amount, part.interest_amount],
    );
  const totalOutstanding = installmentBalances(rows).reduce(
    (sum, row) => sum + row.principal_left + row.interest_left,
    0,
  );
  if (baseAmount === totalOutstanding && kind === 'payment') {
    await t.q(
      `INSERT INTO finance_loan_closures (loan_id,org_id,final_receipt_id,reason,closed_on,closed_by)
      VALUES ($1,$2,$3,'All scheduled EMIs paid',$4,$5)`,
      [loan.id, loan.org_id, receipt.id, input.paidOn, loan.recorded_by],
    );
    await t.q(`UPDATE finance_loans SET status='closed' WHERE id=$1`, [loan.id]);
  }
  return { ...receipt, allocations: allocation.allocations, replayed: false };
}

r.get(
  '/finance/reminders',
  allow('admin'),
  h(async (req, res) => {
    res.json(
      await many(
        `SELECT d.id,d.channel,d.status,d.error,d.updated_at,d.review_note,
    f.applicant_name,f.id AS loan_id,u.unit_no,fi.due_date::text AS due_date
    FROM finance_reminder_deliveries d JOIN finance_installments fi ON fi.id=d.installment_id
    JOIN finance_loans f ON f.id=fi.loan_id JOIN bookings b ON b.id=f.booking_id
    JOIN units u ON u.id=b.unit_id WHERE d.org_id=$1 AND d.status IN ('failed','uncertain')
    ORDER BY (d.status='uncertain') DESC,d.updated_at DESC LIMIT 100`,
        [req.user.org],
      ),
    );
  }),
);

r.post(
  '/finance/reminders/:id/review',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Reminder ID');
    const note = text(req.body?.note, 'Review note', { optional: false, max: 1000 });
    const action = req.body?.action;
    if (!['retry', 'confirmed_sent'].includes(action))
      throw fail(400, 'Choose retry or confirmed_sent');
    const result = await tx(async (t) => {
      const row = await t.one(
        `SELECT * FROM finance_reminder_deliveries WHERE id=$1 AND org_id=$2 FOR UPDATE`,
        [req.params.id, req.user.org],
      );
      if (!row) throw fail(404, 'Reminder not found');
      if (!['failed', 'uncertain'].includes(row.status))
        throw fail(409, 'This reminder has already changed. Refresh and review again.');
      if (row.status === 'uncertain' && req.body?.provider_checked !== true)
        throw fail(400, 'Check provider delivery history before resolving an uncertain reminder');
      return t.one(
        `UPDATE finance_reminder_deliveries SET status=$3,review_note=$4,reviewed_by=$5,
      reviewed_at=now(),updated_at=CASE WHEN $3='failed' THEN now()-interval '2 hours' ELSE now() END,
      error=NULL,attempt_id=NULL WHERE id=$1 AND org_id=$2 RETURNING id,status`,
        [row.id, req.user.org, action === 'retry' ? 'failed' : 'sent', note, req.user.id],
      );
    });
    res.json(result);
  }),
);

r.get(
  '/finance/plans',
  allowModule('finance'),
  h(async (req, res) => {
    res.json(
      await many(
        `SELECT id,name,months,annual_rate,down_payment_pct,late_fee_flat,active,created_at
    FROM finance_plans WHERE org_id=$1 ORDER BY active DESC,months,name`,
        [req.user.org],
      ),
    );
  }),
);

r.post(
  '/finance/plans',
  allow('admin'),
  h(async (req, res) => {
    const body = req.body || {};
    if (
      Object.keys(body).some(
        (key) =>
          !['name', 'months', 'annual_rate', 'down_payment_pct', 'late_fee_flat'].includes(key),
      )
    )
      throw fail(400, 'Unsupported plan field');
    const name = text(body.name, 'Plan name', { optional: false, max: 120 });
    const months = number(body.months, 'Months', {
      min: 1,
      max: 360,
      integer: true,
      optional: false,
    });
    const rate = number(body.annual_rate, 'Annual interest rate', {
      min: 0,
      max: 100,
      optional: false,
    });
    const down = number(body.down_payment_pct, 'Down payment percent', {
      min: 0,
      max: 99.999,
      optional: false,
    });
    const fee = number(body.late_fee_flat ?? 0, 'Late fee', {
      min: 0,
      max: 1_000_000,
      optional: false,
    });
    const plan = await one(
      `INSERT INTO finance_plans (org_id,name,months,annual_rate,down_payment_pct,late_fee_flat)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,name,months,annual_rate,down_payment_pct,late_fee_flat,active,created_at`,
      [req.user.org, name, months, rate, down, fee],
    );
    res.status(201).json(plan);
  }),
);

r.patch(
  '/finance/plans/:id',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Plan ID');
    if (
      Object.keys(req.body || {}).some((key) => key !== 'active') ||
      typeof req.body?.active !== 'boolean'
    )
      throw fail(400, 'Set plan active to true or false');
    const plan = await one(
      `UPDATE finance_plans SET active=$3 WHERE id=$1 AND org_id=$2
    RETURNING id,name,months,annual_rate,down_payment_pct,late_fee_flat,active`,
      [req.params.id, req.user.org, req.body.active],
    );
    if (!plan) throw fail(404, 'Plan not found');
    res.json(plan);
  }),
);

r.get(
  '/finance/bookings',
  allowModule('finance'),
  h(async (req, res) => {
    res.json(
      await many(
        `SELECT b.id,b.deal_value,b.booking_date::text AS booking_date,b.customer_id,
    u.unit_no,p.name AS project_name,l.lead_number,c.name AS customer_name,c.email AS customer_email
    FROM bookings b JOIN units u ON u.id=b.unit_id JOIN projects p ON p.id=u.project_id
    JOIN leads l ON l.id=b.lead_id LEFT JOIN users c ON c.id=b.customer_id
    WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin='sale' AND b.deal_value>0
      AND NOT EXISTS (SELECT 1 FROM finance_loans f WHERE f.booking_id=b.id)
    ORDER BY b.created_at DESC`,
        [req.user.org],
      ),
    );
  }),
);

r.get(
  '/finance',
  allowModule('finance'),
  h(async (req, res) => {
    const loans = await many(
      `SELECT f.id,f.booking_id,f.customer_id,f.applicant_name,f.applicant_phone,
      f.sale_value,f.down_payment,f.principal,f.total_interest,f.total_due,f.months,f.annual_rate,
      f.first_due_date::text AS first_due_date,f.status,f.created_at,
      u.unit_no,p.name AS project_name,l.lead_number,
      COALESCE(c.collected,0) AS collected,COALESCE(bal.pending,0) AS pending,
      COALESCE(bal.overdue_count,0) AS overdue_count
    FROM finance_loans f JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
    JOIN projects p ON p.id=u.project_id JOIN leads l ON l.id=b.lead_id
    LEFT JOIN LATERAL (SELECT sum(r.amount) AS collected FROM finance_receipts r
      WHERE r.loan_id=f.id AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.receipt_id=r.id)) c ON true
    LEFT JOIN LATERAL (SELECT sum(GREATEST(0,fi.amount_due-COALESCE(a.paid,0)-COALESCE(w.waived,0))) AS pending,
      count(*) FILTER (WHERE fi.due_date < $2::date AND fi.amount_due-COALESCE(a.paid,0)-COALESCE(w.waived,0)>0)::int AS overdue_count
      FROM finance_installments fi
      LEFT JOIN LATERAL (SELECT sum(a.principal_amount+a.interest_amount) AS paid FROM finance_allocations a
        WHERE a.installment_id=fi.id AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.receipt_id=a.receipt_id)) a ON true
      LEFT JOIN LATERAL (SELECT sum(w.interest_amount) AS waived FROM finance_waiver_allocations w
        WHERE w.installment_id=fi.id AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.closure_id=w.closure_id)) w ON true
      WHERE fi.loan_id=f.id) bal ON true
    WHERE f.org_id=$1 ORDER BY f.created_at DESC`,
      [req.user.org, today()],
    );
    res.json({
      loans,
      summary: {
        total_given: loans.reduce((sum, loan) => sum + Number(loan.principal), 0),
        total_collected: loans.reduce((sum, loan) => sum + Number(loan.collected), 0),
        total_pending: loans.reduce((sum, loan) => sum + Number(loan.pending), 0),
        overdue_customers: loans.filter((loan) => loan.overdue_count > 0),
      },
    });
  }),
);

async function detail(id, viewer) {
  const loan = await one(
    `SELECT f.*,f.first_due_date::text AS first_due_date,b.lead_id,
      b.deal_value,u.unit_no,p.name AS project_name,l.lead_number,pl.name AS plan_name
    FROM finance_loans f JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
    JOIN projects p ON p.id=u.project_id JOIN leads l ON l.id=b.lead_id JOIN finance_plans pl ON pl.id=f.plan_id
    WHERE f.id=$1 AND f.org_id=$2`,
    [id, viewer.org],
  );
  if (!loan) throw fail(404, 'Finance record not found');
  const canViewAll =
    viewer.role === 'admin' ||
    (viewer.role !== 'customer' && viewer.moduleAccess?.finance === true);
  if (!canViewAll && !(viewer.role === 'customer' && loan.customer_id === viewer.id))
    throw fail(403, 'No access to this loan');
  const { sensitive_data, ...publicLoan } = loan;
  if (canViewAll) publicLoan.applicant = decryptFinanceData(sensitive_data);
  const rows = await loadBalances({ many }, id);
  const ledger = await many(
    `SELECT r.id,r.kind,r.amount,r.late_fee_amount,r.paid_on::text AS paid_on,r.mode,
    r.reference,r.note,r.created_at,r.recorded_by,u.name AS recorded_by_name,
    rv.id AS reversal_id,rv.reason AS reversal_reason,rv.reversed_at,rv.reversed_by,
    ru.name AS reversed_by_name,rv.closure_id AS reversed_closure_id
    FROM finance_receipts r LEFT JOIN users u ON u.id=r.recorded_by
    LEFT JOIN finance_receipt_reversals rv ON rv.receipt_id=r.id
    LEFT JOIN users ru ON ru.id=rv.reversed_by
    WHERE r.loan_id=$1 ORDER BY r.paid_on DESC,r.created_at DESC,r.id DESC`,
    [id],
  );
  const allocations = await many(
    `SELECT a.receipt_id,a.installment_id,a.principal_amount,a.interest_amount,fi.installment_no
    FROM finance_allocations a JOIN finance_receipts r ON r.id=a.receipt_id
    JOIN finance_installments fi ON fi.id=a.installment_id WHERE r.loan_id=$1
    ORDER BY r.paid_on DESC,r.created_at DESC,r.id DESC`,
    [id],
  );
  const receiptsById = new Map(ledger.map((receipt) => [receipt.id, receipt]));
  const lastByInstallment = new Map();
  for (const allocation of allocations) {
    receiptsById.get(allocation.receipt_id).allocations ??= [];
    receiptsById.get(allocation.receipt_id).allocations.push(allocation);
    if (
      !receiptsById.get(allocation.receipt_id).reversal_id &&
      !lastByInstallment.has(allocation.installment_id)
    )
      lastByInstallment.set(allocation.installment_id, receiptsById.get(allocation.receipt_id));
  }
  const installments = installmentBalances(rows).map((row) => {
    const remaining = row.principal_left + row.interest_left;
    const paid = moneyCents(row.principal_paid) + moneyCents(row.interest_paid);
    const latest = lastByInstallment.get(row.id);
    const status =
      remaining === 0
        ? moneyCents(row.interest_waived)
          ? 'settled'
          : 'paid'
        : row.due_date < today()
          ? 'overdue'
          : paid
            ? 'partial'
            : 'pending';
    return {
      ...row,
      principal_left: fromCents(row.principal_left),
      interest_left: fromCents(row.interest_left),
      remaining_amount: fromCents(remaining),
      amount_paid: fromCents(paid),
      is_partial: paid > 0 && remaining > 0,
      payment_id: latest?.id || null,
      late_fee: latest?.late_fee_amount || 0,
      paid_on: latest?.paid_on || null,
      mode: latest?.mode || null,
      reference: latest?.reference || null,
      status,
    };
  });
  const closureHistory = await many(
    `SELECT c.*,c.closed_on::text AS closed_on,u.name AS closed_by_name,
    rv.id AS reversal_id,rv.reason AS reversal_reason,rv.reversed_at,ru.name AS reversed_by_name
    FROM finance_loan_closures c LEFT JOIN users u ON u.id=c.closed_by
    LEFT JOIN finance_receipt_reversals rv ON rv.closure_id=c.id
    LEFT JOIN users ru ON ru.id=rv.reversed_by
    WHERE c.loan_id=$1 ORDER BY c.created_at DESC,c.id DESC`,
    [id],
  );
  const closure = closureHistory.find((row) => !row.reversal_id) || null;
  const documents = (
    await many(
      `SELECT id,payment_id,receipt_id,category,title,file_name,mime_type,size_bytes,created_at
    FROM finance_documents WHERE org_id=$1 AND loan_id=$2 ORDER BY created_at DESC`,
      [viewer.org, id],
    )
  ).map((row) => signedDocument(row, viewer.org));
  return {
    ...publicLoan,
    installments,
    ledger,
    closure,
    closure_history: closureHistory,
    documents,
    outstanding: installments.reduce((sum, row) => sum + row.remaining_amount, 0),
  };
}

r.get(
  '/finance/mine',
  allow('customer'),
  h(async (req, res) => {
    const ids = await many(
      `SELECT id FROM finance_loans WHERE org_id=$1 AND customer_id=$2 ORDER BY created_at DESC`,
      [req.user.org, req.user.id],
    );
    res.json(await Promise.all(ids.map((row) => detail(row.id, req.user))));
  }),
);
r.get(
  '/finance/loans/:id',
  h(async (req, res) => {
    uuid(req.params.id, 'Loan ID');
    res.json(await detail(req.params.id, req.user));
  }),
);

r.post(
  '/finance/loans',
  allow('admin'),
  h(async (req, res) => {
    const b = req.body || {};
    const allowed = [
      'booking_id',
      'plan_id',
      'first_due_date',
      'name',
      'phone',
      'email',
      'pan',
      'aadhaar',
      'address',
      'monthly_income',
      'bank_name',
      'bank_account',
      'bank_ifsc',
      'whatsapp_consent',
    ];
    if (Object.keys(b).some((key) => !allowed.includes(key)))
      throw fail(400, 'Unsupported finance registration field');
    uuid(b.booking_id, 'Booking ID');
    uuid(b.plan_id, 'Plan ID');
    const firstDue = date(b.first_due_date, 'First EMI date', { optional: false }).slice(0, 10);
    const name = text(b.name, 'Customer name', { optional: false, max: 160 });
    const email = validEmail(b.email, 'Email', { optional: false });
    const phone = normPhone(validPhone(b.phone, 'Phone', { optional: false }));
    if (phone.length < 10 || phone.length > 15) throw fail(400, 'Enter a valid phone number');
    const pan = text(b.pan, 'PAN', { optional: false, max: 10 }).toUpperCase();
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) throw fail(400, 'Enter a valid PAN');
    const aadhaar = String(b.aadhaar || '').replace(/\s/g, '');
    if (!/^\d{12}$/.test(aadhaar)) throw fail(400, 'Enter a 12-digit Aadhaar number');
    const address = text(b.address, 'Address', { optional: false, max: 1000 });
    const income = number(b.monthly_income, 'Monthly income', {
      min: 0,
      max: 1_000_000_000,
      optional: false,
    });
    const bankName = text(b.bank_name, 'Bank name', { optional: false, max: 160 });
    const bankAccount = String(b.bank_account || '').replace(/\s/g, '');
    if (!/^\d{6,24}$/.test(bankAccount)) throw fail(400, 'Enter a valid bank account number');
    const bankIfsc = text(b.bank_ifsc, 'IFSC', { optional: false, max: 11 }).toUpperCase();
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc)) throw fail(400, 'Enter a valid IFSC');
    if (b.whatsapp_consent !== undefined && typeof b.whatsapp_consent !== 'boolean')
      throw fail(400, 'WhatsApp consent must be true or false');
    if (!config.financeDataKey || config.financeDataKey.length < 32)
      throw fail(503, 'Set FINANCE_DATA_KEY before registering finance customers');
    const encrypted = encryptFinanceData({
      pan,
      aadhaar,
      address,
      monthly_income: income,
      bank_name: bankName,
      bank_account: bankAccount,
      bank_ifsc: bankIfsc,
    });
    const tempPassword = crypto.randomBytes(12).toString('base64url');
    const result = await tx(async (t) => {
      const booking = await t.one(
        `SELECT b.id,b.customer_id,b.deal_value,b.booking_origin,b.booking_date::text AS booking_date,
      l.lead_number,u.unit_no FROM bookings b JOIN leads l ON l.id=b.lead_id JOIN units u ON u.id=b.unit_id
      WHERE b.id=$1 AND b.org_id=$2 AND b.status<>'cancelled' FOR UPDATE OF b`,
        [b.booking_id, req.user.org],
      );
      if (!booking) throw fail(404, 'Booking not found');
      if (booking.booking_origin !== 'sale' || Number(booking.deal_value) <= 0)
        throw fail(409, 'Finance requires a recorded property sale');
      if (firstDue < booking.booking_date)
        throw fail(400, 'First EMI date cannot be before booking');
      if (await t.one(`SELECT id FROM finance_loans WHERE booking_id=$1`, [booking.id]))
        throw fail(409, 'This booking already has a finance plan');
      const plan = await t.one(`SELECT * FROM finance_plans WHERE id=$1 AND org_id=$2 AND active`, [
        b.plan_id,
        req.user.org,
      ]);
      if (!plan) throw fail(404, 'Active EMI plan not found');
      const schedule = buildFlatInterestSchedule(booking.deal_value, plan, firstDue);
      let customer,
        newLogin = false;
      if (booking.customer_id) {
        customer = await t.one(`SELECT id,email,role FROM users WHERE id=$1 AND org_id=$2`, [
          booking.customer_id,
          req.user.org,
        ]);
        if (!customer || customer.role !== 'customer' || customer.email.toLowerCase() !== email)
          throw fail(409, 'Use the buyer login email already linked to this booking');
      } else {
        customer = await t.one(
          `SELECT id,email,role FROM users WHERE org_id=$1 AND lower(email)=$2 FOR UPDATE`,
          [req.user.org, email],
        );
        if (customer && customer.role !== 'customer')
          throw fail(409, 'This email belongs to a staff account');
        if (!customer) {
          customer = await t.one(
            `INSERT INTO users (org_id,role,name,email,phone,password_hash,must_change_password)
          VALUES ($1,'customer',$2,$3,$4,$5,true) RETURNING id,email,role`,
            [req.user.org, name, email, phone, await bcrypt.hash(tempPassword, 10)],
          );
          newLogin = true;
        }
        await t.q(`UPDATE bookings SET customer_id=$2,updated_at=now() WHERE id=$1`, [
          booking.id,
          customer.id,
        ]);
      }
      const loan = await t.one(
        `INSERT INTO finance_loans (org_id,booking_id,customer_id,plan_id,applicant_name,applicant_phone,
      applicant_email,whatsapp_consent,sensitive_data,sale_value,down_payment,principal,annual_rate,months,total_interest,total_due,
      late_fee_flat,first_due_date,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
      RETURNING id,booking_id,customer_id,principal,total_due,first_due_date::text AS first_due_date,status`,
        [
          req.user.org,
          booking.id,
          customer.id,
          plan.id,
          name,
          phone,
          email,
          b.whatsapp_consent === true,
          encrypted,
          schedule.sale_value,
          schedule.down_payment,
          schedule.principal,
          plan.annual_rate,
          plan.months,
          schedule.total_interest,
          schedule.total_due,
          plan.late_fee_flat,
          firstDue,
          req.user.id,
        ],
      );
      for (const part of schedule.installments)
        await t.q(
          `INSERT INTO finance_installments
      (loan_id,installment_no,due_date,principal_due,interest_due,amount_due) VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            loan.id,
            part.installment_no,
            part.due_date,
            part.principal_due,
            part.interest_due,
            part.amount_due,
          ],
        );
      return {
        ...loan,
        lead_number: booking.lead_number,
        unit_no: booking.unit_no,
        customer_login: newLogin ? { email, temp_password: tempPassword } : null,
      };
    });
    await notify(
      req.user.org,
      result.customer_id,
      'payment',
      `Your EMI plan for ${result.unit_no} is ready. View your schedule in Finance.`,
      '/finance-portal',
    );
    res.status(201).json(result);
  }),
);

async function lockedLoan(t, id, org, actor) {
  const loan = await t.one(
    `SELECT f.id,f.org_id,f.customer_id,f.status,f.late_fee_flat,u.unit_no
    FROM finance_loans f JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
    WHERE f.id=$1 AND f.org_id=$2 FOR UPDATE OF f`,
    [id, org],
  );
  if (!loan) throw fail(404, 'Finance record not found');
  if (loan.status !== 'active') throw fail(409, 'Loan is closed');
  return { ...loan, recorded_by: actor };
}

r.post(
  '/finance/loans/:id/payments',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Loan ID');
    const input = paymentInput(req.body || {});
    if (!input.requestId) throw fail(400, 'Payment request ID is required');
    const result = await tx(async (t) => {
      const loan = await lockedLoan(t, req.params.id, req.user.org, req.user.id);
      return {
        ...(await recordReceipt(t, loan, input)),
        customer_id: loan.customer_id,
        unit_no: loan.unit_no,
      };
    });
    if (!result.replayed)
      await notify(
        req.user.org,
        result.customer_id,
        'payment',
        `Finance payment for ${result.unit_no} received: INR ${Number(result.amount).toLocaleString('en-IN')}.`,
        '/finance-portal',
      );
    res.status(result.replayed ? 200 : 201).json(result);
  }),
);

r.post(
  '/finance/installments/:id/pay',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Installment ID');
    const b = req.body || {};
    const result = await tx(async (t) => {
      const installment = await t.one(
        `SELECT fi.id,fi.loan_id,fi.due_date::text AS due_date
      FROM finance_installments fi JOIN finance_loans f ON f.id=fi.loan_id
      WHERE fi.id=$1 AND f.org_id=$2`,
        [req.params.id, req.user.org],
      );
      if (!installment) throw fail(404, 'Installment not found');
      const loan = await lockedLoan(t, installment.loan_id, req.user.org, req.user.id);
      const row = installmentBalances(await loadBalances(t, loan.id)).find(
        (part) => part.id === installment.id,
      );
      const outstanding = row.principal_left + row.interest_left;
      if (!outstanding) throw fail(409, 'This EMI is already paid');
      const paidOn = date(b.paid_on || today(), 'Payment date', { optional: false }).slice(0, 10);
      const lateFee = b.late_fee ?? (paidOn > installment.due_date ? loan.late_fee_flat : 0);
      const input = paymentInput({
        ...b,
        amount: b.amount ?? fromCents(outstanding) + Number(lateFee),
        late_fee: lateFee,
      });
      return {
        ...(await recordReceipt(t, loan, input, installment.id)),
        installment_id: installment.id,
        customer_id: loan.customer_id,
        unit_no: loan.unit_no,
      };
    });
    if (!result.replayed)
      await notify(
        req.user.org,
        result.customer_id,
        'payment',
        `EMI payment for ${result.unit_no} received: INR ${Number(result.amount).toLocaleString('en-IN')}.`,
        '/finance-portal',
      );
    res.status(result.replayed ? 200 : 201).json(result);
  }),
);

r.post(
  '/finance/loans/:id/receipts/:receiptId/reverse',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Loan ID');
    uuid(req.params.receiptId, 'Receipt ID');
    const body = req.body || {};
    if (Object.keys(body).some((key) => key !== 'reason'))
      throw fail(400, 'Unsupported reversal field');
    const reason = text(body.reason, 'Reversal reason', { optional: false, max: 1000 });
    const result = await tx(async (t) => {
      const loan = await t.one(
        `SELECT f.id,f.org_id,f.customer_id,f.status,u.unit_no
      FROM finance_loans f JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
      WHERE f.id=$1 AND f.org_id=$2 FOR UPDATE OF f`,
        [req.params.id, req.user.org],
      );
      if (!loan) throw fail(404, 'Finance record not found');
      const latest = await t.one(
        `SELECT r.id,r.amount,r.late_fee_amount,r.request_id
      FROM finance_receipts r WHERE r.loan_id=$1 AND r.org_id=$2
        AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.receipt_id=r.id)
      ORDER BY r.created_at DESC,r.id DESC LIMIT 1`,
        [loan.id, loan.org_id],
      );
      if (!latest) throw fail(409, 'No active payment remains to reverse');
      if (latest.id !== req.params.receiptId)
        throw fail(409, 'Reverse the newest active receipt first');
      const closure = await t.one(
        `SELECT c.id,c.final_receipt_id FROM finance_loan_closures c
      WHERE c.loan_id=$1 AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.closure_id=c.id)
      ORDER BY c.created_at DESC,c.id DESC LIMIT 1`,
        [loan.id],
      );
      if (loan.status === 'closed' && (!closure || closure.final_receipt_id !== latest.id))
        throw fail(409, 'A closed loan can only reopen by reversing its final receipt');
      const reversal = await t.one(
        `INSERT INTO finance_receipt_reversals
      (org_id,loan_id,receipt_id,closure_id,amount,late_fee_amount,reason,reversed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id,receipt_id,closure_id,amount,late_fee_amount,reason,reversed_at`,
        [
          loan.org_id,
          loan.id,
          latest.id,
          closure?.final_receipt_id === latest.id ? closure.id : null,
          latest.amount,
          latest.late_fee_amount,
          reason,
          req.user.id,
        ],
      );
      if (reversal.closure_id)
        await t.q(`UPDATE finance_loans SET status='active' WHERE id=$1`, [loan.id]);
      return { ...reversal, customer_id: loan.customer_id, unit_no: loan.unit_no };
    });
    await notify(
      req.user.org,
      result.customer_id,
      'payment',
      `Finance receipt for ${result.unit_no} was reversed. Your EMI balance and schedule have been updated.`,
      '/finance-portal',
    );
    res.status(201).json(result);
  }),
);

r.post(
  '/finance/loans/:id/close',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Loan ID');
    const b = req.body || {};
    const allowed = [
      'request_id',
      'final_amount',
      'paid_on',
      'mode',
      'reference',
      'note',
      'waive_interest',
      'late_fee_due',
      'waive_late_fee',
      'reason',
    ];
    if (Object.keys(b).some((key) => !allowed.includes(key)))
      throw fail(400, 'Unsupported settlement field');
    uuid(b.request_id, 'Settlement request ID');
    const reason = text(b.reason, 'Settlement reason', { optional: false, max: 1000 });
    const waiveInterest = inputCents(b.waive_interest ?? 0, 'Interest waiver');
    const lateFeeDue = inputCents(b.late_fee_due ?? 0, 'Late fee due');
    const waiveLateFee = inputCents(b.waive_late_fee ?? 0, 'Late fee waiver');
    const finalAmount = inputCents(b.final_amount, 'Final settlement amount');
    if (waiveInterest < 0 || lateFeeDue < 0 || waiveLateFee < 0 || finalAmount < 0)
      throw fail(400, 'Settlement amounts cannot be negative');
    const paidOn = date(b.paid_on || today(), 'Settlement date', { optional: false }).slice(0, 10);
    if (paidOn > today()) throw fail(400, 'Settlement date cannot be in the future');
    const result = await tx(async (t) => {
      const loan = await lockedLoan(t, req.params.id, req.user.org, req.user.id);
      const rows = await loadBalances(t, loan.id);
      let totals;
      try {
        totals = settlementTotals(rows, waiveInterest, lateFeeDue, waiveLateFee);
      } catch {
        throw fail(400, 'Waiver exceeds outstanding interest or late fee');
      }
      if (finalAmount !== totals.cash_cents)
        throw fail(
          409,
          `Final settlement must be INR ${fromCents(totals.cash_cents).toFixed(2)} for these waivers`,
        );
      let waiverLeft = waiveInterest;
      const waivers = [];
      for (const row of installmentBalances(rows).reverse()) {
        const amount = Math.min(waiverLeft, row.interest_left);
        waiverLeft -= amount;
        if (amount) waivers.push({ installment_id: row.id, interest_amount: fromCents(amount) });
      }
      const waiverByInstallment = new Map(
        waivers.map((row) => [row.installment_id, moneyCents(row.interest_amount)]),
      );
      const adjusted = rows.map((row) => ({
        ...row,
        interest_waived: fromCents(
          moneyCents(row.interest_waived || 0) + (waiverByInstallment.get(row.id) || 0),
        ),
      }));
      const feeCash = lateFeeDue - waiveLateFee;
      const baseCash = finalAmount - feeCash;
      const allocation = allocatePayment(adjusted, baseCash);
      if (allocation.unapplied_cents)
        throw fail(409, 'Settlement exceeds the outstanding schedule');
      let receipt = null;
      if (finalAmount) {
        const input = paymentInput({
          request_id: b.request_id,
          amount: fromCents(finalAmount),
          late_fee: fromCents(feeCash),
          paid_on: paidOn,
          mode: b.mode,
          reference: b.reference,
          note: b.note,
        });
        receipt = await t.one(
          `INSERT INTO finance_receipts
        (org_id,loan_id,request_id,kind,amount,late_fee_amount,paid_on,mode,reference,note,recorded_by)
        VALUES ($1,$2,$3,'settlement',$4,$5,$6,$7,$8,$9,$10)
        RETURNING id,amount,late_fee_amount,paid_on::text AS paid_on,mode,reference`,
          [
            loan.org_id,
            loan.id,
            input.requestId,
            fromCents(input.amount),
            fromCents(input.lateFee),
            input.paidOn,
            input.mode,
            input.reference,
            input.note,
            req.user.id,
          ],
        );
        for (const part of allocation.allocations)
          await t.q(
            `INSERT INTO finance_allocations
        (receipt_id,installment_id,principal_amount,interest_amount) VALUES ($1,$2,$3,$4)`,
            [receipt.id, part.installment_id, part.principal_amount, part.interest_amount],
          );
      }
      const closure = await t.one(
        `INSERT INTO finance_loan_closures
      (loan_id,org_id,final_receipt_id,waived_interest,late_fee_due,waived_late_fee,reason,closed_on,closed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING id,loan_id,final_receipt_id,waived_interest,late_fee_due,waived_late_fee,reason,closed_on::text AS closed_on`,
        [
          loan.id,
          loan.org_id,
          receipt?.id || null,
          fromCents(waiveInterest),
          fromCents(lateFeeDue),
          fromCents(waiveLateFee),
          reason,
          paidOn,
          req.user.id,
        ],
      );
      for (const waiver of waivers)
        await t.q(
          `INSERT INTO finance_waiver_allocations
      (loan_id,closure_id,installment_id,interest_amount) VALUES ($1,$2,$3,$4)`,
          [loan.id, closure.id, waiver.installment_id, waiver.interest_amount],
        );
      await t.q(`UPDATE finance_loans SET status='closed' WHERE id=$1`, [loan.id]);
      return { ...closure, receipt, customer_id: loan.customer_id, unit_no: loan.unit_no };
    });
    await notify(
      req.user.org,
      result.customer_id,
      'payment',
      `Finance for ${result.unit_no} was closed with a documented settlement.`,
      '/finance-portal',
    );
    res.status(201).json(result);
  }),
);

r.post(
  '/finance/loans/:id/documents',
  allow('admin'),
  privateUpload.array('files', 10),
  verifyUploadedFiles,
  h(async (req, res) => {
    const files = req.files || [];
    try {
      uuid(req.params.id, 'Loan ID');
      if (!files.length) throw fail(400, 'Choose at least one document');
      if (
        files.some(
          (file) => file.mimetype !== 'application/pdf' && !file.mimetype.startsWith('image/'),
        )
      )
        throw fail(400, 'Finance documents must be PDFs or images');
      const category = text(req.body?.category, 'Document category', { optional: false, max: 40 });
      if (!['identity', 'agreement', 'cheque', 'bank', 'receipt', 'other'].includes(category))
        throw fail(400, 'Choose a document category');
      const title = req.body?.title
        ? text(req.body.title, 'Document title', { optional: false, max: 160 })
        : null;
      const receiptId = req.body?.receipt_id || req.body?.payment_id || null;
      if (receiptId) uuid(receiptId, 'Receipt ID');
      const loan = await one(`SELECT id FROM finance_loans WHERE id=$1 AND org_id=$2`, [
        req.params.id,
        req.user.org,
      ]);
      if (!loan) throw fail(404, 'Loan not found');
      if (
        receiptId &&
        !(await one(`SELECT id FROM finance_receipts WHERE id=$1 AND loan_id=$2`, [
          receiptId,
          loan.id,
        ]))
      )
        throw fail(400, 'Receipt does not belong to this loan');
      const legacyPaymentId = receiptId
        ? (await one(`SELECT id FROM finance_payments WHERE id=$1`, [receiptId]))?.id || null
        : null;
      const documents = await tx(async (t) => {
        const rows = [];
        for (const [index, file] of files.entries()) {
          const fileName = String(file.originalname || '')
            .split(/[\\/]/)
            .pop()
            .slice(0, 160);
          const docTitle = title
            ? files.length > 1
              ? `${title} ${index + 1}`
              : title
            : fileName || `Finance document ${index + 1}`;
          const document = await t.one(
            `INSERT INTO finance_documents
          (org_id,loan_id,payment_id,receipt_id,category,title,file_name,mime_type,size_bytes,storage_key,uploaded_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
          RETURNING id,payment_id,receipt_id,category,title,file_name,mime_type,size_bytes,created_at`,
            [
              req.user.org,
              loan.id,
              legacyPaymentId,
              receiptId,
              category,
              docTitle,
              fileName || docTitle,
              file.mimetype,
              file.size,
              privateFileKey(req, file),
              req.user.id,
            ],
          );
          rows.push(signedDocument(document, req.user.org));
        }
        return rows;
      });
      res.status(201).json(documents);
    } catch (error) {
      await Promise.all(files.map((file) => fs.unlink(file.path).catch(() => {})));
      throw error;
    }
  }),
);

export default r;
