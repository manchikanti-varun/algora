/**
 * PERFORMANCE HARNESS ONLY. Browser timings of the student flows against a throw-away database with a simulated database
 * round trip (BENCH_RTT_MS, default 70). Real Chromium, the production Next.js build, one real API replica. Google is stubbed.
 *
 * The frontend must be built first with BACKEND_URL=http://127.0.0.1:5100 and NEXT_PUBLIC_GOOGLE_CLIENT_ID=e2e-test-client.
 * ALGORA_ROOT=/dir/containing/algora-backend+algora-frontend node tests/perf/browser.mjs   (run from that algora-backend)
 *   BENCH_LABEL=before|after   BENCH_ROUNDS=10 (students measured per flow)   BENCH_BACKGROUND=1 (steady API traffic from 100 other students)
 *
 * Reported per flow: click until the page content is visible, in ms (p50 / p95 / max over the rounds), and the number of /api/v1
 * requests the browser sent.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
const ROOT = path.resolve(process.env.ALGORA_ROOT ?? '..');
const LABEL = process.env.BENCH_LABEL ?? 'browser';
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 10);
const RTT = Number(process.env.BENCH_RTT_MS ?? 70);
const STUDENTS = Number(process.env.BENCH_STUDENTS ?? 300);
const FE = 'http://localhost:3000';
const BE = 'http://127.0.0.1:5100';
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
process.on('exit', () => children.forEach((c) => c.kill('SIGTERM')));
function spawnReady(cmd, args, cwd, env, ready, name) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(p);
    let out = '';
    const on = (d) => { out += d; const m = out.match(ready); if (m) resolve({ p, m }); };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (c) => reject(new Error(`${name} exited ${c}: ${out.slice(-500)}`)));
    setTimeout(() => reject(new Error(`timeout starting ${name}: ${out.slice(-500)}`)), 240_000);
  });
}
const backend = path.join(ROOT, 'algora-backend'); const frontend = path.join(ROOT, 'algora-frontend');
const db = await spawnReady('npx', ['tsx', 'tests/perf/bench-db.ts'], backend, { BENCH_RTT_MS: String(RTT), BENCH_STUDENTS: String(STUDENTS) }, /BENCH_READY direct=\S+ uri=(\S+) counts/, 'db');
const URI = db.m[1];
const server = spawn('npx', ['tsx', 'tests/perf/bench-server.ts'], { cwd: backend, env: { ...process.env, PORT: '5100', MONGODB_URI: URI }, stdio: 'ignore' });
children.push(server);
for (let i = 0; i < 480; i++) { if (await fetch(`${BE}/ready`).then((r) => r.json()).then((j) => j.ready, () => false)) break; await sleep(500); }
await spawnReady('npx', ['next', 'start', '-p', '3000'], frontend, {}, /Ready/, 'next');
await sleep(500);
const tok = (i) => `tok|s${i}|s${i}@bench.test|Student ${i}`;
async function persona(browser, i) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript((t) => {
    window.__idToken = t;
    window.google = { accounts: { id: {
      initialize: (o) => { window.__gisCb = o.callback; },
      renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__gisCb({ credential: window.__idToken }); el.appendChild(b); },
      prompt: () => {}, cancel: () => {}, disableAutoSelect: () => {},
    } } };
  }, tok(i));
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const api = { n: 0 };
  page.on('request', (r) => { if (r.url().includes('/api/v1/')) api.n++; });
  page.on('requestfinished', (r) => {
    if (!r.url().includes('/api/v1/')) return;
    const key = `${r.method()} ${new URL(r.url()).pathname.replace('/api/v1', '').replace(/[0-9a-f]{24}/g, ':id')}`;
    (apiTimes[key] ??= []).push(r.timing().responseEnd);
  });
  return { ctx, page, api };
}
const results = {};
const apiTimes = {};
const add = (flow, ms, requests) => { const r = (results[flow] ??= { ms: [], requests: [] }); r.ms.push(ms); if (requests != null) r.requests.push(requests); };
async function timed(flow, p, act, until) {
  const before = p.api.n; const t = Date.now();
  await act(); await until();
  add(flow, Date.now() - t, p.api.n - before);
}
// Optional steady background traffic from other students (API only), to measure under load.
let stopBackground = () => {};
if (process.env.BENCH_BACKGROUND === '1') {
  let live = true; stopBackground = () => { live = false; };
  const sessions = await Promise.all(Array.from({ length: 100 }, async (_, k) => {
    const i = 150 + k;
    const r = await fetch(`${BE}/api/v1/auth/google`, { method: 'POST', headers: { origin: FE, 'content-type': 'application/json' }, body: JSON.stringify({ idToken: tok(i) }) });
    const j = await r.json(); return { cookie: r.headers.get('set-cookie').split(';')[0], bc: null, csrf: j.csrfToken };
  }));
  for (const s of sessions) void (async () => {
    const d = await (await fetch(`${BE}/api/v1/student/dashboard`, { headers: { cookie: s.cookie } })).json(); s.bc = d.selected.batchCourseId; s.ch = d.chapters[0].chapterId;
    while (live) {
      for (const p of ['/student/dashboard', '/student/courses', `/student/chapters/${s.ch}?batchCourseId=${s.bc}`, `/student/leaderboard?batchCourseId=${s.bc}`, '/student/attendance']) {
        if (!live) return; await fetch(`${BE}/api/v1${p}`, { headers: { cookie: s.cookie } }).catch(() => {}); await sleep(2000 + Math.random() * 4000);
      }
    }
  })();
  await sleep(3000);
}
const browser = await chromium.launch();
const clickNav = (page, name) => page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name, exact: true }).click();
for (let round = 0; round < ROUNDS; round++) {
  const student = round * 7 + 3; // spread across both batches
  const p = await persona(browser, student);
  const { page } = p;
  try {
    await page.goto(`${FE}/student/login`);
    await page.getByRole('button', { name: 'Mock Google sign-in' }).waitFor();
    await timed('Sign in -> dashboard visible', p, () => page.getByRole('button', { name: 'Mock Google sign-in' }).click(),
      () => page.getByText('Solved problems').first().waitFor());
    // Secondary data of the dashboard: the rank (and the practice card) fill in after the page content.
    const t0 = Date.now();
    await page.getByText(/^(#\d+|Unranked)$/).first().waitFor();
    add('Dashboard: batch rank filled in (after sign in)', Date.now() - t0 + (results['Sign in -> dashboard visible'].ms.at(-1) ?? 0));
    await sleep(300);
    await timed('Open My Learning', p, () => clickNav(page, 'My Learning'), () => page.getByRole('link', { name: /Java & DSA/ }).first().waitFor());
    await timed('Open a course', p, () => page.getByRole('link', { name: /Java & DSA/ }).first().click(), () => page.getByRole('link', { name: /Chapter 1/ }).first().waitFor());
    await timed('Open a chapter', p, () => page.getByRole('link', { name: /Chapter 1/ }).first().click(), () => page.getByText('Problem 0.0').first().waitFor());
    await timed('Open Leaderboard', p, () => clickNav(page, 'Leaderboard'), () => page.getByText(/Your position: #/).first().waitFor());
    await timed('Open Attendance', p, () => clickNav(page, 'Attendance'), () => page.getByText('Overall attendance').first().waitFor());
    await timed('Back to Home (dashboard)', p, () => clickNav(page, 'Home'), () => page.getByText('Solved problems').first().waitFor());
    await page.getByText(/^(#\d+|Unranked)$/).first().waitFor();
    // Attendance QR from the account menu.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await timed('Open Attendance QR', p, () => page.getByRole('menuitem', { name: 'Attendance QR' }).click(), () => page.getByRole('img', { name: /Attendance QR code for roll number/ }).waitFor());
    await page.keyboard.press('Escape');
    // Update progress: immediate feedback (button state) and confirmation (the queued toast).
    const update = page.getByRole('button', { name: /^Update progress$/ }).first();
    if (await update.count()) {
      const b = p.api.n; const t = Date.now();
      await page.evaluate(() => {
        window.__trace = { click: null, fetchDone: null, shown: null };
        const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (String(a[0]).includes('request-sync')) { const c = r.clone(); c.text().then(() => { window.__trace.fetchDone = performance.now(); }); } return r; };
        new MutationObserver(() => { if (!window.__trace.shown && /Update queued\./.test(document.body.innerText)) window.__trace.shown = performance.now(); }).observe(document.body, { childList: true, subtree: true, characterData: true });
        document.addEventListener('click', () => { window.__trace.click ??= performance.now(); }, { capture: true, once: true });
      });
      const responded = page.waitForResponse((r) => r.url().includes('/leetcode/request-sync')).then(() => Date.now() - t);
      await update.click();
      await page.getByRole('button', { name: /Queueing update|Update queued|Updating progress/ }).first().waitFor();
      add('Update progress: button shows it is working', Date.now() - t, null);
      await page.getByText(/Update queued|An update is already queued/).first().waitFor();
      add('Update progress: confirmation (Playwright poll, +~400 ms artifact)', Date.now() - t, p.api.n - b);
      add('Update progress: server answered (from click)', await responded, null);
      const tr = await page.evaluate(() => window.__trace);
      add('Update progress: in-page click -> response body read', tr.fetchDone - tr.click, null);
      add('Update progress: confirmation shown (measured in the page)', tr.shown - tr.click, null);
    }
  } catch (e) { console.log(`round ${round} failed at: ${String(e.stack).split("\n").slice(0,4).join(" | ")}`); await page.screenshot({ path: `/tmp/browser-fail-${round}.png` }); }
  await p.ctx.close();
}
stopBackground();
await browser.close();
const out = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { n: v.ms.length, p50: pct(v.ms, 50), p95: pct(v.ms, 95), max: Math.max(...v.ms), requests: v.requests.length ? pct(v.requests, 50) : null }]));
fs.writeFileSync(`/tmp/algora-browser-${LABEL}.json`, JSON.stringify(out, null, 2));
console.log(`\n=== browser ${LABEL}: ${ROUNDS} students, rtt ${RTT} ms${process.env.BENCH_BACKGROUND === '1' ? ', with 100 other students active' : ''} ===`);
console.log('flow'.padEnd(52), 'n'.padStart(3), 'p50 ms'.padStart(8), 'p95 ms'.padStart(8), 'max ms'.padStart(8), 'api req'.padStart(8));
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(52), String(v.n).padStart(3), String(v.p50).padStart(8), String(v.p95).padStart(8), String(v.max).padStart(8), String(v.requests ?? '').padStart(8));
console.log('\nAPI requests as the browser saw them (ms from request start to last byte, through the Next.js proxy):');
for (const [k, v] of Object.entries(apiTimes).sort()) console.log(' ', k.padEnd(40), `n=${v.length}`.padEnd(6), `p50 ${Math.round(pct(v, 50))}`.padEnd(10), `p95 ${Math.round(pct(v, 95))}`);
process.exit(0);
