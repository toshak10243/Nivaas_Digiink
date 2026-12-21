import { test, expect } from '@playwright/test';

async function login(page) {
  await page.goto('/');
  await page.getByRole('button', { name: /^Builder admin\b/ }).click();
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
}

test('dashboard uses the selected period and invalid ranges keep controls usable', async ({
  page,
}) => {
  await login(page);
  await page.getByLabel('Month', { exact: true }).fill('2025-02');
  await expect(page.locator('.dashboard-period')).toHaveText('February 2025');
  await expect(page.locator('.admin-kpi-value').first()).toHaveText('₹0');
  await page.getByLabel('From', { exact: true }).fill('2025-03-20');
  await page.getByLabel('To', { exact: true }).fill('2025-03-01');
  await expect(page.getByRole('alert')).toContainText('From date must be on or before To date');
  await expect(page.locator('.dashboard-period')).toHaveText('February 2025');
  await page.getByLabel('To', { exact: true }).fill('2025-03-25');
  await expect(page.locator('.dashboard-period')).toHaveText('20 Mar 2025 – 25 Mar 2025');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset to This Month' }).click();
  await expect(page.getByLabel('From', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('To', { exact: true })).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('dashboard starts in the Indian business month at the UTC month boundary', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2027-01-31T19:30:00Z'));
  await login(page);
  await expect(page.getByLabel('Month', { exact: true })).toHaveValue('2027-02');
  await expect(page.locator('.dashboard-period')).toHaveText('February 2027');
});
