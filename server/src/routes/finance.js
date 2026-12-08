import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import fs from 'node:fs/promises';
import { one, many, tx } from '../db.js';
import { allow, allowModule, fail, h } from '../lib/auth.js';
import { date, email as validEmail, number, phone as validPhone, text, uuid } from '../lib/validate.js';
import { config } from '../config.js';
import { normPhone } from '../services/meta.js';
import { notify } from '../services/notify.js';
import { privateUpload, privateFileKey, verifyUploadedFiles } from './projects.js';
import { signPrivateUrl } from './private-files.js';
import { buildFlatInterestSchedule, encryptFinanceData, decryptFinanceData } from '../services/finance.js';

const r = Router();
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const signedDocument = (row, org) => ({ ...row, url: signPrivateUrl('finance-documents', row.id, org, 3600) });

r.get('/finance/plans', allowModule('finance'), h(async (req, res) => {
  res.json(await many(`SELECT id,name,months,annual_rate,down_payment_pct,late_fee_flat,active,created_at
    FROM finance_plans WHERE org_id=$1 ORDER BY active DESC,months,name`, [req.user.org]));
}));

r.post('/finance/plans', allow('admin'), h(async (req, res) => {
  const body = req.body || {};
  if (Object.keys(body).some(key => !['name','months','annual_rate','down_payment_pct','late_fee_flat'].includes(key))) throw fail(400, 'Unsupported plan field');
  const name = text(body.name, 'Plan name', { optional: false, max: 120 });
  const months = number(body.months, 'Months', { min: 1, max: 360, integer: true, optional: false });
  const rate = number(body.annual_rate, 'Annual interest rate', { min: 0, max: 100, optional: false });
  const down = number(body.down_payment_pct, 'Down payment percent', { min: 0, max: 99.999, optional: false });
  const fee = number(body.late_fee_flat ?? 0, 'Late fee', { min: 0, max: 1_000_000, optional: false });
  const plan = await one(`INSERT INTO finance_plans (org_id,name,months,annual_rate,down_payment_pct,late_fee_flat)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,name,months,annual_rate,down_payment_pct,late_fee_flat,active,created_at`,
  [req.user.org,name,months,rate,down,fee]);
  res.status(201).json(plan);
}));

r.patch('/finance/plans/:id', allow('admin'), h(async (req, res) => {
  uuid(req.params.id, 'Plan ID');
  if (Object.keys(req.body || {}).some(key => key !== 'active') || typeof req.body?.active !== 'boolean') throw fail(400, 'Set plan active to true or false');
  const plan = await one(`UPDATE finance_plans SET active=$3 WHERE id=$1 AND org_id=$2
    RETURNING id,name,months,annual_rate,down_payment_pct,late_fee_flat,active`, [req.params.id,req.user.org,req.body.active]);
  if (!plan) throw fail(404, 'Plan not found');
  res.json(plan);
}));

r.get('/finance/bookings', allowModule('finance'), h(async (req, res) => {
  res.json(await many(`SELECT b.id,b.deal_value,b.booking_date::text AS booking_date,b.customer_id,
    u.unit_no,p.name AS project_name,l.lead_number,c.name AS customer_name,c.email AS customer_email
    FROM bookings b JOIN units u ON u.id=b.unit_id JOIN projects p ON p.id=u.project_id
    JOIN leads l ON l.id=b.lead_id LEFT JOIN users c ON c.id=b.customer_id
    WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin='sale' AND b.deal_value>0
      AND NOT EXISTS (SELECT 1 FROM finance_loans f WHERE f.booking_id=b.id)
    ORDER BY b.created_at DESC`, [req.user.org]));
}));

