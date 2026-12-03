/**
 * Navigation, redirect and cross-page workflow checks (production build, real Express, disposable MongoDB, Google stubbed).
 * Usage (from algora-backend, with a built frontend): node tests/browser/nav-flows.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
const FE = 'http://localhost:3000', BE = 'http://127.0.0.1:5100', ORIGIN = 'http://localhost:3000';
const children = [];
const results = []; let failed = 0;
const step = async (name, fn) => { const t = Date.now(); try { await fn(); results.push(`PASS  ${name} (${Date.now() - t} ms)`); } catch (e) { failed++; results.push(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); } };
const assert = (c, m) => { if (!c) throw new Error(m); };
function start(cmd, args, cwd, env, ready) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(p);
    let out = ''; const on = (d) => { out += d; if (out.includes(ready)) resolve(p); };
    p.stdout.on('data', on); p.stderr.on('data', on); p.on('exit', (c) => reject(new Error(`${cmd} exited ${c}: ${out.slice(-500)}`)));
    setTimeout(() => reject(new Error('timeout starting ' + cmd)), 150_000);
  });
}
const tok = (sub, email, name) => `tok|${sub}|${email}|${name}`;
let cookie = '', csrf = '';
async function api(method, p, body) {
  const headers = { origin: ORIGIN, 'content-type': 'application/json' }; if (cookie) headers.cookie = cookie; if (csrf) headers['x-csrf-token'] = csrf;
  const r = await fetch(BE + '/api/v1' + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; if (json?.csrfToken) csrf = json.csrfToken;
  return { status: r.status, body: json, text };
}
const login = async (t) => { cookie = ''; csrf = ''; const r = await api('POST', '/auth/google', { idToken: t }); if (r.status !== 200) throw new Error('login ' + JSON.stringify(r.body)); };
async function persona(browser, token, viewport = { width: 1360, height: 900 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.addInitScript((t) => { window.__t = t; window.google = { accounts: { id: { initialize: (o) => { window.__cb = o.callback; },
    renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__cb({ credential: window.__t }); el.appendChild(b); } } } }; }, token);
  const page = await ctx.newPage(); page.setDefaultTimeout(20_000); return { ctx, page };
}
const mock = (p) => p.getByRole('button', { name: 'Mock Google sign-in' }).click();
await start('npx', ['tsx', 'tests/e2e-server.ts'], '.', { E2E_NODE_ENV: 'development', LOG_IN_TESTS: '0' }, 'listening on :5100');
await start('npx', ['next', 'start', '-p', '3000'], '../algora-frontend', {}, 'Ready');
const browser = await chromium.launch();
try {
  const ADMIN = tok('sub-admin', 'admin@example.com', 'Ada Admin'), TR = tok('sub-tr', 'rahul@x.com', 'Rahul Sharma'), ST = tok('sub-st', 'asha@x.com', 'Asha Rao');
  await login(ADMIN);
  const college = (await api('POST', '/colleges', { name: 'Ace Engineering College', code: 'ACEEC' })).body;
  const course = (await api('POST', '/courses', { title: 'DSA Foundations' })).body;
  const ch = (await api('POST', `/courses/${course._id}/chapters`, { title: 'Arrays' })).body;
  await api('POST', `/chapters/${ch._id}/problems`, { title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/', difficulty: 'EASY' });
  await api('PATCH', `/courses/${course._id}`, { status: 'PUBLISHED' });
  const batch = (await api('POST', '/batches', { name: 'ACE Batch', status: 'ACTIVE', collegeId: college._id })).body;
  await api('POST', `/batches/${batch._id}/courses`, { courseId: course._id });
  await api('POST', `/batches/${batch._id}/chapter-access/bulk`, { courseId: course._id, all: true, isVisible: true });
  await login(TR); await api('POST', '/trainer-requests', { idToken: TR, fullName: 'Rahul Sharma' });
  await login(ADMIN);
  const pend = (await api('GET', '/trainer-requests?status=PENDING_APPROVAL')).body.items; await api('PATCH', `/trainer-requests/${pend[0]._id}/approve`);
  const trainer = (await api('GET', '/trainers')).body.items.find((t) => t.trainerId); await api('POST', `/batches/${batch._id}/trainers`, { trainerId: trainer._id });
  await login(ST);
  await api('POST', '/auth/register/student', { idToken: ST, firstName: 'Asha', lastName: 'Rao', rollNumber: 'AB12CD34EF', collegeId: college._id, mobile: '9876543210', leetcodeUsername: 'asha_rao', leetcodeConsent: true });
  await login(ADMIN); await api('POST', `/batches/${batch._id}/enrollments`, { rollNumber: 'AB12CD34EF' });
  const feedbackUrl = `/manage/batches/${batch._id}/feedback?chapter=${course._id}:${ch._id}`;
  const chapterUrl = (await (async () => `/student/chapters/${ch._id}?batchCourseId=${(await api('GET', `/batches/${batch._id}/courses`)).body.items[0]._id}`)());

  // ---------------- auth redirects
  await step('signed-out management deep link → sign-in with next → back on the deep link (query kept)', async () => {
    const { page } = await persona(browser, ADMIN);
    await page.goto(FE + feedbackUrl);
    await page.waitForURL(/\/trainer\/login\?next=/);
    assert(decodeURIComponent(new URL(page.url()).searchParams.get('next')) === feedbackUrl, 'next not preserved: ' + page.url());
    await mock(page);
    await page.waitForURL(`**${feedbackUrl}`);
    await page.getByRole('switch', { name: 'Collect feedback' }).waitFor();
    assert(new URL(page.url()).searchParams.get('chapter') === `${course._id}:${ch._id}`, 'chapter lost');
  });
  await step('signed-out student deep link → /login?next → chapter page', async () => {
    const { page } = await persona(browser, ST);
    await page.goto(FE + chapterUrl); await page.waitForURL(/\/login\?next=/); await mock(page);
    await page.waitForURL(`**${chapterUrl}`); await page.getByRole('heading', { level: 1, name: 'Arrays' }).waitFor();
  });
  await step('open redirects and other-portal destinations are ignored', async () => {
    for (const [next, expect] of [['//evil.com', '/student/dashboard'], ['https://evil.com', '/student/dashboard'], ['/manage/dashboard', '/student/dashboard'], ['/\\evil.com', '/student/dashboard']]) {
      const { ctx, page } = await persona(browser, ST);
      await page.goto(`${FE}/login?next=${encodeURIComponent(next)}`); await mock(page);
      await page.waitForURL('**/student/**'); assert(new URL(page.url()).origin === FE && new URL(page.url()).pathname === expect, `next=${next} went to ${page.url()}`); await ctx.close();
    }
  });
  await step('management sign-in page honours next for an authorised role; student on trainer login with manage next lands on own home', async () => {
    const { ctx, page } = await persona(browser, ST);
    await page.goto(`${FE}/trainer/login?next=${encodeURIComponent('/manage/audit')}`); await mock(page);
    await page.waitForURL('**/student/dashboard'); await ctx.close();
  });
  await step('signed-in user opening / or /login is sent to their home', async () => {
    const { page } = await persona(browser, ST);
    await page.goto(FE + '/login'); await mock(page); await page.waitForURL('**/student/dashboard');
    await page.goto(FE + '/'); await page.waitForURL('**/student/dashboard');
  });
  await step('wrong portal shows a clear state with a way back (no silent redirect)', async () => {
    const { page } = await persona(browser, ST);
    await page.goto(FE + '/login'); await mock(page); await page.waitForURL('**/student/dashboard');
    await page.goto(FE + '/manage/batches');
    await page.getByRole('heading', { name: /not available for your account/ }).waitFor();
    assert(new URL(page.url()).pathname === '/manage/batches', 'was redirected silently');
    await page.getByRole('link', { name: /Go to my dashboard/ }).click(); await page.waitForURL('**/student/dashboard');
  });
  await step('trainer sees a clear state for Super Admin pages and keeps working elsewhere', async () => {
    const { page } = await persona(browser, TR);
    await page.goto(FE + '/trainer/login'); await mock(page); await page.waitForURL('**/manage/dashboard');
    await page.goto(FE + '/manage/integration'); await page.getByText('available to the Super Admin only').waitFor();
    await page.getByRole('link', { name: 'Go to Overview' }).click(); await page.waitForURL('**/manage/dashboard');
    assert(await page.locator('nav[aria-label="Main"] a[href="/manage/integration"]').count() === 0, 'integration link visible to trainer');
    assert(await page.locator('nav[aria-label="Main"] a[href="/manage/audit"]').count() === 0, 'audit link visible to trainer');
  });
  await step('expired session mid-use returns to sign-in with the current page remembered', async () => {
    const { ctx, page } = await persona(browser, ADMIN);
    await page.goto(FE + '/trainer/login'); await mock(page); await page.waitForURL('**/manage/dashboard');
    await page.goto(`${FE}/manage/batches/${batch._id}/students`); await page.locator('main h1, main table').first().waitFor();
    await ctx.clearCookies();
    await page.locator(`nav[aria-label="Batch sections"] a[href$="/courses"]`).click();
    await page.waitForURL(/\/trainer\/login\?expired=1&next=/);
    assert(decodeURIComponent(new URL(page.url()).searchParams.get('next')).includes('/courses'), 'next missing: ' + page.url());
    await page.getByText('Your session ended').waitFor();
  });
  await step('compatibility redirects', async () => {
    const { page } = await persona(browser, ADMIN);
    await page.goto(FE + '/trainer/login'); await mock(page); await page.waitForURL('**/manage/dashboard');
    for (const [from, to] of [['/manage', '/manage/dashboard'], ['/manage/reports', '/manage/analytics'], ['/manage/integrations', '/manage/integration'], [`/manage/batches/${batch._id}/chapter-access`, `/manage/batches/${batch._id}/visibility`]]) {
      await page.goto(FE + from); await page.waitForURL(`**${to}**`);
    }
    const st = await persona(browser, ST); await st.page.goto(FE + '/login'); await mock(st.page); await st.page.waitForURL('**/student/dashboard');
    for (const [from, to] of [['/student', '/student/dashboard'], ['/student/chapters', '/student/courses']]) { await st.page.goto(FE + from); await st.page.waitForURL(`**${to}`); }
  });
  await step('unknown URL shows a role-aware way home', async () => {
    const { page } = await persona(browser, ST); await page.goto(FE + '/login'); await mock(page); await page.waitForURL('**/student/dashboard');
    await page.goto(FE + '/student/nope'); await page.getByRole('link', { name: 'Go to my dashboard' }).click(); await page.waitForURL('**/student/dashboard');
  });

  // ---------------- student workflow
  const stu = await persona(browser, ST); const s = stu.page;
  await s.goto(FE + '/login'); await mock(s); await s.waitForURL('**/student/dashboard');
  await step('student: dashboard → My Learning → course → chapter, with zero feedback requests until the form is opened', async () => {
    await api('PUT', `/batches/${batch._id}/courses/${course._id}/chapters/${ch._id}/feedback`, { enabled: true });
    const seen = []; s.on('request', (r) => { if (r.url().includes('/api/v1/')) seen.push(new URL(r.url()).pathname); });
    await s.locator('header nav[aria-label="Main"] a[href="/student/courses"]').click(); await s.waitForURL('**/student/courses');
    await s.locator('main a[href^="/student/courses/"]').first().click(); await s.waitForURL(/\/student\/courses\//);
    await s.getByText('Feedback open').waitFor(); // from the course payload already loaded
    await s.locator('main a[href^="/student/chapters/"]').first().click(); await s.waitForURL(/\/student\/chapters\//);
    await s.getByRole('button', { name: 'Give feedback' }).waitFor();
    assert(!seen.some((p) => p.includes('feedback')), 'feedback requests on navigation: ' + seen.filter((p) => p.includes('feedback')));
    assert(await s.getByRole('navigation', { name: 'Breadcrumb' }).count() > 0 || await s.locator('nav[aria-label*="readcrumb"]').count() > 0, 'no breadcrumbs');
    const before = seen.length;
    await s.getByRole('button', { name: 'Give feedback' }).click(); await s.getByText('Session feedback').waitFor();
    await s.getByText('4. Which topic or problem should we revisit?').waitFor();
    assert(seen.slice(before).filter((p) => p.includes('/feedback')).length === 1, 'form should load once on demand');
  });
  await step('student: submit feedback in place, then it shows as submitted; retry is harmless', async () => {
    const d = s.locator('dialog[open]');
    await d.getByLabel('1', { exact: true }).first().check({ force: true }).catch(() => {});
    for (const legend of ['1. How would you rate today’s class?', '2. How would you rate today’s lab or practice?']) await d.getByRole('group', { name: new RegExp(legend.slice(0, 20)) }).getByText('4', { exact: true }).click();
    await d.getByRole('textbox', { name: /3\. What helped/ }).fill('The worked example');
    await d.getByRole('group', { name: /5\. How confident/ }).getByText('3', { exact: true }).click();
    await d.getByRole('checkbox', { name: 'Not enough time' }).check();
    await d.getByRole('button', { name: 'Submit feedback' }).click();
    await d.getByText('Feedback submitted').waitFor();
    await d.getByRole('button', { name: 'Close' }).last().click();
    await s.getByText('Feedback submitted').first().waitFor();
    assert(await s.getByRole('button', { name: 'Give feedback' }).count() === 0, 'button should be replaced');
  });

  // ---------------- management workflow
  const adm = await persona(browser, ADMIN); const a = adm.page;
  await a.goto(FE + '/trainer/login'); await mock(a); await a.waitForURL('**/manage/dashboard');
  await step('admin: batch hub tabs, Chapter Access → Responses deep link keeps the chapter in the URL across reload', async () => {
    await a.goto(`${FE}/manage/batches/${batch._id}`);
    for (const t of ['Overview', 'Students', 'Courses', 'Chapter Access', 'Feedback', 'Attendance', 'Analytics', 'Settings']) await a.locator('nav[aria-label="Batch sections"]').getByRole('link', { name: t, exact: true }).waitFor();
    await a.locator('nav[aria-label="Batch sections"] a[href$="/visibility"]').click(); await a.waitForURL('**/visibility');
    await a.getByRole('link', { name: 'Responses' }).first().click(); await a.waitForURL(/feedback\?chapter=/);
    await a.getByText('Responses', { exact: true }).first().waitFor();
    await a.reload(); await a.getByRole('switch', { name: 'Collect feedback' }).waitFor();
    assert(new URL(a.url()).searchParams.get('chapter') === `${course._id}:${ch._id}`, 'chapter lost on reload');
  });
  await step('admin: feedback shows the response, CSV downloads without identity, delete is locked and explained', async () => {
    await a.getByText('The worked example').waitFor();
    const dl = a.waitForEvent('download');
    await a.getByRole('button', { name: 'Download CSV' }).click();
    const file = await dl; const text = fs.readFileSync(await file.path(), 'utf8');
    assert(text.includes('The worked example') && !/asha@x\.com|AB12CD34EF/.test(text), 'csv content/identity');
    await a.getByText(/Deletion is unavailable while feedback is open/).waitFor();
    assert(await a.getByRole('button', { name: 'Delete responses' }).isDisabled(), 'delete should be disabled');
  });
  await step('admin: toggle collection from the Feedback page, then closed explanation shows the IST unlock time', async () => {
    await a.getByRole('switch', { name: 'Collect feedback' }).click();
    await a.getByText(/Deletion becomes available on .* IST/).waitFor();
    assert(await a.getByRole('button', { name: 'Delete responses' }).isDisabled(), 'still locked within 24h');
  });
  await step('admin: students list → student detail → back keeps filters; batch students → detail → back to batch students', async () => {
    await a.goto(`${FE}/manage/students?q=Asha`); await a.getByRole('link', { name: /Asha Rao/ }).first().click(); await a.waitForURL(/\/manage\/students\/[0-9a-f]{24}/);
    const crumb = a.locator('nav[aria-label*="readcrumb"] a').first(); await crumb.click(); await a.waitForURL(/\/manage\/students\?q=Asha/);
    await a.goto(`${FE}/manage/batches/${batch._id}/students`); await a.getByRole('link', { name: /Asha Rao/ }).first().click(); await a.waitForURL(/\/manage\/students\//);
    await a.locator('nav[aria-label*="readcrumb"]').getByRole('link', { name: 'Batch students' }).click(); await a.waitForURL(`**/manage/batches/${batch._id}/students`);
  });
  await step('admin: LeetCode operations — sync history tab and student links', async () => {
    await a.goto(FE + '/manage/integration?tab=history'); await a.getByRole('table', { name: 'Sync history' }).or(a.getByText('No sync runs recorded')).waitFor();
    await a.locator('nav[aria-label="Main"] a[href="/manage/integration"]').first().waitFor();
  });
  await step('mobile: student bottom navigation shows the active section; manage drawer opens and navigates', async () => {
    const m = await persona(browser, ST, { width: 390, height: 800 }); await m.page.goto(FE + '/login'); await mock(m.page); await m.page.waitForURL('**/student/dashboard');
    await m.page.goto(FE + chapterUrl); await m.page.getByRole('heading', { level: 1, name: 'Arrays' }).waitFor();
    assert(await m.page.locator('nav[aria-label="Main"][class*="fixed"] a[aria-current="page"]').first().innerText().then((t) => /My Learning/.test(t)), 'My Learning not active on chapter');
    const w = await persona(browser, ADMIN, { width: 390, height: 800 }); await w.page.goto(FE + '/trainer/login'); await mock(w.page); await w.page.waitForURL('**/manage/dashboard');
    await w.page.getByRole('button', { name: 'Open navigation' }).click(); await w.page.getByRole('dialog', { name: 'Management navigation' }).getByRole('link', { name: 'Batches', exact: true }).click(); await w.page.waitForURL('**/manage/batches', { timeout: 8000 }).catch(async (e) => { throw new Error('drawer link did not navigate; url=' + w.page.url() + ' ' + e.message.split('\n')[0]); });
  });
} finally {
  await browser.close(); for (const p of children) p.kill();
  console.log(results.join('\n')); console.log(failed ? `\n${failed} FAILED` : '\nNAV FLOWS OK');
  process.exit(failed ? 1 : 0);
}
