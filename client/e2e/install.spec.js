import { test, expect } from '@playwright/test';

async function openInstall(page, testInfo) {
  await page.goto('/');
  await page.getByRole('button', { name: /^Builder admin\b/ }).click();
  await expect(page.locator('.shell')).toHaveAttribute('data-role', 'admin');
  if (testInfo.project.name.includes('mobile')) {
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Download app', exact: true }).click();
}

test('sidebar offers install help and invokes a supported browser prompt', async ({
  page,
}, testInfo) => {
  await openInstall(page, testInfo);
  const dialog = page.getByRole('dialog', { name: 'Install Nivaas', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('internet connection is required');
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = async () => {
      window.installInvoked = true;
    };
    event.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(event);
  });
  await dialog.getByRole('button', { name: 'Install Nivaas', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.installInvoked)).toBe(true);
  await expect(dialog).not.toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(page.getByRole('button', { name: 'App installed', exact: true })).toBeVisible();
});

test('iPhone install instructions fit the screen without promising a native prompt', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'userAgent', {
      get: () =>
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
    }),
  );
  await openInstall(page, testInfo);
  const dialog = page.getByRole('dialog', { name: 'Install Nivaas', exact: true });
  await expect(dialog).toContainText('Add to Home Screen');
  await expect(dialog.getByRole('button', { name: 'Install Nivaas', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});