r.get('/finance', allowModule('finance'), h(async (req, res) => {
  const loans = await many(`SELECT f.id,f.booking_id,f.customer_id,f.applicant_name,f.applicant_phone,
      f.sale_value,f.down_payment,f.principal,f.total_interest,f.total_due,f.months,f.annual_rate,
      f.first_due_date::text AS first_due_date,f.status,f.created_at,
      u.unit_no,p.name AS project_name,l.lead_number,
      COALESCE((SELECT sum(fp.amount) FROM finance_payments fp JOIN finance_installments fi ON fi.id=fp.installment_id WHERE fi.loan_id=f.id),0) AS collected,
      COALESCE((SELECT sum(fi.amount_due) FROM finance_installments fi LEFT JOIN finance_payments fp ON fp.installment_id=fi.id WHERE fi.loan_id=f.id AND fp.id IS NULL),0) AS pending,
      (SELECT count(*)::int FROM finance_installments fi LEFT JOIN finance_payments fp ON fp.installment_id=fi.id
       WHERE fi.loan_id=f.id AND fp.id IS NULL AND fi.due_date < $2::date) AS overdue_count
    FROM finance_loans f JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
    JOIN projects p ON p.id=u.project_id JOIN leads l ON l.id=b.lead_id
    WHERE f.org_id=$1 ORDER BY f.created_at DESC`, [req.user.org,today()]);
  res.json({ loans, summary: {
    total_given: loans.reduce((sum,loan) => sum + Number(loan.principal),0),
    total_collected: loans.reduce((sum,loan) => sum + Number(loan.collected),0),
    total_pending: loans.reduce((sum,loan) => sum + Number(loan.pending),0),
    overdue_customers: loans.filter(loan => loan.overdue_count > 0),
  } });
}));

async function detail(id, viewer) {
  const loan = await one(`SELECT f.*,f.first_due_date::text AS first_due_date,b.lead_id,
      b.deal_value,u.unit_no,p.name AS project_name,l.lead_number,pl.name AS plan_name
    FROM finance_loans f JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
    JOIN projects p ON p.id=u.project_id JOIN leads l ON l.id=b.lead_id JOIN finance_plans pl ON pl.id=f.plan_id
    WHERE f.id=$1 AND f.org_id=$2`, [id,viewer.org]);
  if (!loan) throw fail(404, 'Finance record not found');
  const canViewAll = viewer.role === 'admin' || (viewer.role !== 'customer' && viewer.moduleAccess?.finance === true);
  if (!canViewAll && !(viewer.role === 'customer' && loan.customer_id === viewer.id)) throw fail(403, 'No access to this loan');
  const { sensitive_data, ...publicLoan } = loan;
  if (canViewAll) publicLoan.applicant = decryptFinanceData(sensitive_data);
  const installments = await many(`SELECT fi.id,fi.installment_no,fi.due_date::text AS due_date,
    fi.principal_due,fi.interest_due,fi.amount_due,fp.id AS payment_id,fp.amount AS amount_paid,
    fp.late_fee,fp.paid_on::text AS paid_on,fp.mode,fp.reference,
    CASE WHEN fp.id IS NOT NULL THEN 'paid' WHEN fi.due_date < $2::date THEN 'overdue' ELSE 'pending' END AS status
    FROM finance_installments fi LEFT JOIN finance_payments fp ON fp.installment_id=fi.id
    WHERE fi.loan_id=$1 ORDER BY fi.installment_no`, [id,today()]);
  const documents = (await many(`SELECT id,payment_id,category,title,file_name,mime_type,size_bytes,created_at
    FROM finance_documents WHERE org_id=$1 AND loan_id=$2 ORDER BY created_at DESC`, [viewer.org,id]))
    .map(row => signedDocument(row,viewer.org));
  return { ...publicLoan, installments, documents };
}

r.get('/finance/mine', allow('customer'), h(async (req,res) => {
  const ids = await many(`SELECT id FROM finance_loans WHERE org_id=$1 AND customer_id=$2 ORDER BY created_at DESC`, [req.user.org,req.user.id]);
  res.json(await Promise.all(ids.map(row => detail(row.id,req.user))));
}));
r.get('/finance/loans/:id', h(async (req,res) => { uuid(req.params.id, 'Loan ID'); res.json(await detail(req.params.id,req.user)); }));

