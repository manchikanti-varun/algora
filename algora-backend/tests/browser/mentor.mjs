/**
 * Ask AI browser test: real Next.js app + real Express app + replica-set MongoDB, driven by Chromium.
 * Substitutions: Google sign-in (stubbed button and token check) and the Groq provider (scripted mock, tests/e2e-mentor-server.ts).
 * Covers a student journey (free hint, paid hint, failing-test coaching, failed request with draft recovery, reopen, keyboard, copy,
 * long input, exhausted credits, disabled access, phone layout) and the trainer and Super Admin views of the same usage.
 * Run: node tests/browser/mentor.mjs      Screenshots: E2E_SCREENSHOTS=1      Old UI for "before" shots: BEFORE=1 FE_DIR=<checkout>/algora-frontend
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
const FE = 'http://localhost:3000';
const SHOTS = '../docs/screenshots/ask-ai';
const BEFORE = process.env.BEFORE === '1';
const results = [];
let failed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push(`PASS  ${name} (${Date.now() - t} ms)`); }
  catch (e) {
    failed++; results.push(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`);
    // Keep evidence for a failed step: a screenshot and the visible dialog text.
    const page = globalThis.__page;
    if (page && process.env.E2E_DEBUG === '1') {
      await page.screenshot({ path: `/tmp/mentor-fail-${failed}.png` }).catch(() => {});
      console.log(`--- ${name}\n${(await page.locator('dialog[open]').innerText().catch(() => 'no dialog')).slice(-900)}`);
    }
  }
};
const assert = (c, m) => { if (!c) throw new Error(m); };
const tok = (sub, email, name) => `tok|${sub}|${email}|${name}`;
const control = (path) => fetch(`http://127.0.0.1:5198${path}`).then((r) => r.text());
function start(cmd, args, cwd, env, ready) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const on = (d) => { out += d; if (out.includes(ready)) resolve(p); };
    p.logs = () => out;
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (c) => reject(new Error(`${cmd} exited ${c}: ${out.slice(-500)}`)));
    setTimeout(() => reject(new Error(`timeout starting ${cmd}: ${out.slice(-500)}`)), 150_000);
  });
}
async function persona(browser, idToken, viewport = { width: 1360, height: 900 }) {
  const ctx = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript((t) => {
    window.__idToken = t;
    window.google = { accounts: { id: {
      initialize: (o) => { window.__gisCb = o.callback; },
      renderButton: (el) => { const b = document.createElement('button'); b.textContent = 'Mock Google sign-in'; b.onclick = () => window.__gisCb({ credential: window.__idToken }); el.appendChild(b); },
      prompt: () => {}, cancel: () => {}, disableAutoSelect: () => {},
    } } };
  }, idToken);
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  return { ctx, page };
}
const shot = (page, name) => (process.env.E2E_SCREENSHOTS === '1' ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
const signIn = async (page, path) => {
  await page.goto(`${FE}${path}`);
  await page.getByRole('button', { name: 'Mock Google sign-in' }).first().click();
};
fs.mkdirSync(SHOTS, { recursive: true });
const be = await start('npx', ['tsx', 'tests/e2e-mentor-server.ts'], '.', { E2E_FRONTEND_URL: FE }, 'mentor demo ready');
const fe = await start('npx', ['next', 'dev', '-p', '3000'], process.env.FE_DIR ?? '../algora-frontend', {}, 'Ready');
const browser = await chromium.launch();
const seed = JSON.parse(fs.readFileSync('/tmp/mentor-seed.json', 'utf8'));
const chapterUrl = `/student/chapters/${seed.chapterId}?batchCourseId=${seed.batchCourseId}`;
const dialog = (page) => page.locator('dialog[open]');
const credits = (page) => dialog(page).getByRole('button', { name: /credits left today/ });
const send = (page) => dialog(page).getByRole('button', { name: /^(Send|Get hint|All hints used)/ });
const consent = (page) => dialog(page).getByRole('checkbox', { name: /sent to an AI provider/ });
const mode = (page, name) => dialog(page).getByRole('group', { name: 'Type of help' }).getByRole('button', { name, exact: true });
const noOverflow = async (page, what) => assert(await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return document.documentElement.scrollWidth <= innerWidth && (!d || d.scrollWidth <= d.clientWidth + 1); }), `${what} overflows horizontally`);
try {
  const student = await persona(browser, tok('sub-student', 'asha@x.com', 'Asha Rao'));
  const page = student.page;
  globalThis.__page = page;
  if (process.env.E2E_DEBUG === '1') page.on('response', async (r) => { if (r.url().includes('/messages') && r.status() >= 400) console.log('RESP', r.status(), await r.text().catch(() => '')); });
  await signIn(page, '/login');
  await page.waitForURL('**/student/**');
  if (BEFORE) {
    await page.goto(`${FE}${chapterUrl}&ai=${seed.problemId}`);
    await dialog(page).getByRole('heading', { name: /AI Mentor/ }).waitFor();
    await shot(page, 'before-desktop');
    const phone = await persona(browser, tok('sub-student', 'asha@x.com', 'Asha Rao'), { width: 375, height: 812 });
    await signIn(phone.page, '/login');
    await phone.page.waitForURL('**/student/**');
    await phone.page.goto(`${FE}${chapterUrl}&ai=${seed.problemId}`);
    await dialog(phone.page).getByRole('heading', { name: /AI Mentor/ }).waitFor();
    await shot(phone.page, 'before-mobile');
    console.log('before screenshots saved');
    await browser.close(); fe.kill(); be.kill(); process.exit(0);
  }
  await step('?ai= deep link opens the mentor with problem, language, credits and the four starting actions', async () => {
    await page.goto(`${FE}${chapterUrl}&ai=${seed.problemId}`);
    await dialog(page).getByRole('heading', { name: 'Ask AI', level: 2 }).waitFor();
    await dialog(page).getByText('#1 · Two Sum').waitFor();
    await dialog(page).getByText('Java', { exact: true }).first().waitFor();
    await credits(page).filter({ hasText: '10 of 10' }).waitFor();
    for (const name of ['Get a hint', 'Get started', 'Debug my code', 'Failing tests']) await mode(page, name).waitFor();
    await dialog(page).getByRole('button', { name: /More help/ }).waitFor();
    assert((await mode(page, 'Get a hint').getAttribute('aria-pressed')) === 'true', 'hint is not the default action');
    await send(page).filter({ hasText: 'Get hint 1 · Free' }).waitFor();
    assert(await send(page).isDisabled(), 'send is enabled before consent');
    await shot(page, 'student-open-desktop');
  });
  await step('published hint is free: no credit used, labelled, next hint shows its cost', async () => {
    await consent(page).check();
    await send(page).click();
    await dialog(page).getByText('Published hint · Free').waitFor();
    await credits(page).filter({ hasText: '10 of 10' }).waitFor();
    await send(page).filter({ hasText: 'Get hint 2 · 1 credit' }).waitFor();
    await dialog(page).getByText('Hint 1 of 4 · Understanding').waitFor();
    await shot(page, 'student-free-hint');
  });
  await step('second hint is an AI reply that costs exactly one credit and offers follow-ups', async () => {
    await send(page).click();
    await dialog(page).getByText('Hint 2 of 4 · Observation').waitFor();
    await credits(page).filter({ hasText: '9 of 10' }).waitFor();
    await dialog(page).getByRole('group', { name: 'Suggested next steps' }).getByRole('button', { name: /Show hint 3/ }).waitFor();
    await dialog(page).getByText('Your next step').last().waitFor();
  });
  await step('failing-test coaching shows only the test fields, marks a likely cause and renders inline code', async () => {
    await mode(page, 'Failing tests').click();
    assert(!(await dialog(page).getByLabel('Compiler message').count()), 'compiler field shown for failing tests');
    await dialog(page).getByLabel('Your code').fill('int[] f(int[] a, int t) {\n  Map<Integer,Integer> seen = new HashMap<>();\n  for (int i = 0; i < a.length; i++) { seen.put(a[i], i); if (seen.containsKey(t - a[i])) return new int[]{seen.get(t - a[i]), i}; }\n  return null;\n}');
    await dialog(page).getByLabel('Failing input (optional)').fill('[3,3], target 6');
    await dialog(page).getByLabel('Expected output (optional)').fill('[0,1]');
    await dialog(page).getByLabel('Your output (optional)').fill('[1,1]');
    await send(page).click();
    await dialog(page).getByText('Likely cause').waitFor();
    await dialog(page).locator('code', { hasText: '[3, 3]' }).first().waitFor();
    await credits(page).filter({ hasText: '8 of 10' }).waitFor();
    await shot(page, 'student-failing-test-reply');
  });
  await step('a failed request keeps the draft, charges nothing, and Try again charges once', async () => {
    await mode(page, 'Debug my code').click();
    assert((await dialog(page).getByLabel('Your code').inputValue()).includes('seen.put'), 'code draft lost when switching modes');
    await control('/fail?n=1');
    await send(page).click();
    await dialog(page).getByRole('alert').filter({ hasText: 'You were not charged' }).waitFor();
    await dialog(page).getByRole('alert').getByText('Your draft is saved').waitFor();
    await credits(page).filter({ hasText: '8 of 10' }).waitFor();
    assert((await dialog(page).getByLabel('Your code').inputValue()).includes('seen.put'), 'code draft lost after failure');
    await shot(page, 'student-failed-request');
    await control('/ok');
    await dialog(page).getByRole('button', { name: 'Try again' }).click();
    await credits(page).filter({ hasText: '7 of 10' }).waitFor();
    await dialog(page).getByRole('alert').waitFor({ state: 'detached' });
  });
  await step('closing and reopening keeps the draft and the conversation', async () => {
    // After a reply the form folds so the reply has the space. The draft is one click away.
    await dialog(page).getByRole('button', { name: 'Edit details' }).click();
    await dialog(page).getByLabel('Your code').fill('int draftMarker = 42;');
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await dialog(page).getByLabel('Conversation history').waitFor();
    await mode(page, 'Debug my code').click();
    assert((await dialog(page).getByLabel('Your code').inputValue()) === 'int draftMarker = 42;', 'draft not restored');
    assert(await dialog(page).getByRole('article').count() >= 3, 'earlier replies not shown');
  });
  await step('keyboard: modes are buttons with pressed state and More help opens a menu', async () => {
    await mode(page, 'Get started').focus();
    await page.keyboard.press('Enter');
    await dialog(page).locator('button[aria-pressed="true"]', { hasText: 'Get started' }).waitFor({ timeout: 3000 }).catch(() => { throw new Error('Enter did not select the mode'); });
    // Selecting a help type moves focus to its first field. Let that settle before opening the menu.
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await page.waitForTimeout(150);
    await dialog(page).getByRole('button', { name: /More help/ }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.activeElement?.closest('[role=menu]'));
    assert((await page.evaluate(() => document.activeElement?.textContent)).includes('Compilation error'), 'focus is not on the first menu item');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
    assert(await dialog(page).isVisible(), 'Escape in the menu closed the whole dialog');
    assert(await dialog(page).getByRole('button', { name: /More help/ }).evaluate((el) => el === document.activeElement), 'focus did not return to More help');
  });
  await step('concept reply shows a copyable code example', async () => {
    await dialog(page).getByRole('button', { name: /More help/ }).click();
    await page.getByRole('menuitem', { name: 'Explain a concept' }).click();
    await dialog(page).getByLabel('Which concept?').fill('hash map lookups');
    // Consent is asked again after the mentor is reopened.
    assert(!(await consent(page).isChecked()), 'consent carried over after reopening');
    await consent(page).check();
    await send(page).click();
    await dialog(page).getByText('Small example').waitFor();
    // The question is cleared after sending. It is required here, so the form stays open on that field instead of folding.
    assert((await dialog(page).getByLabel('Which concept?').inputValue()) === '', 'question not cleared after the reply');
    await dialog(page).getByRole('button', { name: 'Copy code' }).last().click();
    await dialog(page).getByText('Copied').waitFor();
    assert((await page.evaluate(() => navigator.clipboard.readText())).includes('ages = {'), 'clipboard does not hold the example');
  });
  await step('very long pasted code and long lines do not break the layout', async () => {
    await mode(page, 'Debug my code').click();
    await dialog(page).getByLabel('Your code').fill(`// ${'x'.repeat(9000)}\n${'int a = 0;\n'.repeat(300)}`);
    await dialog(page).getByText(/characters/).first().waitFor();
    await noOverflow(page, 'dialog with long code');
    assert(await send(page).isVisible(), 'send button not reachable');
    await shot(page, 'student-long-input');
  });
  await step('out of credits: paid actions stop with the reset time, free hints stay open', async () => {
    await page.keyboard.press('Escape');
    await control('/daily?n=1');
    await page.reload();
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await credits(page).filter({ hasText: '0 of 1' }).waitFor();
    await dialog(page).getByText(/Credits reset at .* IST/).first().waitFor();
    await mode(page, 'Debug my code').click();
    assert(await send(page).isDisabled(), 'paid send enabled with no credits');
    await dialog(page).getByText(/out of credits for today/).first().waitFor();
    await shot(page, 'student-out-of-credits');
    await control('/daily?n=10');
  });
  await step('chapter access off: history stays readable and nothing can be sent', async () => {
    await page.keyboard.press('Escape');
    await control('/chapter-ai?on=0');
    await page.reload();
    await page.getByRole('button', { name: /AI history for Two Sum/ }).click();
    await dialog(page).getByText(/turned off for this chapter/).waitFor();
    assert(await dialog(page).getByRole('article').count() >= 3, 'history not readable');
    assert(!(await dialog(page).getByRole('form', { name: 'Ask for help' }).count()), 'composer visible while disabled');
    await shot(page, 'student-access-off');
    await control('/chapter-ai?on=1');
  });
  await step('problem-details hint link opens the mentor on Get a hint', async () => {
    await page.keyboard.press('Escape');
    await page.reload();
    await page.getByRole('button', { name: 'Details for Two Sum' }).click();
    await page.getByRole('button', { name: 'Open hints in Ask AI' }).click();
    await dialog(page).getByRole('heading', { name: 'Ask AI', level: 2 }).waitFor();
    await dialog(page).locator('button[aria-pressed="true"]', { hasText: 'Get a hint' }).waitFor();
    await dialog(page).getByText('Hint progress', { exact: false }).count();
  });
  const phone = await persona(browser, tok('sub-student', 'asha@x.com', 'Asha Rao'), { width: 375, height: 812 });
  await step('phone layout: no horizontal scroll, composer and send reachable, history shown', async () => {
    await signIn(phone.page, '/login');
    await phone.page.waitForURL('**/student/**');
    await phone.page.goto(`${FE}${chapterUrl}&ai=${seed.problemId}`);
    await dialog(phone.page).getByRole('heading', { name: 'Ask AI', level: 2 }).waitFor();
    await noOverflow(phone.page, 'phone dialog');
    await mode(phone.page, 'Failing tests').click();
    await send(phone.page).scrollIntoViewIfNeeded();
    const box = await send(phone.page).boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 375, 'send button is cut off on a phone');
    await shot(phone.page, 'student-mobile');
  });
  const trainer = await persona(browser, tok('sub-trainer', 'rahul@x.com', 'Rahul Sharma'));
  await step('trainer sees credits, free hints and active students for the batch, with chapter toggles', async () => {
    await signIn(trainer.page, '/trainer/login');
    await trainer.page.waitForURL('**/manage/**');
    await trainer.page.goto(`${FE}/manage/batches/${seed.batchId}/ask-ai`);
    await trainer.page.getByText('Daily credits per student').first().waitFor();
    await trainer.page.getByText('Free published hints').first().waitFor();
    await trainer.page.getByText('1 / 1').first().waitFor();
    await trainer.page.getByRole('switch', { name: /Ask AI for Hash maps/ }).waitFor();
    await shot(trainer.page, 'trainer-ask-ai');
  });
  const admin = await persona(browser, tok('sub-admin', 'admin@example.com', 'Ada Admin'));
  await step('Super Admin sees credits separately from provider calls, key health and can preview a top-up', async () => {
    await signIn(admin.page, '/trainer/login');
    await admin.page.waitForURL('**/manage/**');
    await admin.page.goto(`${FE}/manage/ai-management`);
    await admin.page.getByRole('tab', { name: 'Student credits' }).click();
    await admin.page.getByText('Credits consumed').waitFor();
    await admin.page.getByText('Provider requests').waitFor();
    await admin.page.getByText('gsk_…xxxx', { exact: false }).first().waitFor();
    await shot(admin.page, 'admin-credits');
    await admin.page.getByRole('tab', { name: 'Credit limits & top-ups' }).click();
    await admin.page.getByText('Effective daily credits by batch').waitFor();
    await admin.page.getByRole('combobox', { name: 'Batch' }).click();
    await admin.page.getByRole('option', { name: /Batch 2026 A/ }).click();
    await admin.page.getByLabel('Reason (kept in the audit log)').fill('Revision week before the test');
    await admin.page.getByRole('button', { name: 'Preview who is affected' }).click();
    await admin.page.getByText(/1 student gets \+5 credits/).waitFor();
    await shot(admin.page, 'admin-topup-preview');
    await admin.page.getByRole('button', { name: 'Confirm top-up' }).click();
    await admin.page.getByText('Top-up added').waitFor();
  });
} finally {
  if (process.env.E2E_DEBUG === '1') console.log(`--- backend log\n${be.logs().split('\n').filter((line) => /messages/.test(line)).slice(-12).join('\n').slice(-2500)}`);
  console.log(results.join('\n'));
  await browser.close();
  fe.kill();
  be.kill();
}
process.exit(failed ? 1 : 0);
