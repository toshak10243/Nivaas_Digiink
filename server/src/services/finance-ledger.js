export const moneyCents = (value) => {
  const amount = Number(value);
  const result = Math.round(amount * 100);
  if (
    !Number.isFinite(amount) ||
    !Number.isSafeInteger(result) ||
    Math.abs(amount * 100 - result) > 0.00001
  ) {
    throw new Error('Amount must have at most two decimal places');
  }
  return result;
};

export const fromCents = (value) => value / 100;

export function installmentBalances(rows) {
  return rows.map((row) => ({
    ...row,
    principal_left: Math.max(
      0,
      moneyCents(row.principal_due) - moneyCents(row.principal_paid || 0),
    ),
    interest_left: Math.max(
      0,
      moneyCents(row.interest_due) -
        moneyCents(row.interest_paid || 0) -
        moneyCents(row.interest_waived || 0),
    ),
  }));
}

export function allocatePayment(rows, amountCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0)
    throw new Error('Invalid payment amount');
  let remaining = amountCents;
  const allocations = [];
  for (const row of installmentBalances(rows)) {
    if (!remaining) break;
    const interest = Math.min(remaining, row.interest_left);
    remaining -= interest;
    const principal = Math.min(remaining, row.principal_left);
    remaining -= principal;
    if (interest || principal)
      allocations.push({
        installment_id: row.id,
        principal_amount: fromCents(principal),
        interest_amount: fromCents(interest),
      });
  }
  return { allocations, unapplied_cents: remaining };
}

export function settlementTotals(rows, interestWaiverCents, lateFeeDueCents, lateFeeWaiverCents) {
  const balances = installmentBalances(rows);
  const principal = balances.reduce((sum, row) => sum + row.principal_left, 0);
  const interest = balances.reduce((sum, row) => sum + row.interest_left, 0);
  if (
    ![interestWaiverCents, lateFeeDueCents, lateFeeWaiverCents].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    interestWaiverCents > interest ||
    lateFeeWaiverCents > lateFeeDueCents
  )
    throw new Error('Invalid settlement waiver');
  return {
    principal_cents: principal,
    interest_cents: interest,
    cash_cents: principal + interest - interestWaiverCents + lateFeeDueCents - lateFeeWaiverCents,
  };
}
