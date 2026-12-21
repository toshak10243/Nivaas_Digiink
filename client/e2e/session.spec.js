import { test, expect } from '@playwright/test';

async function setup(page) {
  await page.route('**/auth/login', (route) =>
    route.fulfill({
      json: {
        token: 'access-test',
        refreshToken: 'refresh-test',
        user: { name: 'Test user' },
      },
    }),
  );
  await page.goto('/e2e/fixtures/api-session.html');
  await page.waitForFunction(() => Boolean(window.sessionApi));
  await page.evaluate(() => window.sessionApi.login('user@example.test', 'test-password'));
}

test('a late refresh response cannot sign a logged-out user back in', async ({ page }) => {
  await setup(page);
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/api/session-record', (route) =>
    route.fulfill(
      route.request().headers().authorization === 'Bearer late-access'
        ? { json: { name: 'Old session data' } }
        : { status: 401, json: { error: 'Expired' } },
    ),
  );
  await page.route('**/auth/refresh', async (route) => {
    release(route);
  });
  await page.evaluate(() => {
    window.requestDone = window.sessionApi
      .get('/api/session-record')
      .catch((error) => error.message);
  });
  const route = await waiting;
  await page.evaluate(() => window.sessionApi.logout());
  await route.fulfill({ json: { token: 'late-access', refreshToken: 'late-refresh' } });
  await page.evaluate(() => window.requestDone);
  expect(await page.evaluate(() => window.sessionApi.isLoggedIn())).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('nv_token'))).toBeNull();
});

test('an old request cannot expire a newly logged-in session', async ({ page }) => {
  await setup(page);
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/api/session-record', (route) => {
    release(route);
  });
  await page.route('**/auth/refresh', (route) =>
    route.fulfill({ status: 401, json: { error: 'Expired' } }),
  );
  await page.evaluate(() => {
    window.requestDone = window.sessionApi
      .get('/api/session-record')
      .catch((error) => error.message);
  });
  const route = await waiting;
  await page.evaluate(async () => {
    window.sessionApi.logout();
    await window.sessionApi.login('another@example.test', 'test-password');
  });
  await route.fulfill({ status: 401, json: { error: 'Expired old request' } });
  await page.evaluate(() => window.requestDone);
  expect(await page.evaluate(() => window.sessionApi.isLoggedIn())).toBe(true);
  expect(await page.evaluate(() => window.expiredEvents)).toBe(0);
});

test('a temporary refresh outage preserves the session for retry', async ({ page }) => {
  await setup(page);
  await page.route('**/api/session-record', (route) =>
    route.fulfill({ status: 401, json: { error: 'Expired' } }),
  );
  await page.route('**/auth/refresh', (route) =>
    route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } }),
  );
  const error = await page.evaluate(() =>
    window.sessionApi.get('/api/session-record').catch((error) => error.message),
  );
  expect(error).toBeTruthy();
  expect(await page.evaluate(() => window.sessionApi.isLoggedIn())).toBe(true);
  expect(await page.evaluate(() => window.expiredEvents)).toBe(0);
});

test('concurrent expired requests share one refresh and retry successfully', async ({ page }) => {
  await setup(page);
  let refreshes = 0;
  await page.route('**/api/session-record*', (route) =>
    route.fulfill(
      route.request().headers().authorization === 'Bearer renewed-access'
        ? { json: { ok: true } }
        : { status: 401, json: { error: 'Expired' } },
    ),
  );
  await page.route('**/auth/refresh', async (route) => {
    refreshes++;
    await route.fulfill({ json: { token: 'renewed-access', refreshToken: 'renewed-refresh' } });
  });
  const result = await page.evaluate(() =>
    Promise.all([
      window.sessionApi.get('/api/session-record?a'),
      window.sessionApi.get('/api/session-record?b'),
    ]),
  );
  expect(result).toEqual([{ ok: true }, { ok: true }]);
  expect(refreshes).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('nv_token'))).toBe('renewed-access');
});

test('a rejected refresh expires the session once', async ({ page }) => {
  await setup(page);
  await page.route('**/api/session-record', (route) =>
    route.fulfill({ status: 401, json: { error: 'Expired' } }),
  );
  await page.route('**/auth/refresh', (route) =>
    route.fulfill({ status: 401, json: { error: 'Expired' } }),
  );
  await page.evaluate(() => window.sessionApi.get('/api/session-record').catch(() => null));
  expect(await page.evaluate(() => window.sessionApi.isLoggedIn())).toBe(false);
  expect(await page.evaluate(() => window.expiredEvents)).toBe(1);
});

test('a successful response from a logged-out session is discarded', async ({ page }) => {
  await setup(page);
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/api/session-record', (route) => {
    release(route);
  });
  await page.evaluate(() => {
    window.requestDone = window.sessionApi
      .get('/api/session-record')
      .catch((error) => ({ error: error.message }));
  });
  const route = await waiting;
  await page.evaluate(() => window.sessionApi.logout());
  await route.fulfill({ json: { privateRecord: 'old session record' } });
  expect(await page.evaluate(() => window.requestDone)).toEqual({
    error: 'Session changed. Please try again.',
  });
});