r.post('/finance/loans', allow('admin'), h(async (req,res) => {
  const b = req.body || {};
  const allowed = ['booking_id','plan_id','first_due_date','name','phone','email','pan','aadhaar','address','monthly_income','bank_name','bank_account','bank_ifsc','whatsapp_consent'];
  if (Object.keys(b).some(key => !allowed.includes(key))) throw fail(400, 'Unsupported finance registration field');
  uuid(b.booking_id, 'Booking ID'); uuid(b.plan_id, 'Plan ID');
  const firstDue = date(b.first_due_date, 'First EMI date', { optional: false }).slice(0,10);
  const name = text(b.name, 'Customer name', { optional: false, max: 160 });
  const email = validEmail(b.email, 'Email', { optional: false });
  const phone = normPhone(validPhone(b.phone, 'Phone', { optional: false }));
  if (phone.length < 10 || phone.length > 15) throw fail(400, 'Enter a valid phone number');
  const pan = text(b.pan, 'PAN', { optional: false, max: 10 }).toUpperCase();
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) throw fail(400, 'Enter a valid PAN');
  const aadhaar = String(b.aadhaar || '').replace(/\s/g,'');
  if (!/^\d{12}$/.test(aadhaar)) throw fail(400, 'Enter a 12-digit Aadhaar number');
  const address = text(b.address, 'Address', { optional: false, max: 1000 });
  const income = number(b.monthly_income, 'Monthly income', { min: 0, max: 1_000_000_000, optional: false });
  const bankName = text(b.bank_name, 'Bank name', { optional: false, max: 160 });
  const bankAccount = String(b.bank_account || '').replace(/\s/g,'');
  if (!/^\d{6,24}$/.test(bankAccount)) throw fail(400, 'Enter a valid bank account number');
  const bankIfsc = text(b.bank_ifsc, 'IFSC', { optional: false, max: 11 }).toUpperCase();
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc)) throw fail(400, 'Enter a valid IFSC');
  if (b.whatsapp_consent !== undefined && typeof b.whatsapp_consent !== 'boolean') throw fail(400, 'WhatsApp consent must be true or false');
  if (!config.financeDataKey || config.financeDataKey.length < 32) throw fail(503, 'Set FINANCE_DATA_KEY before registering finance customers');
  const encrypted = encryptFinanceData({ pan,aadhaar,address,monthly_income:income,bank_name:bankName,bank_account:bankAccount,bank_ifsc:bankIfsc });
  const tempPassword = crypto.randomBytes(12).toString('base64url');
  const result = await tx(async t => {
    const booking = await t.one(`SELECT b.id,b.customer_id,b.deal_value,b.booking_origin,b.booking_date::text AS booking_date,
      l.lead_number,u.unit_no FROM bookings b JOIN leads l ON l.id=b.lead_id JOIN units u ON u.id=b.unit_id
      WHERE b.id=$1 AND b.org_id=$2 AND b.status<>'cancelled' FOR UPDATE OF b`, [b.booking_id,req.user.org]);
    if (!booking) throw fail(404, 'Booking not found');
    if (booking.booking_origin !== 'sale' || Number(booking.deal_value) <= 0) throw fail(409, 'Finance requires a recorded property sale');
    if (firstDue < booking.booking_date) throw fail(400, 'First EMI date cannot be before booking');
    if (await t.one(`SELECT id FROM finance_loans WHERE booking_id=$1`, [booking.id])) throw fail(409, 'This booking already has a finance plan');
    const plan = await t.one(`SELECT * FROM finance_plans WHERE id=$1 AND org_id=$2 AND active`, [b.plan_id,req.user.org]);
    if (!plan) throw fail(404, 'Active EMI plan not found');
    const schedule = buildFlatInterestSchedule(booking.deal_value,plan,firstDue);
    let customer, newLogin = false;
    if (booking.customer_id) {
      customer = await t.one(`SELECT id,email,role FROM users WHERE id=$1 AND org_id=$2`, [booking.customer_id,req.user.org]);
      if (!customer || customer.role !== 'customer' || customer.email.toLowerCase() !== email) throw fail(409, 'Use the buyer login email already linked to this booking');
    } else {
      customer = await t.one(`SELECT id,email,role FROM users WHERE org_id=$1 AND lower(email)=$2 FOR UPDATE`, [req.user.org,email]);
      if (customer && customer.role !== 'customer') throw fail(409, 'This email belongs to a staff account');
      if (!customer) {
        customer = await t.one(`INSERT INTO users (org_id,role,name,email,phone,password_hash,must_change_password)
          VALUES ($1,'customer',$2,$3,$4,$5,true) RETURNING id,email,role`,
        [req.user.org,name,email,phone,await bcrypt.hash(tempPassword,10)]);
        newLogin = true;
      }
      await t.q(`UPDATE bookings SET customer_id=$2,updated_at=now() WHERE id=$1`, [booking.id,customer.id]);
    }
    const loan = await t.one(`INSERT INTO finance_loans (org_id,booking_id,customer_id,plan_id,applicant_name,applicant_phone,
      applicant_email,whatsapp_consent,sensitive_data,sale_value,down_payment,principal,annual_rate,months,total_interest,total_due,
      late_fee_flat,first_due_date,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
      RETURNING id,booking_id,customer_id,principal,total_due,first_due_date::text AS first_due_date,status`,
    [req.user.org,booking.id,customer.id,plan.id,name,phone,email,b.whatsapp_consent === true,encrypted,
      schedule.sale_value,schedule.down_payment,schedule.principal,plan.annual_rate,plan.months,
      schedule.total_interest,schedule.total_due,plan.late_fee_flat,firstDue,req.user.id]);
    for (const part of schedule.installments) await t.q(`INSERT INTO finance_installments
      (loan_id,installment_no,due_date,principal_due,interest_due,amount_due) VALUES ($1,$2,$3,$4,$5,$6)`,
    [loan.id,part.installment_no,part.due_date,part.principal_due,part.interest_due,part.amount_due]);
    return { ...loan,lead_number:booking.lead_number,unit_no:booking.unit_no,
      customer_login:newLogin ? { email,temp_password:tempPassword } : null };
  });
  await notify(req.user.org,result.customer_id,'payment',`Your EMI plan for ${result.unit_no} is ready. View your schedule in Finance.`, '/finance-portal');
  res.status(201).json(result);
}));

