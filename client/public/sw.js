// Deliberately do not cache authenticated pages, API responses, or customer files.
// Offline access shows a neutral page rather than stale or another user's CRM data.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Nivaas — Offline</title><style>body{font:16px system-ui;margin:0;min-height:100vh;display:grid;place-items:center;background:light-dark(#f5f6fb,#000);color:light-dark(#17234c,#eee)}main{max-width:380px;padding:32px}button{font:inherit;padding:12px 20px;background:#ed7626;border:0;border-radius:10px;cursor:pointer}</style><main><h1>You’re offline</h1><p>Reconnect to the internet to access your Nivaas workspace. Your CRM data requires a connection.</p><button onclick="location.reload()">Try again</button></main></html>',
          {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          },
        ),
    ),
  );
});
