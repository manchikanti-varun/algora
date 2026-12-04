/**
 * Student solve-status presentation: Solved / Not solved / Checking… / Not tracked, the compact chapter row, View submission,
 * on-demand submission history, wording on Home, My Learning, course and Progress, both themes, mobile and keyboard.
 * Production build, real Express, disposable MongoDB, Google stubbed, mock LeetCode provider (never contacts LeetCode).
 * Usage (from algora-backend, with a built frontend): node tests/browser/student-status.mjs
 */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const FE = 'http://localhost:3000', BE = 'http://127.0.0.1:5100', ORIGIN = 'http://localhost:3000';
const children = []; const results = []; let failed = 0;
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
const solve = (slug, submissionId, at) => fetch('http://127.0.0.1:5199/solve', { method: 'POST', body: JSON.stringify({ username: 'asha_rao', slug, submissionId, at }) });
async function persona(browser, token, viewport = { width: 1360, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript((t) => { window.__t = t; window.google = { accounts: { id: { initialize: (o) => { window.__cb = o.callback; },
    renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__cb({ credential: window.__t }); el.appendChild(b); } } } }; }, token);
  const page = await ctx.newPage(); page.setDefaultTimeout(20_000);
  const apiLog = [];
  page.on('request', (r) => { if (r.url().includes('/api/v1/')) apiLog.push(new URL(r.url()).pathname); });
  await page.goto(FE + '/login'); await page.getByRole('button', { name: 'Mock Google sign-in' }).click(); await page.waitForURL('**/student/dashboard');
  return { ctx, page, apiLog };
}
/** WCAG contrast ratio of an element's text against its (composited) background. */
async function contrast(loc) {
  return loc.evaluate((el) => {
    const rgba = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
    const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
    let bg = { r: 0, g: 0, b: 0, a: 0 }; const layers = [];
    for (let n = el; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c.a > 0) layers.push(c); if (c.a === 1) break; }
    bg = layers.reverse().reduce((acc, c) => over(c, acc), { r: 255, g: 255, b: 255, a: 1 });
    const fg = over(rgba(getComputedStyle(el).color), bg);
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
  });
}
const row = (page, title) => page.locator('main ul[aria-label="Problems"] > li').filter({ has: page.getByText(title, { exact: true }) });