r.post('/finance/installments/:id/pay', allow('admin'), h(async (req,res) => {
  uuid(req.params.id, 'Installment ID');
  const b = req.body || {};
  if (Object.keys(b).some(key => !['paid_on','mode','reference','late_fee'].includes(key))) throw fail(400, 'Unsupported payment field');
  const paidOn = date(b.paid_on || today(), 'Payment date', { optional: false }).slice(0,10);
  if (paidOn > today()) throw fail(400, 'Payment date cannot be in the future');
  const mode = text(b.mode, 'Payment mode', { optional: false, max: 40 });
  if (!['UPI','NEFT','RTGS','Cheque','Cash','Other'].includes(mode)) throw fail(400, 'Choose a payment mode');
  const reference = b.reference === undefined ? null : text(b.reference, 'Payment reference', { max: 120 });
  const result = await tx(async t => {
    const installment = await t.one(`SELECT fi.id,fi.loan_id,fi.amount_due,fi.due_date::text AS due_date,
      f.org_id,f.customer_id,f.late_fee_flat,f.status,u.unit_no
      FROM finance_installments fi JOIN finance_loans f ON f.id=fi.loan_id
      JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
      WHERE fi.id=$1 AND f.org_id=$2 FOR UPDATE OF fi`, [req.params.id,req.user.org]);
    if (!installment) throw fail(404, 'Installment not found');
    if (installment.status !== 'active') throw fail(409, 'Loan is closed');
    if (await t.one(`SELECT id FROM finance_payments WHERE installment_id=$1`, [installment.id])) throw fail(409, 'This EMI is already paid');
    const lateFee = number(b.late_fee ?? (paidOn > installment.due_date ? installment.late_fee_flat : 0),
      'Late fee', { min: 0, max: 1_000_000, optional: false });
    const payment = await t.one(`INSERT INTO finance_payments
      (org_id,installment_id,amount,late_fee,paid_on,mode,reference,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,installment_id,amount,late_fee,paid_on::text AS paid_on,mode,reference`,
    [req.user.org,installment.id,Number(installment.amount_due)+lateFee,lateFee,paidOn,mode,reference,req.user.id]);
    if (!await t.one(`SELECT 1 FROM finance_installments fi LEFT JOIN finance_payments fp ON fp.installment_id=fi.id
      WHERE fi.loan_id=$1 AND fp.id IS NULL`, [installment.loan_id])) await t.q(`UPDATE finance_loans SET status='closed' WHERE id=$1`, [installment.loan_id]);
    return { ...payment,loan_id:installment.loan_id,customer_id:installment.customer_id,unit_no:installment.unit_no };
  });
  await notify(req.user.org,result.customer_id,'payment',`EMI payment for ${result.unit_no} received: ₹${Number(result.amount).toLocaleString('en-IN')}.`, '/finance-portal');
  res.status(201).json(result);
}));

