/**
 * One active session per account, in a real browser (production build, real Express, disposable MongoDB, Google stubbed).
 * Each Playwright browser context is a separate browser (its own cookies); pages in one context are tabs of that browser.
 * Usage (from algora-backend, with a built frontend): node tests/browser/single-session.mjs
 */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const FE = 'http://localhost:3000';
const MESSAGE = 'You were signed out because your account was signed in on another browser or device.';
const children = [];
process.on('exit', () => children.forEach((c) => c.kill('SIGTERM')));
const start = (cmd, args, cwd, env, ready) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(p);
  let out = ''; const on = (d) => { out += d; if (out.includes(ready)) resolve(p); };
  p.stdout.on('data', on); p.stderr.on('data', on);
  p.on('exit', (c) => reject(new Error(`${cmd} exited ${c}: ${out.slice(-500)}`)));
  setTimeout(() => reject(new Error(`timeout starting ${cmd}: ${out.slice(-500)}`)), 150_000);
});
const results = []; let failed = 0;
const step = async (name, fn) => { const t = Date.now(); try { await fn(); results.push(`PASS  ${name} (${Date.now() - t} ms)`); } catch (e) { failed++; results.push(`FAIL  ${name}: ${String(e.message).split('\n').slice(0, 3).join(' | ')}`); } };
const assert = (c, m) => { if (!c) throw new Error(m); };
await start('npx', ['tsx', 'tests/e2e-server.ts'], '.', { E2E_NODE_ENV: 'test', E2E_FRONTEND_URL: FE, LOG_IN_TESTS: '1' }, 'listening on :5100');
await start('npx', ['next', 'start', '-p', '3000'], '../algora-frontend', {}, 'Ready');
const browser = await chromium.launch();
async function newBrowser(token) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((t) => { window.google = { accounts: { id: { initialize: (o) => { window.__cb = o.callback; }, renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__cb({ credential: t }); el.appendChild(b); }, prompt() {}, cancel() {}, disableAutoSelect() {} } } }; }, token);
  return ctx;
}
async function signIn(page, portal) {
  await page.goto(`${FE}/${portal}/login`);
  await page.getByRole('button', { name: 'Mock Google sign-in' }).click();
  await page.waitForURL(`**/${portal}/dashboard`);
}
const call = (page, method = 'GET', path = '/api/v1/auth/me', csrf) => page.evaluate(async ([m, p, c]) => {
  const r = await fetch(p, { method: m, headers: { 'content-type': 'application/json', ...(c ? { 'x-csrf-token': c } : {}) }, body: m === 'GET' ? undefined : '{}' });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, code: body?.error?.code ?? null };
}, [method, path, csrf]);
const ADMIN = 'tok|sub-admin|admin@example.com|Ada Admin';
// The Super Admin is the account used: it needs no setup. The backend suite runs the same rules for students and trainers.
const a = await newBrowser(ADMIN);
const a1 = await a.newPage(); const a2 = await a.newPage();
let oldCsrf = '';
await step('Two tabs in one browser stay signed in (they share one session)', async () => {
  await signIn(a1, 'admin');
  await a2.goto(`${FE}/admin/students`);
  await a2.getByRole('heading', { name: 'Students' }).waitFor();
  const [r1, r2] = [await call(a1), await call(a2)];
  assert(r1.status === 200 && r2.status === 200, `tabs: ${r1.status} ${r2.status}`);
  oldCsrf = (await a1.evaluate(async () => (await (await fetch('/api/v1/auth/me')).json()).csrfToken));
});
const b = await newBrowser(ADMIN);
const b1 = await b.newPage();
await step('A second browser signs in and takes over', async () => {
  await signIn(b1, 'admin');
  assert((await call(b1)).status === 200, 'second browser not signed in');
});
await step('The first browser can no longer call protected APIs (reads and writes get 401 SESSION_REPLACED)', async () => {
  const read = await call(a1, 'GET', '/api/v1/batches');
  assert(read.status === 401 && read.code === 'SESSION_REPLACED', `read ${read.status} ${read.code}`);
  const write = await call(a1, 'POST', '/api/v1/colleges', oldCsrf);
  assert(write.status === 401 && write.code === 'SESSION_REPLACED', `write ${write.status} ${write.code}`);
});
await step('An idle tab that comes back into focus updates by itself: both tabs move to the sign-in page with the reason', async () => {
  await a2.waitForTimeout(10_500); // the focus recheck runs at most every 10 seconds
  await a2.bringToFront();
  await a2.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
  await a2.waitForURL(/\/admin\/login\?replaced=1&next=%2Fadmin%2Fstudents$/);
  await a2.getByText(MESSAGE).waitFor();
  // The other tab of the same browser is told at once (no click needed).
  await a1.waitForURL(/\/admin\/login\?replaced=1/);
  await a1.getByText(MESSAGE).waitFor();
});
await step('The first browser cannot refresh its session: a reload stays signed out with the same reason', async () => {
  await a1.goto(`${FE}/admin/dashboard`);
  await a1.waitForURL(/\/admin\/login\?replaced=1/);
  await a1.getByText(MESSAGE).waitFor();
  const me = await call(a1);
  assert(me.status === 401 && me.code === 'SESSION_REPLACED', `me ${me.status} ${me.code}`);
});
await step("The first browser's sign-out does not affect the new session", async () => {
  const out = await call(a1, 'POST', '/api/v1/auth/logout', oldCsrf);
  assert(out.status === 204, `logout ${out.status}`);
  assert((await call(b1)).status === 200, 'the new session was ended by the old browser');
  await b1.reload();
  await b1.getByRole('heading', { name: 'Overview' }).waitFor();
});
await step('The first browser signs in again and takes the session back; the second browser is then signed out', async () => {
  await signIn(a1, 'admin');
  const bMe = await call(b1);
  assert(bMe.status === 401 && bMe.code === 'SESSION_REPLACED', `second browser ${bMe.status} ${bMe.code}`);
  await b1.goto(`${FE}/admin/batches`);
  await b1.waitForURL(/\/admin\/login\?replaced=1&next=%2Fadmin%2Fbatches$/);
  await b1.getByText(MESSAGE).waitFor();
});
console.log(results.join('\n')); console.log(`${results.length - failed} passed, ${failed} failed`);
await browser.close(); process.exit(failed ? 1 : 0);
