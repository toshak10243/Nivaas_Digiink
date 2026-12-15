import crypto from 'node:crypto';
import { config } from '../config.js';

const cents = (value) => Math.round(Number(value) * 100);
const money = (value) => Math.round(value) / 100;

export function buildFlatInterestSchedule(saleValue, plan, firstDueDate) {
  const sale = cents(saleValue);
  const months = Number(plan.months);
  const rate = Number(plan.annual_rate);
  const downPct = Number(plan.down_payment_pct);
  if (
    !Number.isSafeInteger(sale) ||
    sale <= 0 ||
    !Number.isInteger(months) ||
    months < 1 ||
    months > 360 ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > 100 ||
    !Number.isFinite(downPct) ||
    downPct < 0 ||
    downPct >= 100 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(firstDueDate)
  )
    throw new Error('Invalid finance terms');
  const down = Math.round((sale * downPct) / 100);
  const principal = sale - down;
  const interest = Math.round((principal * rate * months) / 1200);
  const start = new Date(`${firstDueDate}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) throw new Error('Invalid first EMI date');
  let principalAssigned = 0,
    interestAssigned = 0;
  const installments = Array.from({ length: months }, (_, index) => {
    const principalCents =
      index === months - 1 ? principal - principalAssigned : Math.floor(principal / months);
    const interestCents =
      index === months - 1 ? interest - interestAssigned : Math.floor(interest / months);
    principalAssigned += principalCents;
    interestAssigned += interestCents;
    const year = start.getUTCFullYear(),
      monthIndex = start.getUTCMonth() + index;
    const targetYear = year + Math.floor(monthIndex / 12),
      targetMonth = monthIndex % 12;
    const endOfMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const due = new Date(
      Date.UTC(targetYear, targetMonth, Math.min(start.getUTCDate(), endOfMonth)),
    )
      .toISOString()
      .slice(0, 10);
    return {
      installment_no: index + 1,
      due_date: due,
      principal_due: money(principalCents),
      interest_due: money(interestCents),
      amount_due: money(principalCents + interestCents),
    };
  });
  return {
    sale_value: money(sale),
    down_payment: money(down),
    principal: money(principal),
    total_interest: money(interest),
    total_due: money(principal + interest),
    installments,
  };
}

function key() {
  if (!config.financeDataKey || config.financeDataKey.length < 32)
    throw new Error(
      'FINANCE_DATA_KEY must be at least 32 characters to store finance identity details',
    );
  return crypto.createHash('sha256').update(config.financeDataKey).digest();
}

export function encryptFinanceData(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptFinanceData(value) {
  const [iv, tag, encrypted] = String(value).split('.');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  cipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(
    Buffer.concat([cipher.update(Buffer.from(encrypted, 'base64url')), cipher.final()]).toString(
      'utf8',
    ),
  );
}