r.post('/finance/loans/:id/documents', allow('admin'), privateUpload.array('files',10), verifyUploadedFiles, h(async (req,res) => {
  const files = req.files || [];
  try {
    uuid(req.params.id, 'Loan ID');
    if (!files.length) throw fail(400, 'Choose at least one document');
    if (files.some(file => file.mimetype !== 'application/pdf' && !file.mimetype.startsWith('image/'))) throw fail(400, 'Finance documents must be PDFs or images');
    const category = text(req.body?.category, 'Document category', { optional: false, max: 40 });
    if (!['identity','agreement','cheque','bank','receipt','other'].includes(category)) throw fail(400, 'Choose a document category');
    const title = req.body?.title ? text(req.body.title, 'Document title', { optional: false, max: 160 }) : null;
    const paymentId = req.body?.payment_id || null;
    if (paymentId) uuid(paymentId, 'Payment ID');
    const loan = await one(`SELECT id FROM finance_loans WHERE id=$1 AND org_id=$2`, [req.params.id,req.user.org]);
    if (!loan) throw fail(404, 'Loan not found');
    if (paymentId && !await one(`SELECT fp.id FROM finance_payments fp JOIN finance_installments fi ON fi.id=fp.installment_id
      WHERE fp.id=$1 AND fi.loan_id=$2`, [paymentId,loan.id])) throw fail(400, 'Receipt payment does not belong to this loan');
    const documents = await tx(async t => {
      const rows = [];
      for (const [index,file] of files.entries()) {
        const fileName = String(file.originalname || '').split(/[\\/]/).pop().slice(0,160);
        const docTitle = title ? (files.length > 1 ? `${title} ${index+1}` : title) : fileName || `Finance document ${index+1}`;
        const document = await t.one(`INSERT INTO finance_documents
          (org_id,loan_id,payment_id,category,title,file_name,mime_type,size_bytes,storage_key,uploaded_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          RETURNING id,payment_id,category,title,file_name,mime_type,size_bytes,created_at`,
        [req.user.org,loan.id,paymentId,category,docTitle,fileName || docTitle,file.mimetype,file.size,privateFileKey(req,file),req.user.id]);
        rows.push(signedDocument(document,req.user.org));
      }
      return rows;
    });
    res.status(201).json(documents);
  } catch (error) {
    await Promise.all(files.map(file => fs.unlink(file.path).catch(() => {})));
    throw error;
  }
}));

export default r;
