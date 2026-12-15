import { test, expect } from '@playwright/test';

async function signIn(page, role) {
  await page.goto('/');
  await page.getByRole('button', { name: new RegExp(`^${role}\\b`) }).click();
  await expect(page.locator('.shell')).toBeVisible();
}

async function openPage(page, route, title, navLabel) {
  if (navLabel) {
    const menu = page.getByRole('button', { name: 'Open navigation' });
    if (await menu.isVisible()) await menu.click();
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('button', { name: navLabel, exact: true })
      .click();
  } else {
    await page.goto(`/#/${route}`);
  }
  await expect(page.locator('.topbar h1')).toHaveText(title);
}

test('builder admin reviews a home owner checklist and Finance loan', async ({ page }) => {
  await signIn(page, 'Builder admin');
  await openPage(page, 'team', 'Team', 'Team');
  await page.getByRole('button', { name: /Home owners/ }).click();
  await expect(page.getByRole('button', { name: /checklist/i }).first()).toBeVisible();
  await page
    .getByRole('button', { name: /checklist/i })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Possession checklist' })).toBeVisible();
  await expect(page.getByText('Sale agreement', { exact: true })).toBeVisible();
  await expect(page.getByText('Registered deed', { exact: true })).toBeVisible();

  await openPage(page, 'finance', 'Finance');
  await expect(page.getByRole('heading', { name: 'Customer loans' })).toBeVisible();
  await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'EMI schedule' })).toBeVisible();
  await expect(page.getByText('Payment ledger', { exact: true })).toBeVisible();
});

test('admin enters payroll deductions and exports net pay', async ({ page }) => {
  await signIn(page, 'Builder admin');
  await openPage(page, 'hr', 'HR & Business', 'HR & Business');
  await expect(page.getByRole('heading', { name: /Payroll preview/ })).toBeVisible();
  const payrollRows = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Deductions' }) });
  let payrollRow = payrollRows.first();
  for (let index = 0; index < (await payrollRows.count()); index++) {
    const candidate = payrollRows.nth(index);
    if (Number((await candidate.locator('td').nth(1).innerText()).replace(/[^\d.]/g, '')) > 100) {
      payrollRow = candidate;
      break;
    }
  }
  const before = await payrollRow.locator('td').nth(6).innerText();
  await payrollRow.getByRole('button', { name: 'Deductions' }).click();
  await page.locator('#deduction-pf').fill('100');
  await page.getByRole('button', { name: 'Save deductions' }).click();
  await expect(payrollRow.locator('td').nth(5)).toContainText('100');
  await expect(payrollRow.locator('td').nth(6)).not.toHaveText(before);
  await payrollRow.getByRole('button', { name: 'Deductions' }).click();
  await expect(page.getByRole('heading', { name: 'Change history' })).toBeVisible();
  await expect(page.getByText(/PF ₹100/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export payroll CSV' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^nivaas-payroll-\d{4}-\d{2}\.csv$/);
});

test('sales agent creates and finds a lead by its immutable number', async ({ page }) => {
  await signIn(page, 'Sales agent');
  await openPage(page, 'leads', 'Leads & AI Copilot', 'My leads');
  await expect(page.getByRole('heading', { name: 'My leads' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Lead Number' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Add lead' }).click();
  await page.locator('#al-n').fill('Browser Journey Buyer');
  await page.locator('#al-p').fill('9876543210');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/#\/leads\/NIV-L-\d+/);
  const leadNumber = page.url().match(/NIV-L-\d+/)?.[0];
  expect(leadNumber).toBeTruthy();
  await openPage(page, 'leads', 'Leads & AI Copilot');
  await page.getByPlaceholder('Lead Number, name, phone or unit').fill(leadNumber);
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('tbody tr').first()).toContainText('Browser Journey Buyer');
});

test('home owner sees the handover checklist and buyer timeline', async ({ page }) => {
  await signIn(page, 'Home owner');
  await openPage(page, 'portal', 'Buyer Handover & Construction Tracker', 'Buyer Handover');
  await expect(page.getByRole('heading', { name: 'Digital Buyer Handover Room' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Possession checklist' })).toBeVisible();
  await expect(page.getByText('Sale agreement', { exact: true })).toBeVisible();
  await expect(page.locator('.eyebrow', { hasText: /Journey/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finance', exact: true })).toHaveCount(0);
});

test('EMI customer sees schedule, balance and a receipt', async ({ page }) => {
  await signIn(page, 'Home owner');
  await openPage(page, 'finance-portal', 'My EMIs', 'My EMIs');
  await expect(page.getByRole('heading', { name: 'My EMIs' })).toBeVisible();
  await expect(page.getByText('Financed principal', { exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Due date' })).toBeVisible();
  await page
    .locator('.card-b')
    .getByRole('button', { name: /Receipt/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: /Finance receipt/ })).toBeVisible();
  await expect(page.getByText('Applied to EMIs')).toBeVisible();
});

test('admin reverses a receipt and the EMI customer sees the correction', async ({ page }) => {
  await signIn(page, 'Builder admin');
  await openPage(page, 'finance', 'Finance', 'Finance');
  await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  const loan = page.getByRole('dialog', { name: /Finance customer|·/ }).first();
  await expect(page.getByRole('heading', { name: 'Payment ledger' })).toBeVisible();
  await page.getByRole('button', { name: 'Reverse', exact: true }).click();
  const reversal = page.getByRole('dialog', { name: 'Reverse finance receipt' });
  await reversal.getByLabel('Reason for reversal').fill('Duplicate bank entry in test');
  await reversal.getByRole('button', { name: 'Reverse receipt' }).click();
  await expect(page.getByText('Duplicate bank entry in test')).toBeVisible();
  await loan.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Open profile menu' }).click();
  await page.locator('.profile-role-switch select').selectOption('customer');
  await openPage(page, 'finance-portal', 'My EMIs', 'My EMIs');
  await expect(page.getByRole('button', { name: /Reversed/ })).toBeVisible();
  await page.getByRole('button', { name: /Reversed/ }).click();
  await expect(page.getByText('Duplicate bank entry in test')).toBeVisible();
});
