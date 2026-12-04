/**
 * Loading, success and failure states under throttling and simulated failures (production build, real Express, disposable
 * MongoDB, Google stubbed, mock LeetCode provider). Nothing here reaches Google or LeetCode.
 *   - throttling: Chrome DevTools network conditions and per-route delays
 *   - failures: forced 500s, responses dropped after the server applied the write (unknown outcome), held requests + fake clock (timeouts)
 * Usage (from algora-backend, with a built frontend): node tests/browser/states.mjs
 */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const FE = 'http://localhost:3000', BE = 'http://127.0.0.1:5100', ORIGIN = 'http://localhost:3000';
const children = [];
const results = []; const timings = []; let failed = 0;
const step = async (name, fn) => { const t = Date.now(); try { await fn(); results.push(`PASS  ${name} (${Date.now() - t} ms)`); } catch (e) { failed++; results.push(`FAIL  ${name}: ${String(e.message ?? e).split('\n').slice(0, 4).join(' | ')}`); } };
const assert = (c, m) => { if (!c) throw new Error(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  if (r.status >= 400) throw new Error(`${method} ${p} -> ${r.status} ${text.slice(0, 200)}`);
  return json;
}
const login = async (t) => { cookie = ''; csrf = ''; await api('POST', '/auth/google', { idToken: t }); };
const mockProvider = (path, body) => fetch(`http://127.0.0.1:5199${path}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
async function persona(browser, token, { clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript((t) => { window.__t = t; window.google = { accounts: { id: { initialize: (o) => { window.__cb = o.callback; },
    renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__cb({ credential: window.__t }); el.appendChild(b); } } } }; }, token);
  const page = await ctx.newPage(); page.setDefaultTimeout(20_000);
  if (clock) await page.clock.install();
  const apiLog = [];
  page.on('request', (r) => { if (r.url().includes('/api/v1/')) apiLog.push({ at: Date.now(), method: r.method(), path: new URL(r.url()).pathname + new URL(r.url()).search }); });
  return { ctx, page, apiLog };
}
async function signIn(p, portal, home) { await p.page.goto(FE + portal); await p.page.getByRole('button', { name: 'Mock Google sign-in' }).click(); await p.page.waitForURL(`**${home}`); }
/** Visible text that means "still working". */
const BUSY_TEXT = /Updating…|Saving…|Submitting…|Preparing download…|Queueing update…|Publishing…|Unpublishing…|Deleting…|Checking whether it was saved…/;
/** No control or region is left in a pending state. */
async function settled(page, timeout = 15_000) {
  await page.waitForFunction((src) => {
    const re = new RegExp(src);
    if (document.querySelector('button[aria-busy="true"]')) return false;
    return ![...document.querySelectorAll('[role="status"]')].some((e) => re.test(e.textContent ?? ''));
  }, BUSY_TEXT.source, { timeout });
}
/** Holds matching requests until released. */
function hold(page, pattern) {
  const held = [];
  const handler = (route) => { held.push(route); };
  const ready = page.route(pattern, handler);
  return { ready, held, release: async () => { await page.unroute(pattern, handler); for (const r of held.splice(0)) await r.continue().catch(() => {}); } };
}
async function throttle(page, latency = 400, kbps = 750) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: (kbps * 1024) / 8, uploadThroughput: (kbps * 1024) / 8 });
  return async () => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
}
/** Click, then time until `feedback` and `usable` locators are visible. */
async function measure(page, label, click, feedback, usable) {
  const t0 = Date.now();
  await click();
  await feedback.waitFor(); const f = Date.now() - t0;
  await usable.waitFor(); const u = Date.now() - t0;
  timings.push({ label, feedbackMs: f, usableMs: u });
  return { f, u };
}
const textarea = (page) => page.getByLabel(/What helped you learn today/);
async function fillFeedback(page, text) {
  const dialog = page.getByRole('dialog', { name: 'Session feedback' });
  await dialog.getByText('Submit feedback').first().waitFor();
  const groups = dialog.locator('fieldset');
  for (const i of [0, 1]) await groups.nth(i).locator('label', { hasText: /^4$/ }).click();
  await textarea(page).fill(text);
  await groups.nth(2).locator('label', { hasText: /^3$/ }).click();
  return dialog;
}

await start('npx', ['tsx', 'tests/e2e-server.ts'], '.', { E2E_NODE_ENV: 'test', E2E_MOCK: '1', LOG_IN_TESTS: '0' }, 'listening on :5100');
await start('npx', ['next', 'start', '-p', '3000'], '../algora-frontend', {}, 'Ready');
const browser = await chromium.launch();
try {
  // ------------------------------------------------------------------ fixtures (clearly named test records)
  const ADMIN = tok('sub-admin', 'admin@example.com', 'Ada Admin'), ST = tok('sub-st', 'asha@x.com', 'Asha Rao');
  await login(ADMIN);
  const college = await api('POST', '/colleges', { name: 'QA States College', code: 'QASC' });
  const course = await api('POST', '/courses', { title: 'QA States Course' });
  const chapters = [];
  for (const [title, slug, name] of [['Arrays', 'two-sum', 'Two Sum'], ['Strings', 'valid-anagram', 'Valid Anagram'], ['Graphs', 'number-of-islands', 'Number of Islands']]) {
    const ch = await api('POST', `/courses/${course._id}/chapters`, { title });
    await api('POST', `/chapters/${ch._id}/problems`, { title: name, url: `https://leetcode.com/problems/${slug}/`, difficulty: 'EASY' });
    chapters.push(ch);
  }
  await api('PATCH', `/courses/${course._id}`, { status: 'PUBLISHED' });
  const batch = await api('POST', '/batches', { name: 'QA States Batch', status: 'ACTIVE', collegeId: college._id });
  await api('POST', `/batches/${batch._id}/courses`, { courseId: course._id });
  await api('POST', `/batches/${batch._id}/chapter-access/bulk`, { courseId: course._id, all: true, isVisible: true });
  for (const ch of chapters) await api('PUT', `/batches/${batch._id}/courses/${course._id}/chapters/${ch._id}/feedback`, { enabled: true });
  await login(ST);
  await api('POST', '/auth/register/student', { idToken: ST, firstName: 'Asha', lastName: 'Rao', rollNumber: 'QA12ST34ES', collegeId: college._id, mobile: '9876543210', leetcodeUsername: 'asha_rao', leetcodeConsent: true });
  await login(ADMIN); await api('POST', `/batches/${batch._id}/enrollments`, { rollNumber: 'QA12ST34ES' });
  const bcId = (await api('GET', `/batches/${batch._id}/courses`)).items[0]._id;
  const chapterUrl = (ch) => `/student/chapters/${ch._id}?batchCourseId=${bcId}`;
  const feedbackUrl = `/manage/batches/${batch._id}/feedback?chapter=${course._id}:${chapters[0]._id}`;

  const student = await persona(browser, ST);
  await signIn(student, '/login', '/student/dashboard');
  const admin = await persona(browser, ADMIN);
  await signIn(admin, '/trainer/login', '/manage/dashboard');

  // ------------------------------------------------------------------ student navigation
  await step('student: course → chapter on a throttled network shows a chapter-shaped skeleton at once, keeps navigation, 1 request, no feedback reads', async () => {
    const { page, apiLog } = student;
    await page.goto(`${FE}/student/courses/${bcId}`);
    await page.getByRole('heading', { level: 1, name: 'QA States Course' }).waitFor();
    await settled(page);
    const restore = await throttle(page, 400);
    const before = apiLog.length;
    const nav = page.getByRole('navigation', { name: 'Main' }).first();
    const link = page.getByRole('link', { name: /Arrays/ });
    // First feedback is the clicked row's own spinner (the route is fetched from the server first), then the chapter skeleton.
    const { f, u } = await measure(page, 'student course → chapter (400 ms latency)',
      () => link.click(),
      link.locator('.animate-spin').or(page.getByRole('status', { name: 'Loading chapter' })).or(page.getByRole('heading', { level: 1, name: 'Arrays' })).first(),
      page.getByRole('heading', { level: 1, name: 'Arrays' }));
    assert(await nav.isVisible(), 'main navigation disappeared while loading');
    await restore();
    await settled(page);
    const hop = apiLog.slice(before).map((r) => r.path);
    assert(hop.length === 1 && hop[0].startsWith(`/api/v1/student/chapters/${chapters[0]._id}`), `expected one chapter read, saw ${JSON.stringify(hop)}`);
    assert(!hop.some((p) => p.includes('/feedback')), 'feedback was read during normal browsing');
    assert(f < 200, `visible feedback took ${f} ms`);
    assert(u < 4000, `usable took ${u} ms`);
  });
  await step('student: an idle chapter page sends no extra requests (no new polling)', async () => {
    const { page, apiLog } = student;
    const before = apiLog.length;
    await page.waitForTimeout(12_000);
    const extra = apiLog.slice(before).map((r) => r.path);
    assert(extra.length === 0, `idle page sent ${JSON.stringify(extra)}`);
  });
  await step('student: a slow chapter load says so after a noticeable wait, times out with a retry, and the retry works', async () => {
    const p = await persona(browser, ST, { clock: true });
    await signIn(p, '/login', '/student/dashboard');
    const h = hold(p.page, '**/api/v1/student/chapters/**'); await h.ready;
    await p.page.goto(FE + chapterUrl(chapters[1]));
    await p.page.getByRole('status', { name: 'Loading chapter' }).waitFor();
    await p.page.clock.runFor(4_500);
    await p.page.getByText('This is taking longer than usual.').waitFor();
    await p.page.clock.runFor(30_000);
    await p.page.getByText('This took too long to load.', { exact: false }).waitFor();
    assert(await p.page.getByRole('status', { name: 'Loading chapter' }).count() === 0, 'skeleton still showing after timeout');
    await h.release();
    await p.page.getByRole('button', { name: 'Try again' }).click();
    await p.page.getByRole('heading', { level: 1, name: 'Strings' }).waitFor();
    await settled(p.page);
    await p.ctx.close();
  });

  // ------------------------------------------------------------------ feedback submission
  await step('feedback: Submitting… appears at once, a double click sends one request, success only after the API confirms', async () => {
    const { page, apiLog } = student;
    await page.goto(FE + chapterUrl(chapters[0])); await page.getByRole('heading', { level: 1, name: 'Arrays' }).waitFor();
    await page.getByRole('button', { name: 'Give feedback' }).click();
    const dialog = await fillFeedback(page, 'QA states test: worked examples helped.');
    await page.route('**/api/v1/student/chapters/*/feedback', async (route) => { if (route.request().method() === 'POST') await sleep(1500); await route.continue(); });
    const before = apiLog.length;
    const submit = dialog.getByRole('button', { name: 'Submit feedback' });
    const t0 = Date.now();
    await submit.dblclick();
    await dialog.getByRole('button', { name: 'Submitting…' }).waitFor();
    const fb = Date.now() - t0;
    assert(await dialog.getByText('Feedback submitted').count() === 0, 'success shown before the API answered');
    await dialog.getByText('Feedback submitted').waitFor();
    timings.push({ label: 'feedback submit (1.5 s server delay)', feedbackMs: fb, usableMs: Date.now() - t0 });
    await page.unroute('**/api/v1/student/chapters/*/feedback');
    const posts = apiLog.slice(before).filter((r) => r.method === 'POST' && r.path.includes('/feedback'));
    assert(posts.length === 1, `expected 1 POST, saw ${posts.length}`);
    assert(fb < 200, `Submitting… took ${fb} ms`);
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await page.getByText('Feedback submitted').first().waitFor();
    await settled(page);
  });
  await step('feedback: a failed submit keeps every answer and offers a retry that succeeds', async () => {
    const { page } = student;
    await page.goto(FE + chapterUrl(chapters[1])); await page.getByRole('heading', { level: 1, name: 'Strings' }).waitFor();
    await page.getByRole('button', { name: 'Give feedback' }).click();
    const dialog = await fillFeedback(page, 'QA states test: keep this text.');
    await page.route('**/api/v1/student/chapters/*/feedback', (route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }) })
      : route.continue());
    await dialog.getByRole('button', { name: 'Submit feedback' }).click();
    await dialog.getByRole('alert').filter({ hasText: 'Something went wrong' }).waitFor();
    assert(await textarea(page).inputValue() === 'QA states test: keep this text.', 'answer lost after failure');
    assert(await dialog.getByRole('button', { name: 'Submit feedback' }).isEnabled(), 'submit stuck disabled');
    await settled(page);
    await page.unroute('**/api/v1/student/chapters/*/feedback');
    await dialog.getByRole('button', { name: 'Submit again' }).click();
    await dialog.getByText('Feedback submitted').waitFor();
    await dialog.getByRole('button', { name: 'Close' }).first().click();
  });
  await step('feedback: when the answer is lost after the server stored it, the form checks state and shows submitted (no duplicate)', async () => {
    const { page, apiLog } = student;
    await page.goto(FE + chapterUrl(chapters[2])); await page.getByRole('heading', { level: 1, name: 'Graphs' }).waitFor();
    await page.getByRole('button', { name: 'Give feedback' }).click();
    const dialog = await fillFeedback(page, 'QA states test: response lost in transit.');
    await page.route('**/api/v1/student/chapters/*/feedback', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch(); // the server stores it
      await route.abort('failed'); // ...but the browser never hears back
    });
    const before = apiLog.length;
    await dialog.getByRole('button', { name: 'Submit feedback' }).click();
    await dialog.getByText('Feedback submitted').waitFor();
    await page.unroute('**/api/v1/student/chapters/*/feedback');
    const calls = apiLog.slice(before).filter((r) => r.path.includes('/feedback')).map((r) => r.method);
    assert(JSON.stringify(calls) === JSON.stringify(['POST', 'GET']), `expected POST then one GET check, saw ${JSON.stringify(calls)}`);
    await login(ADMIN);
    const sum = await api('GET', `/batches/${batch._id}/courses/${course._id}/chapters/${chapters[2]._id}/feedback`);
    assert(sum.responseCount === 1, `expected 1 stored response, saw ${sum.responseCount}`);
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await settled(page);
  });

  // ------------------------------------------------------------------ LeetCode sync
  await step('sync: Queueing update… at once, then Update queued; browsing continues; complete only when the job finishes', async () => {
    const { page } = student;
    await mockProvider('/solve', { username: 'asha_rao', slug: 'two-sum' });
    await page.goto(`${FE}/student/dashboard`); await settled(page);
    await page.route('**/api/v1/leetcode/request-sync', async (route) => { await sleep(1200); await route.continue(); });
    const btn = page.getByRole('button', { name: /Update progress/ });
    await btn.waitFor();
    const t0 = Date.now();
    await btn.click();
    await page.getByRole('button', { name: /Queueing update…/ }).waitFor();
    const fb = Date.now() - t0;
    await page.getByRole('button', { name: /Update queued|Updating progress…/ }).waitFor();
    assert(await page.getByText(/Progress updated\./).count() === 0, 'completion shown when only queued');
    await page.unroute('**/api/v1/leetcode/request-sync');
    // Browse while the background job runs.
    await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: /My Learning/ }).click();
    await page.waitForURL('**/student/courses');
    await page.getByText(/Progress updated\./).waitFor({ timeout: 30_000 });
    timings.push({ label: 'sync request (1.2 s server delay)', feedbackMs: fb, usableMs: Date.now() - t0 });
    assert(fb < 200, `Queueing update… took ${fb} ms`);
    await settled(page);
  });
  await step('sync: an unconfirmed request checks status before offering another request', async () => {
    const { page, apiLog } = student;
    await page.waitForTimeout(11_000); // harness cooldown is 10 s
    await page.goto(`${FE}/student/dashboard`); await settled(page);
    await page.route('**/api/v1/leetcode/request-sync', async (route) => { await route.fetch(); await route.abort('failed'); });
    const before = apiLog.length;
    await page.getByRole('button', { name: /Update progress/ }).click();
    await page.getByText('Couldn’t confirm the update. Checking its status…').waitFor();
    try { await page.getByRole('button', { name: /Update queued|Updating progress…|Next update in/ }).first().waitFor(); }
    catch (e) {
      const label = await page.locator('header button[title]').first().getAttribute('title').catch(() => '?');
      throw new Error(`control="${label}" requests=${JSON.stringify(apiLog.slice(before).map((r) => `${r.method} ${r.path}`))}`);
    }
    await page.unroute('**/api/v1/leetcode/request-sync');
    const calls = apiLog.slice(before).map((r) => r.path);
    assert(calls.filter((p) => p.includes('request-sync')).length === 1, 'request was retried automatically');
    assert(calls.some((p) => p.includes('sync-status')), 'status was not checked');
    await page.getByText(/Progress updated\./).waitFor({ timeout: 30_000 });
    await settled(page);
  });

  // ------------------------------------------------------------------ admin filters
  await step('admin filters: results stay visible with Updating…, and only the latest of two quick changes is shown', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/students`);
    await page.getByRole('link', { name: 'Asha Rao' }).waitFor();
    const row = (name) => ({ _id: name.replace(/\W/g, '').padEnd(24, '0').slice(0, 24), fullName: name, rollNumber: 'QA00000000', college: null, status: 'ACTIVE', syncStatus: 'IDLE', lastSyncAt: null, link: null, batches: 1 });
    await page.route('**/api/v1/students?*issue=*', async (route) => {
      const issue = new URL(route.request().url()).searchParams.get('issue');
      const slow = issue === 'MISSING_USERNAME';
      await sleep(slow ? 2500 : 600);
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [row(slow ? 'Stale Result' : 'Fresh Result')], total: 1, page: 1, pageSize: 25 }) }).catch(() => {});
    });
    const cancelled = [];
    const onFailed = (r) => { if (r.url().includes('issue=MISSING_USERNAME')) cancelled.push(r.failure()?.errorText ?? ''); };
    page.on('requestfailed', onFailed);
    const select = page.getByLabel('Needs attention');
    const t0 = Date.now();
    await select.selectOption('MISSING_USERNAME');
    await page.getByRole('status').filter({ hasText: 'Updating…' }).first().waitFor();
    const fb = Date.now() - t0;
    assert(await page.getByRole('link', { name: 'Asha Rao' }).isVisible(), 'current results were hidden while updating');
    await select.selectOption('SYNC_FAILURE');
    await page.getByRole('link', { name: 'Fresh Result' }).waitFor();
    timings.push({ label: 'admin students filter (0.6 s / 2.5 s responses)', feedbackMs: fb, usableMs: Date.now() - t0 });
    await page.waitForTimeout(2500); // the slow, older response arrives now and must be ignored
    assert(await page.getByRole('link', { name: 'Stale Result' }).count() === 0, 'an older response replaced the latest one');
    assert(await page.getByRole('link', { name: 'Fresh Result' }).isVisible(), 'latest result disappeared');
    assert(fb < 200, `Updating… took ${fb} ms`);
    page.off('requestfailed', onFailed);
    assert(cancelled.length === 1 && /abort/i.test(cancelled[0]), `superseded read was not cancelled: ${JSON.stringify(cancelled)}`);
    await page.unroute('**/api/v1/students?*issue=*');
    await settled(page);
  });

  // ------------------------------------------------------------------ admin saves
  await step('admin save: Saving… at once, unrelated controls stay usable, failure keeps input with an error, retry saves', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/settings`);
    const easy = page.getByLabel('Easy points');
    await easy.waitFor(); await easy.fill('11');
    await page.route('**/api/v1/settings/scoring', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      await sleep(800);
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }) });
    });
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Saving…' }).waitFor();
    const fb = Date.now() - t0;
    assert(await page.getByRole('button', { name: 'Reset to defaults' }).isEnabled(), 'unrelated control disabled');
    await page.getByText('Something went wrong. Please try again.').first().waitFor();
    assert(await easy.inputValue() === '11', 'input lost after failed save');
    await settled(page);
    await page.unroute('**/api/v1/settings/scoring');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Scoring saved', { exact: false }).waitFor();
    timings.push({ label: 'admin settings save (0.8 s, failing)', feedbackMs: fb, usableMs: null });
    assert(fb < 200, `Saving… took ${fb} ms`);
    await login(ADMIN); assert((await api('GET', '/settings/scoring')).EASY === 11, 'retry did not save');
    await api('PUT', '/settings/scoring', { EASY: 10, MEDIUM: 20, HARD: 30 });
  });
  await step('admin course: a failed chapter save keeps the dialog and its text; Unpublish stays usable; retry closes it', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/courses/${course._id}`);
    await page.getByRole('heading', { level: 1, name: 'QA States Course' }).waitFor();
    await page.getByRole('button', { name: 'Add chapter' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add chapter' });
    await dialog.getByLabel('Title').fill('QA States Chapter');
    await page.route(`**/api/v1/courses/${course._id}/chapters`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await sleep(700);
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }) });
    });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.getByRole('button', { name: 'Saving…' }).waitFor();
    assert(await page.getByRole('button', { name: 'Unpublish' }).isEnabled(), 'unrelated Unpublish was disabled');
    await dialog.getByRole('alert').filter({ hasText: 'Something went wrong' }).waitFor();
    assert(await dialog.getByLabel('Title').inputValue() === 'QA States Chapter', 'dialog input lost');
    await page.unroute(`**/api/v1/courses/${course._id}/chapters`);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Chapter saved').waitFor();
    await page.getByRole('dialog', { name: 'Add chapter' }).waitFor({ state: 'hidden' });
    await settled(page);
  });
  await step('admin course: Unpublish says Unpublishing… and a timed-out write reports an unknown outcome after reloading the course', async () => {
    const { page } = admin;
    await page.route(`**/api/v1/courses/${course._id}`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await route.fetch(); await route.abort('timedout');
    });
    await page.getByRole('button', { name: 'Unpublish' }).click();
    await page.getByText(/Couldn’t confirm the update\. The course was reloaded/).waitFor();
    await page.unroute(`**/api/v1/courses/${course._id}`);
    await page.getByRole('button', { name: 'Publish', exact: true }).waitFor(); // reloaded state shows the change was applied
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.getByText('Course published').waitFor();
    await settled(page);
  });
  await step('admin chapter access: only the toggled switch shows Saving…; other switches stay usable', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/batches/${batch._id}/visibility`);
    const a = page.getByRole('switch', { name: 'Arrays visible to students' });
    await a.waitFor();
    await page.route('**/api/v1/batches/*/courses/*/chapters/*/access', async (route) => { await sleep(1000); await route.continue(); });
    await a.click();
    await page.getByRole('status').filter({ hasText: 'Saving…' }).first().waitFor();
    assert(await page.getByRole('switch', { name: 'Strings visible to students' }).isEnabled(), 'other chapter switch disabled');
    assert(await page.getByRole('switch', { name: 'Collect feedback for Arrays' }).isEnabled(), 'other control on the same row disabled');
    await page.getByText('“Arrays” is now hidden').waitFor();
    await page.unroute('**/api/v1/batches/*/courses/*/chapters/*/access');
    await settled(page);
    await a.click(); await page.getByText('“Arrays” is now visible').waitFor(); await settled(page);
  });

  // ------------------------------------------------------------------ CSV download
  await step('CSV download: Preparing download… on the button, file arrives; a failure is reported at the button and it can retry', async () => {
    const { page } = admin;
    await page.goto(FE + feedbackUrl);
    const btn = page.getByRole('button', { name: 'Download CSV' });
    await btn.waitFor();
    await page.route('**/feedback/export*', async (route) => { await sleep(1000); await route.continue(); });
    const t0 = Date.now();
    const dl = page.waitForEvent('download');
    await btn.click();
    await page.getByRole('button', { name: 'Preparing download…' }).waitFor();
    const fb = Date.now() - t0;
    const file = await dl;
    assert(/\.csv$/.test(file.suggestedFilename()), 'unexpected file ' + file.suggestedFilename());
    timings.push({ label: 'CSV download (1 s delay)', feedbackMs: fb, usableMs: Date.now() - t0 });
    await page.unroute('**/feedback/export*');
    await page.route('**/feedback/export*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Export failed on the server.' } }) }));
    await page.getByRole('button', { name: 'Download CSV' }).click();
    await page.getByRole('alert').filter({ hasText: 'Download failed: Export failed on the server.' }).waitFor();
    assert(await page.getByRole('button', { name: 'Download CSV' }).isEnabled(), 'download button stuck');
    await page.unroute('**/feedback/export*');
    const again = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV' }).click(); await again;
    assert(fb < 200, `Preparing download… took ${fb} ms`);
    await settled(page);
  });
  await step('admin detail: opening a batch shows a detail-shaped skeleton with navigation visible', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/batches`);
    await page.getByRole('link', { name: 'QA States Batch' }).first().waitFor();
    await page.route(`**/api/v1/batches/${batch._id}`, async (route) => { await sleep(1200); await route.continue(); });
    const link = page.getByRole('link', { name: 'QA States Batch' }).first();
    const t0 = Date.now();
    await link.click();
    await link.locator('.animate-spin').or(page.getByRole('status', { name: 'Loading batch' })).first().waitFor();
    const fb = Date.now() - t0;
    await page.getByRole('status', { name: 'Loading batch' }).waitFor();
    assert(await page.getByRole('navigation', { name: 'Main' }).first().isVisible(), 'sidebar hidden while loading');
    await page.getByRole('heading', { level: 1, name: 'QA States Batch' }).waitFor();
    timings.push({ label: 'admin Batches → batch (1.2 s delay)', feedbackMs: fb, usableMs: Date.now() - t0 });
    assert(fb < 200, `visible feedback took ${fb} ms`);
    await page.unroute(`**/api/v1/batches/${batch._id}`);
    await settled(page);
  });

  await step('admin row click: the clicked row shows Opening… until the next page renders', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/batches`);
    const row = page.getByRole('row', { name: /QA States Batch/ });
    await row.waitFor();
    // Slow down the route payload for the destination (what a row click waits for), not any API read.
    await page.route(`**/manage/batches/${batch._id}?_rsc=*`, async (route) => { await sleep(1200); await route.continue(); });
    const t0 = Date.now();
    await row.locator('td').nth(1).click();
    await page.getByRole('status').filter({ hasText: 'Opening…' }).first().waitFor();
    const fb = Date.now() - t0;
    assert(await row.getAttribute('aria-busy') === 'true', 'clicked row not marked busy');
    await page.getByRole('heading', { level: 1, name: 'QA States Batch' }).waitFor();
    timings.push({ label: 'admin batches row click (1.2 s route delay)', feedbackMs: fb, usableMs: Date.now() - t0 });
    await page.unroute(`**/manage/batches/${batch._id}?_rsc=*`);
    assert(fb < 200, `Opening… took ${fb} ms`);
    await settled(page);
  });
  await step('admin row actions: Cancelling… on the clicked reservation only; other row buttons stay usable', async () => {
    const { page } = admin;
    await login(ADMIN);
    await api('POST', `/batches/${batch._id}/enrollments`, { rollNumber: 'QA99PE00ND' });
    await api('POST', `/batches/${batch._id}/enrollments`, { rollNumber: 'QA99PE00NE' });
    await page.goto(`${FE}/manage/batches/${batch._id}/students`);
    const first = page.getByRole('row', { name: /QA99PE00ND/ }), second = page.getByRole('row', { name: /QA99PE00NE/ });
    await first.waitFor();
    await page.route('**/api/v1/batches/*/pending/*', async (route) => { if (route.request().method() === 'DELETE') await sleep(1000); await route.continue(); });
    await first.getByRole('button', { name: 'Cancel reservation' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel reservation' }).click();
    await first.getByRole('button', { name: 'Cancelling…' }).waitFor();
    assert(await second.getByRole('button', { name: 'Cancel reservation' }).isEnabled(), 'other row disabled');
    assert(await first.getByRole('button', { name: 'New claim code' }).isEnabled(), 'other action on the same row disabled');
    await page.getByText('Reservation cancelled').waitFor();
    await page.unroute('**/api/v1/batches/*/pending/*');
    await settled(page);
  });
  await step('unknown outcome on a toast-only action: “Couldn’t confirm” with Reload to check, which reloads the page', async () => {
    const { page } = admin;
    await page.goto(`${FE}/manage/attendance`);
    const btn = page.getByRole('button', { name: 'Recheck session counts' });
    await btn.waitFor();
    await page.route('**/api/v1/attendance/reconcile', async (route) => { await route.fetch(); await route.abort('failed'); });
    page.once('dialog', (d) => d.accept()); // none expected; guard only
    await btn.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Recheck counts' }).click();
    const toast = page.getByRole('alert').filter({ hasText: 'Couldn’t confirm the update' });
    await toast.waitFor();
    await settled(page);
    assert(await btn.isEnabled(), 'Recheck button stuck');
    await page.unroute('**/api/v1/attendance/reconcile');
    const reload = page.waitForEvent('load');
    await toast.getByRole('button', { name: 'Reload to check' }).click();
    await reload;
    await page.getByRole('button', { name: 'Recheck session counts' }).waitFor();
  });
} finally {
  console.log(results.join('\n'));
  console.log(`${results.length - failed} passed, ${failed} failed`);
  console.log('TIMINGS ' + JSON.stringify(timings, null, 1));
  await browser.close();
  for (const c of children) c.kill('SIGTERM');
  process.exit(failed ? 1 : 0);
}
