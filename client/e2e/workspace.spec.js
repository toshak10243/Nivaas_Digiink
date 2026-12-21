import { test, expect } from '@playwright/test';

const roleRoutes = [
  [
    'Builder admin',
    'admin',
    [
      'dashboard',
      'projects',
      'inventory',
      'leads',
      'visits',
      'chats',
      'bookings',
      'portal',
      'earnings',
      'team',
      'hr',
      'leave',
      'finance',
      'tickets',
      'reports',
      'settings',
    ],
  ],
  [
    'Sales agent',
    'sales',
    [
      'dashboard',
      'inventory',
      'leads',
      'visits',
      'chats',
      'bookings',
      'portal',
      'earnings',
      'leave',
      'tickets',
    ],
  ],
  [
    'Channel partner',
    'broker',
    ['dashboard', 'projects', 'inventory', 'leads', 'visits', 'bookings', 'earnings', 'leave'],
  ],
  ['Maintenance team', 'maintenance', ['tickets', 'leave', 'dashboard']],
  ['Home owner', 'customer', ['portal', 'finance-portal', 'tickets']],
];

for (const [label, role, routes] of roleRoutes) {
  test(`${role} modules render in light and black themes without page overflow`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: new RegExp(`^${label}\\b`) }).click();
    await expect(page.locator('.shell')).toHaveAttribute('data-role', role);
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark')
        await page.locator('.topbar').getByRole('button', { name: 'Switch to dark mode' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const route of routes) {
        await page.evaluate((route) => (location.hash = `#/${route}`), route);
        await expect(page.locator('.content')).toHaveAttribute('data-route', route);
        await expect(page.locator('.content .loading')).toHaveCount(0);
        await expect(page.locator('.content .load-error')).toHaveCount(0);
        await expect(page.locator('.content')).not.toBeEmpty();
        const state = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > innerWidth,
          background: getComputedStyle(document.body).backgroundColor,
          font: getComputedStyle(document.body).fontFamily,
          oversizedIcons: [...document.querySelectorAll('.content svg[aria-hidden="true"]')].filter(
            (icon) => {
              const box = icon.getBoundingClientRect();
              return box.width > 100 || box.height > 100;
            },
          ).length,
        }));
        expect(state.overflow, `${role}/${route}/${theme}: document overflow`).toBe(false);
        expect(state.font).toContain('Plus Jakarta Sans');
        expect(state.oversizedIcons, `${role}/${route}: oversized interface icon`).toBe(0);
        if (theme === 'dark') expect(state.background).toBe('rgb(0, 0, 0)');
        if (route === 'dashboard' && role === 'admin')
          await page.screenshot({ path: testInfo.outputPath(`dashboard-${theme}.png`) });
      }
    }
    expect(pageErrors).toEqual([]);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
}

test('failed initial requests offer a working retry', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Builder admin\b/ }).click();
  await expect(page.locator('.shell')).toHaveAttribute('data-role', 'admin');
  await page.evaluate(async () => {
    const { api } = await import('/src/api/index.js');
    const original = api.get;
    window.failBookings = true;
    api.get = (path) =>
      path === '/api/bookings' && window.failBookings
        ? Promise.reject(new Error('Connection interrupted for test'))
        : original(path);
    location.hash = '#/bookings';
  });
  const error = page.getByRole('alert').filter({ hasText: 'Connection interrupted for test' });
  await expect(error).toBeVisible();
  await page.evaluate(() => (window.failBookings = false));
  await error.getByRole('button', { name: 'Try again' }).click();
  await expect(error).toHaveCount(0);
  await expect(page.locator('.content table')).toBeVisible();
});

test('integration settings and the Meta inbox show complete empty states', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: /^Builder admin\b/ }).click();
  await expect(page.locator('.shell')).toHaveAttribute('data-role', 'admin');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByRole('button', { name: 'LeadSathi & WhatsApp', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Facebook & Instagram Lead Ads' })).toBeVisible();
  await expect(
    page.getByText('Connect Facebook Page / Instagram account', { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => (location.hash = '#/chats'));
  await page.getByRole('button', { name: 'Messenger & Instagram', exact: true }).click();
  await expect(page.getByText('No Meta messages yet', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('platform console supports both themes and mobile navigation with real empty metrics', async ({
  page,
}) => {
  test.setTimeout(60000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() =>
    sessionStorage.setItem('nivaas_superadmin_token', 'ui-test-fixture'),
  );
  await page.route('**/api/superadmin/**', async (route) => {
    const endpoint = new URL(route.request().url()).pathname.split('/').pop();
    const data = {
      metrics: {
        totalRevenue: 0,
        tenants: { total_tenants: 0, active_tenants: 0, expired_tenants: 0 },
        pendingPaymentsCount: 0,
      },
      tenants: { tenants: [] },
      payments: { payments: [] },
      plans: { plans: [] },
      settings: { settings: {} },
    };
    await route.fulfill({ json: data[endpoint] || {} });
  });
  await page.goto('/superadmin');
  await expect(page.locator('.nc-wrap')).toBeVisible();
  await expect(
    page.getByText('No approved collections in this period.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('₹1.95 L', { exact: true })).toHaveCount(0);
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark')
      await page.locator('.nc-topbar').getByRole('button', { name: 'Switch to dark mode' }).click();
    for (const [label, route] of [
      ['Dashboard', 'dashboard'],
      ['Clients', 'clients'],
      ['Payments', 'payments'],
      ['Plans', 'plans'],
      ['Settings', 'settings'],
    ]) {
      const toggle = page.getByRole('button', { name: 'Open platform navigation' });
      if (await toggle.isVisible()) await toggle.click();
      await page
        .getByRole('navigation', { name: 'Platform' })
        .getByRole('button', { name: new RegExp(`^${label}`) })
        .click();
      await expect(page.locator('.nc-content')).toHaveAttribute('data-route', route);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        `${theme}/${route}`,
      ).toBe(false);
    }
  }
  expect(errors).toEqual([]);
});

test('a slow older request cannot replace the newly selected record', async ({ page }) => {
  await page.goto('/e2e/fixtures/use-load.html');
  await expect.poll(() => page.evaluate(() => Boolean(window.resolveRequests.first))).toBe(true);
  await page.getByRole('button', { name: 'Select second record' }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.resolveRequests.second))).toBe(true);
  await page.evaluate(() => window.resolveRequests.second('New record'));
  await expect(page.getByLabel('Current record')).toHaveText('New record');
  await page.evaluate(async () => {
    window.resolveRequests.first('Old record');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page.getByLabel('Current record')).toHaveText('New record');
});
