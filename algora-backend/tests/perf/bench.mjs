/**
 * PERFORMANCE HARNESS ONLY. Never run against a shared or production database: it starts its own throw-away MongoDB.
 *
 * node tests/perf/bench.mjs   (run from algora-backend; the tree it is run from decides which code is measured)
 *   BENCH_LABEL=before|after   name of the result file (/tmp/algora-bench-<label>.json)
 *   BENCH_RTT_MS=70            network round trip added to every MongoDB query (API Singapore <-> Atlas Mumbai is about 60-70)
 *   BENCH_STUDENTS=300         seeded students
 *   BENCH_SECONDS=60           steady-state mix duration
 *
 * Two API replicas (ports 5301 and 5302) share one database, and every request goes to a random replica, like the Railway edge.
 * It reports API latency per flow (idle, synchronized burst, steady mix), database commands per request, and the leaderboard
 * cache behaviour. The synthetic network delay reproduces round-trip cost; it does not model Atlas M10 compute or storage.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const LABEL = process.env.BENCH_LABEL ?? 'run';
const N = Number(process.env.BENCH_STUDENTS ?? 300);
const SECONDS = Number(process.env.BENCH_SECONDS ?? 60);
const RTT = Number(process.env.BENCH_RTT_MS ?? 70);
const PORTS = [5301, 5302];
const ORIGIN = 'http://localhost:3000';
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const stat = (a) => ({ n: a.length, p50: pct(a, 50), p95: pct(a, 95), p99: pct(a, 99), max: a.length ? Math.max(...a) : null });
const round = (v) => (v == null ? null : Math.round(v));
function launch(cmd, args, env, ready, name) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(p);
    let out = '';
    const on = (d) => { out += d; const m = out.match(ready); if (m) resolve({ p, match: m }); };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (c) => reject(new Error(`${name} exited ${c}: ${out.slice(-600)}`)));
    setTimeout(() => reject(new Error(`timeout starting ${name}: ${out.slice(-600)}`)), 240_000);
  });
}
process.on('exit', () => children.forEach((c) => c.kill('SIGTERM')));
const db = await launch('npx', ['tsx', 'tests/perf/bench-db.ts'], { BENCH_RTT_MS: String(RTT), BENCH_STUDENTS: String(N) }, /BENCH_READY direct=(\S+) uri=(\S+) counts=(\S+) rtt=(\d+)/, 'bench-db');
const [, , URI, COUNTS] = db.match;
console.log(`database ready (rtt ${RTT} ms): ${COUNTS}`);
await Promise.all(PORTS.map(async (port) => {
  const replica = spawn('npx', ['tsx', 'tests/perf/bench-server.ts'], { env: { ...process.env, PORT: String(port), MONGODB_URI: URI }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(replica);
  let out = ''; replica.stdout.on('data', (d) => (out += d)); replica.stderr.on('data', (d) => (out += d));
  let exited = false; replica.on('exit', () => { exited = true; });
  for (let i = 0; i < 480; i++) {
    if (exited) throw new Error(`replica ${port} exited: ${out.slice(-600)}`);
    const ready = await fetch(`http://127.0.0.1:${port}/ready`).then((r) => r.json()).then((j) => j.ready && fetch(`http://127.0.0.1:${port + 1000}`).then(() => true), () => false).catch(() => false);
    if (ready) return;
    await sleep(500);
  }
  throw new Error(`replica ${port} did not become ready: ${out.slice(-600)}`);
}));
await sleep(500);
console.log(`replicas ready on ${PORTS.join(', ')}`);
const base = () => `http://127.0.0.1:${PORTS[Math.floor(Math.random() * PORTS.length)]}/api/v1`;
const commands = async () => (await Promise.all(PORTS.map(async (p) => (await (await fetch(`http://127.0.0.1:${p + 1000}`)).json()).commands))).reduce((a, b) => a + b, 0);
const lat = {}; const parts = {};
function record(label, ms, timing, status) {
  (lat[label] ??= []).push(ms);
  if (status >= 400 && status !== 429) (lat[`${label} [HTTP ${status}]`] ??= []).push(ms);
  if (timing) for (const [k, v] of Object.entries(timing)) ((parts[label] ??= {})[k] ??= []).push(v);
}
const parseTiming = (h) => (h ? Object.fromEntries(h.split(',').map((x) => { const [k, d] = x.trim().split(';dur='); return [k, Number(d)]; })) : null);
async function call(s, label, method, path, body, { baseUrl, keep = true } = {}) {
  const headers = { origin: ORIGIN, cookie: s.cookie };
  if (body) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['x-csrf-token'] = s.csrf;
  const t = performance.now();
  const r = await fetch(`${baseUrl ?? base()}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) }).catch(() => null);
  const ms = performance.now() - t;
  if (!r) { if (keep) record(label, ms, null, 0); return { status: 0, ms, json: null }; }
  const json = await r.json().catch(() => null);
  const timing = parseTiming(r.headers.get('server-timing'));
  if (keep) record(label, ms, timing, r.status);
  return { status: r.status, ms, json, timing };
}
async function login(sub, email, name, label = 'POST /auth/google') {
  const t = performance.now();
  const r = await fetch(`${base()}/auth/google`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ idToken: `tok|${sub}|${email}|${name}` }) });
  const j = await r.json();
  record(label, performance.now() - t, null, r.status);
  return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: j.csrfToken, ms: performance.now() - t };
}
const result = { label: LABEL, rttMs: RTT, students: N, counts: COUNTS };
// ---------------------------------------------------------------------------------------------------------- page flows
// The browser's request graph for each page, so "time until the page content is visible" is measured, not just one endpoint.
// A newer backend answers the rank and the practice card separately; an older one has them inside /student/dashboard.
let SPLIT = false;
const timeIt = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t; };
async function pageDashboard(s, tag) {
  const t = performance.now();
  const d = await call(s, `${tag} GET /student/dashboard`, 'GET', `/student/dashboard?batchCourseId=${s.bc}`);
  lat[`PAGE ${tag} dashboard: content visible`] = [...(lat[`PAGE ${tag} dashboard: content visible`] ?? []), performance.now() - t];
  // The page asks for the rank and the practice card once its content has arrived.
  if (SPLIT) await Promise.all([call(s, `${tag} secondary GET /student/rank`, 'GET', `/student/rank?batchCourseId=${s.bc}`), call(s, `${tag} secondary GET /student/practice`, 'GET', '/student/practice')]);
  lat[`PAGE ${tag} dashboard: rank and practice card loaded`] = [...(lat[`PAGE ${tag} dashboard: rank and practice card loaded`] ?? []), performance.now() - t];
  return d;
}
async function pageLeaderboard(s, tag) {
  const t = performance.now();
  if (SPLIT) await Promise.all([call(s, `${tag} GET /student/contexts`, 'GET', '/student/contexts'), call(s, `${tag} GET /student/leaderboard`, 'GET', `/student/leaderboard?batchCourseId=${s.bc}&page=1&pageSize=25`)]);
  else { await call(s, `${tag} GET /student/dashboard (picker)`, 'GET', `/student/dashboard?batchCourseId=${s.bc}`); await call(s, `${tag} GET /student/leaderboard`, 'GET', `/student/leaderboard?batchCourseId=${s.bc}&page=1&pageSize=25`); }
  (lat[`PAGE ${tag} leaderboard: content visible`] ??= []).push(performance.now() - t);
}
async function pageSimple(s, tag, name, path) {
  const t = performance.now();
  await call(s, `${tag} GET ${name}`, 'GET', path);
  (lat[`PAGE ${tag} ${name}: content visible`] ??= []).push(performance.now() - t);
}
const pageChapter = (s, tag) => pageSimple(s, tag, 'chapter', `/student/chapters/${s.chapter}?batchCourseId=${s.bc}`);
const pageAttendance = (s, tag) => pageSimple(s, tag, 'attendance', '/student/attendance');
const pageQr = (s, tag) => pageSimple(s, tag, 'attendance QR', '/student/attendance/qr');
// ---------------------------------------------------------------------------------------------------------- A. login burst
console.log('A. synchronized login burst');
const students = new Array(N);
const burstStart = performance.now();
const loginToDashboard = [];
await Promise.all(Array.from({ length: N }, async (_, i) => {
  const s = await login(`s${i}`, `s${i}@bench.test`, `Student ${i}`, 'burst POST /auth/google');
  students[i] = s;
  // What the browser does next: the dashboard and the sync status load in parallel; the page is usable when the dashboard is back.
  const [d] = await Promise.all([
    call(s, 'burst GET /student/dashboard (first load)', 'GET', '/student/dashboard'),
    call(s, 'burst GET /leetcode/sync-status', 'GET', '/leetcode/sync-status'),
  ]);
  s.bc = d.json.selected.batchCourseId; s.chapter = d.json.chapters[0].chapterId;
  const split = !('batchRank' in (d.json.summary ?? {}));
  SPLIT = split;
  loginToDashboard.push(s.ms + d.ms);
  if (split) await Promise.all([call(s, 'burst secondary GET /student/rank', 'GET', `/student/rank?batchCourseId=${s.bc}`), call(s, 'burst secondary GET /student/practice', 'GET', '/student/practice')]);
}));
lat['burst login -> dashboard visible'] = loginToDashboard;
result.loginBurstTotalMs = round(performance.now() - burstStart);
result.splitDashboard = SPLIT;
console.log(`rank and practice are ${SPLIT ? 'separate requests' : 'inside /student/dashboard'}`);
// ---------------------------------------------------------------------------------------------------------- B. idle, one student at a time
console.log('B. single requests on an idle system (database commands per request)');
const perRequest = {};
const idleCases = [
  ['GET /student/dashboard', (s) => `/student/dashboard?batchCourseId=${s.bc}`],
  ['GET /student/courses', () => '/student/courses'],
  ['GET /student/chapters/:id', (s) => `/student/chapters/${s.chapter}?batchCourseId=${s.bc}`],
  ['GET /student/leaderboard', (s) => `/student/leaderboard?batchCourseId=${s.bc}`],
  ['GET /student/attendance', () => '/student/attendance'],
  ['GET /student/attendance/qr', () => '/student/attendance/qr'],
  ['GET /leetcode/sync-status', () => '/leetcode/sync-status'],
];
if (SPLIT) idleCases.push(['GET /student/rank', (s) => `/student/rank?batchCourseId=${s.bc}`], ['GET /student/practice', () => '/student/practice'], ['GET /student/contexts', () => '/student/contexts']);
for (const [label, path] of idleCases) {
  for (let i = 0; i < 24; i++) {
    const s = students[(i * 11 + 3) % N];
    const port = PORTS[i % PORTS.length];
    if (i === 0 || i === 1) await sleep(11_500); // let the caches expire so the first request on each replica is a miss
    const before = await commands();
    const r = await call(s, `idle ${label}`, 'GET', path(s), undefined, { baseUrl: `http://127.0.0.1:${port}/api/v1` });
    const used = (await commands()) - before - 0;
    (perRequest[label] ??= []).push({ ms: r.ms, cmds: used, miss: i < 2 });
  }
}
result.idle = Object.fromEntries(Object.entries(perRequest).map(([label, rows]) => {
  const warm = rows.slice(2); const cold = rows.slice(0, 2);
  return [label, { coldMs: cold.map((r) => round(r.ms)), coldCommands: cold.map((r) => r.cmds), warm: stat(warm.map((r) => r.ms)), warmCommands: stat(warm.map((r) => r.cmds)).p50 }];
}));
// ---------------------------------------------------------------------------------------------------------- C. synchronized bursts
console.log('C. synchronized bursts of all students');
async function burst(label, path) {
  await Promise.all(students.map((s) => call(s, `burst ${label}`, 'GET', path(s))));
}
await sleep(11_500);
await Promise.all(students.map((s) => pageDashboard(s, 'burst cold')));
await Promise.all(students.map((s) => pageDashboard(s, 'burst warm')));
await sleep(11_500);
await Promise.all(students.map((s) => pageLeaderboard(s, 'burst cold')));
await Promise.all(students.map((s) => pageLeaderboard(s, 'burst warm')));
await Promise.all(students.map((s) => pageChapter(s, 'burst')));
await Promise.all(students.map((s) => pageSimple(s, 'burst', 'courses', '/student/courses')));
// ---------------------------------------------------------------------------------------------------------- D. attendance burst with a trainer write
console.log('D. attendance burst while a session is finalized');
const admin = await login('sub-admin', 'admin@example.com', 'Admin', 'admin POST /auth/google');
const batches = (await call(admin, 'setup', 'GET', '/batches?pageSize=10', undefined, { keep: false })).json.items.sort((a, b) => a.name.localeCompare(b.name));
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const rolls = students.map((_, i) => `B${String(i).padStart(9, '0')}`);
const scanned = rolls.filter((_, i) => i % 2 === 0 && i % 10 !== 0); // batch 1 students present, a few absent
const csv = ['rollNumber,scannedAt', ...scanned.map((r, i) => `${r},${today} 09:${String(10 + (i % 40)).padStart(2, '0')}:00`)].join('\n');
const scanned2 = rolls.filter((_, i) => i % 2 === 1 && i % 10 !== 1);
const csv2 = ['rollNumber,scannedAt', ...scanned2.map((r, i) => `${r},${today} 14:${String(10 + (i % 40)).padStart(2, '0')}:00`)].join('\n');
{ // the trainer's action on an idle system: how long until the confirmation, and how many database commands
  const c0 = await commands();
  const idleWrite = await call(admin, 'idle admin POST /attendance/sessions (finalize 150 scans)', 'POST', '/attendance/sessions', { batchId: batches[1]._id, attendanceDate: today, sessionType: 'AFTERNOON', attendanceTime: '14:00', csv: csv2, finalize: true });
  result.idleFinalize = { status: idleWrite.status, ms: round(idleWrite.ms), commands: (await commands()) - c0 };
}
const before = (await call(students[2], 'setup', 'GET', '/student/attendance', undefined, { keep: false })).json.summary;
const attendanceReads = Promise.all(students.flatMap((s) => [pageAttendance(s, 'burst'), pageQr(s, 'burst')]));
const write = call(admin, 'admin POST /attendance/sessions (finalize 150 scans)', 'POST', '/attendance/sessions', { batchId: batches[0]._id, attendanceDate: today, sessionType: 'MORNING', attendanceTime: '09:30', csv, finalize: true });
const [w] = await Promise.all([write, attendanceReads]);
const after = (await call(students[2], 'setup', 'GET', '/student/attendance', undefined, { keep: false })).json.summary;
result.attendance = { writeStatus: w.status, studentBefore: before.eligible, studentAfter: after.eligible, presentAfter: after.present, shownImmediately: after.eligible === before.eligible + 1 };
// ---------------------------------------------------------------------------------------------------------- E. action confirmation
console.log('E. Update progress action');
const action = [];
for (let i = 0; i < 20; i++) {
  const s = students[(100 + i) % N];
  const c0 = await commands();
  const r = await call(s, 'POST /leetcode/request-sync (Update progress)', 'POST', '/leetcode/request-sync', {});
  action.push({ status: r.status, queued: r.json?.sync?.job?.status ?? null, cmds: (await commands()) - c0 });
}
result.action = { accepted: action.filter((a) => a.status === 202).length, jobVisibleInResponse: action.filter((a) => a.queued).length, total: action.length, commandsPerRequest: pct(action.map((a) => a.cmds), 50) };
// ---------------------------------------------------------------------------------------------------------- F. steady-state mix
console.log(`F. steady-state mix, ${N} students for ${SECONDS}s`);
const until = Date.now() + SECONDS * 1000;
const rampMs = Math.min(15_000, SECONDS * 250);
const mixStart = Date.now();
let requests = 0;
const tick = async (s, label, path, body, method = 'GET') => { requests++; return call(s, `mix ${label}`, method, path, body); };
await Promise.all(students.map(async (s, i) => {
  await sleep((i / N) * rampMs);
  while (Date.now() < until) {
    requests += SPLIT ? 3 : 1; await pageDashboard(s, 'mix');
    await sleep(1500 + Math.random() * 3500);
    requests++; await tick(s, 'GET /student/courses', '/student/courses');
    await sleep(1000 + Math.random() * 3000);
    requests++; await pageChapter(s, 'mix');
    await sleep(1500 + Math.random() * 3500);
    if (i % 3 === 0) { requests += 2; await pageLeaderboard(s, 'mix'); await sleep(1000 + Math.random() * 2500); }
    if (i % 5 === 0) { requests++; await pageAttendance(s, 'mix'); await sleep(1000 + Math.random() * 2000); }
    if (i % 4 === 0) await tick(s, 'GET /leetcode/sync-status', '/leetcode/sync-status');
    await sleep(3000 + Math.random() * 4000);
  }
}));
result.mix = { seconds: SECONDS, requests, rps: Math.round((requests / ((Date.now() - mixStart) / 1000)) * 10) / 10 };
// ---------------------------------------------------------------------------------------------------------- report
const rows = Object.entries(lat).filter(([k]) => !k.startsWith('setup') && !k.startsWith('warmup'));
result.latencyMs = Object.fromEntries(rows.map(([k, a]) => [k, Object.fromEntries(Object.entries(stat(a)).map(([x, v]) => [x, round(v)]))]));
result.serverParts = Object.fromEntries(Object.entries(parts).map(([k, ps]) => [k, Object.fromEntries(Object.entries(ps).map(([name, a]) => [name, { p50: round(pct(a, 50)), p95: round(pct(a, 95)), max: round(Math.max(...a)) }]))]));
const board = parts['mix GET /student/dashboard'] && Object.entries(parts['mix GET /student/dashboard']).find(([k]) => /batchBoard|\.board|rank/i.test(k));
if (board) { const a = board[1]; result.dashboardBoardWait = { part: board[0], requests: a.length, over50ms: a.filter((v) => v > 50).length, p95: round(pct(a, 95)), max: round(Math.max(...a)) }; }
fs.writeFileSync(`/tmp/algora-bench-${LABEL}.json`, JSON.stringify(result, null, 2));
console.log(`\n=== ${LABEL}: ${N} students, rtt ${RTT} ms, 2 replicas ===`);
console.log('request'.padEnd(64), 'n'.padStart(6), 'p50'.padStart(7), 'p95'.padStart(7), 'p99'.padStart(7), 'max'.padStart(7));
for (const [k, s] of Object.entries(result.latencyMs)) console.log(k.padEnd(64), String(s.n).padStart(6), `${s.p50}`.padStart(7), `${s.p95}`.padStart(7), `${s.p99}`.padStart(7), `${s.max}`.padStart(7));
console.log('\nidle requests (cold = first request on each replica after the caches expired):');
for (const [k, v] of Object.entries(result.idle)) console.log(' ', k.padEnd(30), `cold ${v.coldMs.join('/')} ms (${v.coldCommands.join('/')} cmds)`.padEnd(34), `warm p50 ${round(v.warm.p50)} ms, p95 ${round(v.warm.p95)} ms, ${v.warmCommands} cmds`);
console.log('\nattendance write:', JSON.stringify(result.attendance), ' action:', JSON.stringify(result.action), ' mix:', JSON.stringify(result.mix));
if (result.dashboardBoardWait) console.log('dashboard leaderboard wait:', JSON.stringify(result.dashboardBoardWait));
console.log(`results: /tmp/algora-bench-${LABEL}.json`);
process.exit(0);
