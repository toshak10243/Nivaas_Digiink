import { spawn } from 'node:child_process';
import { createServer } from 'vite';

// Keep Vite in this process so Windows can close it cleanly after Playwright exits.
const server = await createServer({
  mode: 'demo',
  cacheDir: 'node_modules/.vite-e2e',
  server: { host: '127.0.0.1', port: 5188, strictPort: true },
});
let exitCode = 1;
try {
  await server.listen();
  exitCode = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['node_modules/playwright/cli.js', 'test', ...process.argv.slice(2)],
      { stdio: 'inherit', shell: false },
    );
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} finally {
  await server.close();
}
process.exitCode = exitCode;
