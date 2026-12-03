/**
 * Navigation responsiveness probe (production build, real Express, disposable MongoDB; Google stubbed like the other browser suites).
 * Measures client-side navigation hops for a Super Admin and one student course -> chapter flow:
 *   firstMs  = click until the route has changed (new page or its loading state is on screen)
 *   usableMs = click until no skeleton is left in <main> and no API request is in flight
 *   requests = /api/v1 requests the browser sent during the hop
 * Usage (from algora-backend): ALGORA_ROOT=/path/with/algora-backend+algora-frontend STUDENTS=200 node tests/browser/nav-measure.mjs
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';
const ROOT = path.resolve(process.env.ALGORA_ROOT ?? '..');
const STUDENTS = Number(process.env.STUDENTS ?? 200);
const REPEAT = Number(process.env.REPEAT ?? 3);
const FE = 'http://localhost:3000', BE = 'http://127.0.0.1:5100', ORIGIN = 'http://localhost:3000';
const children = [];
function start(cmd, args, cwd, env, ready) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(p);
    let out = '';
    const on = (d) => { out += d; if (out.includes(ready)) resolve(p); };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (c) => reject(new Error(`${cmd} exited ${c}: ${out.slice(-500)}`)));
    setTimeout(() => reject(new Error(`timeout starting ${cmd}: ${out.slice(-500)}`)), 150_000);
  });
}
const tok = (sub, email, name) => `tok|${sub}|${email}|${name}`;
let cookie = '', csrf = '';
async function api(method, p, body) {
  const headers = { origin: ORIGIN, 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie; if (csrf) headers['x-csrf-token'] = csrf;
  const r = await fetch(BE + '/api/v1' + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  if (json?.csrfToken) csrf = json.csrfToken;
  return { status: r.status, body: json };
}
const login = async (t) => { cookie = ''; csrf = ''; const r = await api('POST', '/auth/google', { idToken: t }); if (r.status !== 200) throw new Error('login ' + JSON.stringify(r.body)); };
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function persona(browser, token) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript((t) => {
    window.__t = t; window.__inflight = 0;
    const f = window.fetch.bind(window);
    window.fetch = (...a) => { window.__inflight++; return f(...a).finally(() => { window.__inflight--; }); };
    window.google = { accounts: { id: { initialize: (o) => { window.__cb = o.callback; },
      renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__cb({ credential: window.__t }); el.appendChild(b); } } } };
  }, token);
  const page = await ctx.newPage(); page.setDefaultTimeout(30_000);
  return { ctx, page };
}
const rows = [];
async function hop(page, name, action, { cold = false } = {}) {
  const samples = [];
  const reqs = [];
  const onReq = (r) => { if (r.url().includes('/api/v1/')) reqs.push(new URL(r.url()).pathname.replace(/[0-9a-f]{24}/g, ':id')); };
  page.on('request', onReq);
  await page.evaluate(() => {
    const n = (window.__nav = { t0: performance.now(), first: null, usable: null, path: location.pathname + location.search, cand: null });
    const check = () => {
      const now = performance.now() - n.t0;
      const changed = location.pathname + location.search !== n.path;
      if (n.first === null && changed) n.first = now;
      const ready = changed && !document.querySelector('main .animate-pulse[aria-hidden]') && window.__inflight === 0 && !!document.querySelector('main h1, main h2, main table, main ul');
      if (!ready) { n.cand = null; return; }
      if (n.cand === null) { n.cand = now; setTimeout(check, 200); return; }
      if (now - n.cand >= 190 && n.usable === null) n.usable = n.cand;
    };
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true, attributes: true });
    window.__check = check; setInterval(check, 50);
  });
  const t0 = Date.now();
  await action();
  try { await page.waitForFunction(() => window.__nav?.usable !== null && window.__nav?.usable !== undefined, null, { timeout: 30_000 }); }
  catch (e) {
    const diag = await page.evaluate(() => ({ path: location.pathname + location.search, nav: window.__nav, inflight: window.__inflight, skeleton: !!document.querySelector('main .animate-pulse[aria-hidden]'), main: document.querySelector('main')?.innerText.slice(0, 200) }));
    throw new Error(`${name} never became usable: ${JSON.stringify(diag)} requests=${reqs.join(',')}`);
  }
  const m = await page.evaluate(() => ({ first: window.__nav.first, usable: window.__nav.usable }));
  page.off('request', onReq);
  await page.waitForTimeout(150);
  rows.push({ flow: name, firstMs: Math.round(m.first ?? 0), usableMs: Math.round(m.usable), wallMs: Date.now() - t0, requests: reqs.length, apis: [...new Set(reqs)].join(' ') });
}
const click = (page, sel) => page.locator(sel).first().click();
await start('npx', ['tsx', 'tests/e2e-server.ts'], path.join(ROOT, 'algora-backend'), { E2E_NODE_ENV: 'development', LOG_IN_TESTS: '0' }, 'listening on :5100');
await start('npx', ['next', 'start', '-p', '3000'], path.join(ROOT, 'algora-frontend'), {}, 'Ready');
const browser = await chromium.launch();
try {
  // ---- seed
  await login(tok('sub-admin', 'admin@example.com', 'Ada Admin'));
  const college = (await api('POST', '/colleges', { name: 'Ace Engineering College', code: 'ACEEC' })).body;
  const course = (await api('POST', '/courses', { title: 'DSA Foundations' })).body;
  const chapters = [];
  for (const [i, t] of ['Arrays', 'Strings', 'Trees'].entries()) {
    const c = (await api('POST', `/courses/${course._id}/chapters`, { title: t })).body; chapters.push(c);
    for (let k = 0; k < 8; k++) await api('POST', `/chapters/${c._id}/problems`, { title: `${t} problem ${k + 1}`, url: `https://leetcode.com/problems/${t.toLowerCase()}-${k + 1}/`, difficulty: ['EASY', 'MEDIUM', 'HARD'][k % 3] });
  }
  await api('PATCH', `/courses/${course._id}`, { status: 'PUBLISHED' });
  const batch = (await api('POST', '/batches', { name: 'ACE Batch', status: 'ACTIVE', collegeId: college._id })).body;
  await api('POST', `/batches/${batch._id}/courses`, { courseId: course._id });
  await api('POST', `/batches/${batch._id}/chapter-access/bulk`, { courseId: course._id, all: true, isVisible: true });
  await api('PUT', `/batches/${batch._id}/courses/${course._id}/chapters/${chapters[0]._id}/feedback`, { enabled: true });
  const roll = (i) => `AB${String(i).padStart(8, '0')}`;
  for (let i = 0; i < STUDENTS; i++) {
    await login(tok(`sub-s${i}`, `s${i}@x.com`, `Student ${i}`));
    const r = await api('POST', '/auth/register/student', { idToken: tok(`sub-s${i}`, `s${i}@x.com`, `Student ${i}`), firstName: `Student`, lastName: `N${i}`, rollNumber: roll(i), collegeId: college._id, mobile: '9876543210', leetcodeUsername: `user_${i}`, leetcodeConsent: true });
    if (r.status !== 201) throw new Error('register ' + r.status + JSON.stringify(r.body));
  }
  await login(tok('sub-admin', 'admin@example.com', 'Ada Admin'));
  for (let i = 0; i < STUDENTS; i++) await api('POST', `/batches/${batch._id}/enrollments`, { rollNumber: roll(i) });
  console.error(`seeded ${STUDENTS} students`);
  // ---- admin
  const admin = await persona(browser, tok('sub-admin', 'admin@example.com', 'Ada Admin')); const a = admin.page;
  await a.goto(`${FE}/trainer/login`); await a.getByRole('button', { name: 'Mock Google sign-in' }).click(); await a.waitForURL('**/manage/dashboard');
  await a.locator('main h1').first().waitFor();
  for (let n = 0; n < REPEAT; n++) {
    if (n) await a.waitForTimeout(61_000); // stay under the 300 requests/min API limiter: this probe measures navigation, not throttling
    const sfx = REPEAT > 1 ? '' : '';
    await a.goto(`${FE}/manage/dashboard`); await a.locator('main h1').first().waitFor(); await a.waitForTimeout(800);
    await hop(a, `admin: Overview → Batches${sfx}`, () => click(a, 'nav[aria-label="Main"] a[href="/manage/batches"]'));
    await hop(a, 'admin: Batches → batch', () => click(a, `a[href="/manage/batches/${batch._id}"]`));
    for (const [label, seg] of [['Students', 'students'], ['Courses', 'courses'], ['Chapter Access', 'visibility'], ['Feedback', 'feedback'], ['Attendance', 'attendance'], ['Analytics', 'analytics']]) {
      await hop(a, `admin: batch tab → ${label}`, () => click(a, `nav[aria-label="Batch sections"] a[href$="/${seg}"]`));
    }
    await hop(a, 'admin: sidebar → Students (global)', () => click(a, 'nav[aria-label="Main"] a[href="/manage/students"]'));
    await hop(a, 'admin: sidebar → Analytics & Reports', () => click(a, 'nav[aria-label="Main"] a[href="/manage/analytics"]'));
    await hop(a, 'admin: sidebar → Integrations', () => click(a, 'nav[aria-label="Main"] a[href="/manage/integration"]'));
    await hop(a, 'admin: sidebar → Audit Logs', () => click(a, 'nav[aria-label="Main"] a[href="/manage/audit"]'));
  }
  // ---- student
  const st = await persona(browser, tok('sub-s0', 's0@x.com', 'Student 0')); const s = st.page;
  await s.goto(`${FE}/login`); await s.getByRole('button', { name: 'Mock Google sign-in' }).click(); await s.waitForURL('**/student/dashboard');
  await s.locator('main h1').first().waitFor();
  for (let n = 0; n < REPEAT; n++) {
    if (n) await s.waitForTimeout(20_000);
    await s.goto(`${FE}/student/dashboard`); await s.locator('main h1').first().waitFor(); await s.waitForTimeout(800);
    await hop(s, 'student: Home → My Learning', () => click(s, 'header nav[aria-label="Main"] a[href="/student/courses"]'));
    await hop(s, 'student: My Learning → course', () => click(s, 'main a[href^="/student/courses/"]'));
    await hop(s, 'student: course → chapter (feedback open)', () => click(s, 'main a[href^="/student/chapters/"]'));
  }
  // ---- collate (median over repeats)
  const byFlow = new Map();
  for (const r of rows) byFlow.set(r.flow, [...(byFlow.get(r.flow) ?? []), r]);
  const table = [...byFlow].map(([flow, rs]) => ({ flow, firstMs: median(rs.map((r) => r.firstMs)), usableMs: median(rs.map((r) => r.usableMs)), requests: median(rs.map((r) => r.requests)), apis: rs[0].apis }));
  console.log('NAV_MEASURE ' + JSON.stringify({ root: ROOT, students: STUDENTS, repeat: REPEAT, table }, null, 1));
} catch (e) {
  console.error('MEASURE FAILED', e); process.exitCode = 1;
} finally {
  await browser.close(); for (const p of children) p.kill();
  process.exit(process.exitCode ?? 0);
}
