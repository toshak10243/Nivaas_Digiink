import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from '@playwright/test';

// Run after the production build: test the actual manifest, icons and worker.
const server = await preview({ preview: { host: '127.0.0.1', port: 5193, strictPort: true } });
const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:5193/');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const manifest = await (
    await page.request.get('http://127.0.0.1:5193/manifest.webmanifest')
  ).json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  for (const icon of manifest.icons) {
    const size = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, icon.src);
    assert.equal(size, icon.sizes);
  }
  await context.setOffline(true);
  await page.reload();
  assert.equal(await page.locator('h1').textContent(), 'You’re offline');
  assert.equal(await page.evaluate(async () => (await caches.keys()).length), 0);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('#root');
  console.log(
    'PWA production checks passed: manifest, icons, worker, offline fallback and reconnect.',
  );
  await context.close();
} finally {
  await browser.close();
  await new Promise((resolve, reject) =>
    server.httpServer.close((error) => (error ? reject(error) : resolve())),
  );
}