await start('npx', ['tsx', 'tests/e2e-server.ts'], '.', { E2E_NODE_ENV: 'test', E2E_MOCK: '1', LOG_IN_TESTS: '0' }, 'listening on :5100');
await start('npx', ['next', 'start', '-p', '3000'], '../algora-frontend', {}, 'Ready');
const browser = await chromium.launch();
try {
  // ---------------------------------------------------------------- fixtures (clearly named test records)
  const ADMIN = tok('sub-admin', 'admin@example.com', 'Ada Admin'), ST = tok('sub-st', 'asha@x.com', 'Asha Rao');
  await login(ADMIN);
  const college = await api('POST', '/colleges', { name: 'QA Status College', code: 'QASTC' });
  const course = await api('POST', '/courses', { title: 'QA Status Course' });
  const arrays = await api('POST', `/courses/${course._id}/chapters`, { title: 'Arrays' });
  const strings = await api('POST', `/courses/${course._id}/chapters`, { title: 'Strings' });
  const catalog = [['two-sum', 'Two Sum', 1, 'EASY', ['Array', 'Hash Table']], ['valid-anagram', 'Valid Anagram', 242, 'EASY', ['String']],
    ['number-of-islands', 'Number of Islands', 200, 'MEDIUM', ['Graph']], ['climbing-stairs', 'Climbing Stairs', 70, 'EASY', ['Dynamic Programming']], ['reverse-string', 'Reverse String', 344, 'EASY', ['String']]];
  for (const [slug, title, problemNumber, difficulty, topics] of catalog) await api('POST', '/problem-library', { title, problemNumber, url: `https://leetcode.com/problems/${slug}/`, difficulty, topics });
  const resolve = async (input) => (await api('POST', '/problem-library/resolve', { input })).rows.map((r) => r.problem._id);
  await api('POST', `/problem-library/chapters/${arrays._id}/assign`, { ids: await resolve('1 242 200 70') });
  await api('POST', `/problem-library/chapters/${strings._id}/assign`, { ids: await resolve('344') });
  await api('PATCH', `/courses/${course._id}`, { status: 'PUBLISHED' });
  const batch = await api('POST', '/batches', { name: 'QA Status Batch', status: 'ACTIVE', collegeId: college._id });
  await api('POST', `/batches/${batch._id}/courses`, { courseId: course._id });
  await api('POST', `/batches/${batch._id}/chapter-access/bulk`, { courseId: course._id, all: true, isVisible: true });
  await api('PUT', `/batches/${batch._id}/courses/${course._id}/chapters/${arrays._id}/feedback`, { enabled: true });
  await login(ST);
  await api('POST', '/auth/register/student', { idToken: ST, firstName: 'Asha', lastName: 'Rao', rollNumber: 'QA12SS34TS', collegeId: college._id, mobile: '9876543210', leetcodeUsername: 'asha_rao', leetcodeConsent: true });
  await login(ADMIN); await api('POST', `/batches/${batch._id}/enrollments`, { rollNumber: 'QA12SS34TS' });
  const bcId = (await api('GET', `/batches/${batch._id}/courses`)).items[0]._id;
  // Two Sum: two accepted submissions with ids (View submission + history). Valid Anagram: accepted with no id (no link). Reverse String: chapter fully solved.
  await solve('two-sum', '1111111111', new Date(Date.now() - 86_400_000).toISOString());
  await solve('two-sum', '2222222222', new Date().toISOString());
  await solve('valid-anagram', null, new Date().toISOString());
  await solve('reverse-string', '3333333333', new Date().toISOString());
  await login(ST);
  await api('POST', '/leetcode/request-sync', {});
  for (let i = 0; i < 60; i++) { const s = await api('GET', '/leetcode/sync-status'); if (!s.job && s.lastJob?.status === 'SUCCEEDED') break; await sleep(500); }
  const chapterUrl = `${FE}/student/chapters/${arrays._id}?batchCourseId=${bcId}`;

  const s = await persona(browser, ST);
  const { page, apiLog } = s;

  // ---------------------------------------------------------------- chapter list
  await step('chapter: header and rows say Solved / Not solved; Solved only where Algora confirmed it', async () => {
    await page.goto(`${FE}/student/courses/${bcId}`);
    await page.getByRole('heading', { level: 1, name: 'QA Status Course' }).waitFor();
    const before = apiLog.length;
    await page.getByRole('link', { name: /Arrays/ }).click();
    await page.getByRole('heading', { level: 1, name: 'Arrays' }).waitFor();
    await page.getByText('2 of 4 solved').waitFor();
    for (const t of ['Two Sum', 'Valid Anagram']) assert(await row(page, t).getByText('Solved', { exact: true }).isVisible(), `${t} not Solved`);
    for (const t of ['Number of Islands', 'Climbing Stairs']) assert(await row(page, t).getByText('Not solved', { exact: true }).isVisible(), `${t} not "Not solved"`);
    assert(await page.locator('main').getByText(/verified/i).count() === 0, 'student-facing "verified" wording remains');
    await page.waitForTimeout(500);
    const hop = apiLog.slice(before);
    assert(hop.length === 1 && hop[0].startsWith('/api/v1/student/chapters/'), `chapter visit made ${JSON.stringify(hop)}`);
  });
  await step('chapter: Solved badge has a check icon, medium weight and readable contrast in light and dark themes', async () => {
    const badge = row(page, 'Two Sum').getByText('Solved', { exact: true });
    assert(await badge.locator('svg').count() === 1, 'no icon in Solved badge');
    const weight = Number(await badge.evaluate((el) => getComputedStyle(el).fontWeight));
    assert(weight >= 500, `font-weight ${weight}`);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      for (const [t, label] of [['Two Sum', 'Solved'], ['Climbing Stairs', 'Not solved']]) {
        const ratio = await contrast(row(page, t).getByText(label, { exact: true }));
        assert(ratio >= 4.5, `${label} contrast ${ratio} in ${theme}`);
      }
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'system'; });
  });
  await step('chapter: primary action is clear — Solve for unsolved (first one primary), View submission for solved with a link, none when no link', async () => {
    const islands = row(page, 'Number of Islands'), stairs = row(page, 'Climbing Stairs');
    const solveA = islands.getByRole('link', { name: /^Solve Number of Islands/ }), solveB = stairs.getByRole('link', { name: /^Solve Climbing Stairs/ });
    assert(await solveA.getAttribute('target') === '_blank' && await solveA.getAttribute('href') === 'https://leetcode.com/problems/number-of-islands/', 'Solve link');
    assert(/bg-accent/.test(await solveA.getAttribute('class')) && !/bg-accent\b/.test(await solveB.getAttribute('class')), 'only the next unsolved problem should be primary');
    const view = row(page, 'Two Sum').getByRole('link', { name: /^View submission/ });
    assert(await view.getAttribute('href') === 'https://leetcode.com/submissions/detail/2222222222/', `submission link ${await view.getAttribute('href')}`);
    assert(await row(page, 'Two Sum').getByRole('link', { name: /^Solve/ }).count() === 0, 'solved problem still shows Solve');
    const anagram = row(page, 'Valid Anagram');
    assert(await anagram.getByRole('link', { name: /View submission/ }).count() === 0, 'View submission shown without a link');
    assert(await anagram.getByRole('link', { name: 'Open Valid Anagram on LeetCode (opens in a new tab)' }).getAttribute('title') === 'Open Valid Anagram on LeetCode', 'icon link tooltip');
    assert(await anagram.getByRole('button', { name: /Submission history/ }).count() === 0, 'history offered with fewer than two submissions');
    assert(await page.getByText(/pts\b|Solved on|Verified by/).count() === 0, 'repeated dates or per-row points remain');
  });
  await step('chapter: submission history loads only when asked (one request) and lists the synced submissions', async () => {
    const before = apiLog.length;
    const btn = row(page, 'Two Sum').getByRole('button', { name: 'Submission history for Two Sum' });
    assert(await btn.getAttribute('title') === 'Submission history for Two Sum', 'tooltip');
    assert(apiLog.slice(before).filter((p) => p.includes('/student/submissions')).length === 0, 'history read before opening');
    await btn.click();
    const dialog = page.getByRole('dialog', { name: 'Submission history' });
    await dialog.getByRole('link', { name: /View submission on LeetCode/ }).first().waitFor();
    assert(await dialog.getByRole('link', { name: /View submission on LeetCode/ }).count() === 2, 'expected two submissions');
    assert(apiLog.slice(before).filter((p) => p.includes('/student/submissions')).length === 1, 'expected one history read');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });
  await step('chapter: one info icon explains status and points; search, status filter (old URL values), topic tags and feedback still work', async () => {
    await page.getByRole('button', { name: 'How solve status works' }).click();
    await page.getByRole('dialog', { name: 'How solve status works' }).getByText(/Points per solved problem: Easy \d+ · Medium \d+/).waitFor();
    await page.keyboard.press('Escape');
    await page.goto(`${chapterUrl}&status=verified`); await page.getByText('2 of 4 solved').waitFor();
    assert(await page.locator('main ul[aria-label="Problems"] > li').count() === 2, 'status=verified should show 2');
    await page.goto(`${chapterUrl}&status=awaiting`); await page.locator('main ul[aria-label="Problems"] > li').first().waitFor();
    assert(await page.locator('main ul[aria-label="Problems"] > li').count() === 2, 'status=awaiting should show 2');
    await page.goto(chapterUrl); await page.getByText('2 of 4 solved').waitFor();
    await row(page, 'Two Sum').getByRole('button', { name: 'Hash Table' }).click();
    await page.waitForURL(/q=hash/i, { waitUntil: 'commit' });
    assert(await page.locator('main ul[aria-label="Problems"] > li').count() === 1, 'topic tag should filter');
    await page.getByRole('searchbox', { name: 'Search problems' }).fill('islands');
    await page.waitForURL(/q=islands/, { waitUntil: 'commit' });
    assert(await page.locator('main ul[aria-label="Problems"] > li').count() === 1, 'search should filter');
    await page.goto(chapterUrl);
    await page.getByRole('button', { name: 'Give feedback' }).waitFor();
  });
  await step('chapter: pending sync shows Checking… on unsolved rows only (from the status the shell already polls)', async () => {
    await page.route('**/api/v1/leetcode/sync-status', async (route) => {
      const res = await route.fetch(); const j = await res.json();
      j.job = { status: 'QUEUED', trigger: 'MANUAL', delayed: false, queuedAt: new Date().toISOString() };
      await route.fulfill({ response: res, json: j });
    });
    await page.goto(chapterUrl);
    await row(page, 'Climbing Stairs').getByText('Checking…', { exact: true }).waitFor();
    assert(await row(page, 'Two Sum').getByText('Solved', { exact: true }).isVisible(), 'solved row changed while checking');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      const ratio = await contrast(row(page, 'Climbing Stairs').getByText('Checking…', { exact: true }));
      assert(ratio >= 4.5, `Checking… contrast ${ratio} in ${theme}`);
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'system'; });
    await page.unroute('**/api/v1/leetcode/sync-status');
  });
  await step('chapter: when Algora cannot track (account not connected) unsolved rows say Not tracked and one inline message says what to do', async () => {
    await page.route('**/api/v1/leetcode/sync-status', async (route) => {
      const res = await route.fetch(); const j = await res.json();
      j.job = null; j.link = { ...j.link, state: 'UNLINKED' };
      await route.fulfill({ response: res, json: j });
    });
    await page.goto(chapterUrl);
    await row(page, 'Climbing Stairs').getByText('Not tracked', { exact: true }).waitFor();
    assert(await row(page, 'Two Sum').getByText('Solved', { exact: true }).isVisible(), 'solved row changed when untracked');
    await page.getByText('Connect your LeetCode account so Algora can mark problems as solved.').waitFor();
    assert(await page.getByRole('link', { name: 'Connect LeetCode' }).first().isVisible(), 'no way to act');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      const ratio = await contrast(row(page, 'Climbing Stairs').getByText('Not tracked', { exact: true }));
      assert(ratio >= 4.5, `Not tracked contrast ${ratio} in ${theme}`);
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'system'; });
    await page.unroute('**/api/v1/leetcode/sync-status');
  });
  await step('chapter: keyboard reaches each row action in order with a visible focus ring; Enter opens history, Escape closes it', async () => {
    await page.goto(chapterUrl); await page.getByText('2 of 4 solved').waitFor();
    const view = row(page, 'Two Sum').getByRole('link', { name: /^View submission/ });
    await view.focus();
    // Tab forward through the row's secondary actions: Open on LeetCode comes first and Submission history is reachable after it.
    const order = [];
    for (let i = 0; i < 4 && !/Submission history for Two Sum/.test(order.at(-1) ?? ''); i++) {
      await page.keyboard.press('Tab'); order.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent));
    }
    assert(/Open Two Sum on LeetCode/.test(order[0]) && /Submission history for Two Sum/.test(order.at(-1)), `tab order ${JSON.stringify(order)}`);
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    assert(outline !== 'none', 'no visible focus ring');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Submission history' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Submission history' }).waitFor({ state: 'hidden' });
  });
  await step('mobile: same row order, no horizontal scroll, Solve stays visible, secondary actions in a labelled menu', async () => {
    const m = await persona(browser, ST, { width: 390, height: 844 });
    await m.page.goto(chapterUrl); await m.page.getByText('2 of 4 solved').waitFor();
    assert(await m.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'horizontal overflow');
    assert(await row(m.page, 'Climbing Stairs').getByRole('link', { name: /^Solve Climbing Stairs/ }).isVisible(), 'Solve hidden on mobile');
    assert(await row(m.page, 'Two Sum').getByRole('button', { name: 'Submission history for Two Sum' }).isHidden(), 'inline icons should collapse on mobile');
    await row(m.page, 'Two Sum').getByRole('button', { name: 'More actions for Two Sum' }).click();
    const menu = m.page.getByRole('menu', { name: 'More actions for Two Sum' });
    await menu.getByRole('menuitem', { name: 'Open on LeetCode' }).waitFor();
    await menu.getByRole('menuitem', { name: 'Submission history' }).click();
    await m.page.getByRole('dialog', { name: 'Submission history' }).getByRole('link', { name: /View submission on LeetCode/ }).first().waitFor();
    for (const t of ['Two Sum', 'Climbing Stairs']) {
      const box = await row(m.page, t).boundingBox(); assert(box && box.width <= 390, `${t} row wider than the screen`);
    }
    await m.ctx.close();
  });

  // ---------------------------------------------------------------- other student pages
  await step('Home, course, My Learning and Progress use the same Solved wording and badge', async () => {
    await page.goto(`${FE}/student/dashboard`);
    await page.getByText('Solved problems').waitFor();
    await page.getByText('2 of 4 solved').first().waitFor();
    const strRow = page.locator('main li').filter({ has: page.getByText('Strings', { exact: true }) });
    await strRow.getByText('All solved').waitFor();
    assert(await strRow.getByText('All solved').locator('svg').count() === 1, 'All solved badge without icon');
    assert(await page.locator('main').getByText(/\bverified\b/i).count() === 0, 'Home still says verified');
    await page.goto(`${FE}/student/courses/${bcId}`);
    await page.getByText('3 of 5 solved').waitFor();
    await page.locator('main li').filter({ has: page.getByText('Strings', { exact: true }) }).getByText('All solved').waitFor();
    assert(await page.locator('main').getByText(/\bverified\b/i).count() === 0, 'course page still says verified');
    await page.goto(`${FE}/student/courses`);
    await page.getByText('3 of 5 solved').waitFor();
    assert(await page.locator('main').getByText(/\bverified\b/i).count() === 0, 'My Learning still says verified');
    await page.goto(`${FE}/student/progress`);
    await page.getByRole('heading', { name: 'Solved problems' }).waitFor();
    await page.getByText('3 of 5 solved').first().waitFor();
    await page.getByRole('columnheader', { name: 'Solved on' }).waitFor();
    assert(await page.locator('main').getByText(/\bverified\b/i).count() === 0, 'Progress still says verified');
  });
} finally {
  console.log(results.join('\n'));
  console.log(`${results.length - failed} passed, ${failed} failed`);
  await browser.close();
  for (const c of children) c.kill('SIGTERM');
  process.exit(failed ? 1 : 0);
}
