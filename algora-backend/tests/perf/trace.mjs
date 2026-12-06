/** Prints the MongoDB commands one request sends. node tests/perf/trace.mjs "GET /student/attendance" ... (uses bench-db + one replica) */
import { spawn } from 'node:child_process';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = []; process.on('exit', () => kids.forEach((k) => k.kill('SIGTERM')));
const db = await new Promise((resolve, reject) => {
  const p = spawn('npx', ['tsx', 'tests/perf/bench-db.ts'], { env: { ...process.env, BENCH_RTT_MS: '0', BENCH_STUDENTS: '20' }, stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(p);
  let out = ''; p.stdout.on('data', (d) => { out += d; const m = out.match(/uri=(\S+) counts/); if (m) resolve(m[1]); }); p.stderr.on('data', (d) => (out += d));
  setTimeout(() => reject(new Error(out.slice(-500))), 120_000);
});
const port = 5391;
const srv = spawn('npx', ['tsx', 'tests/perf/bench-server.ts'], { env: { ...process.env, PORT: String(port), MONGODB_URI: db }, stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(srv);
for (let i = 0; i < 240; i++) { const ok = await fetch(`http://127.0.0.1:${port}/ready`).then((r) => r.json()).then((j) => j.ready, () => false); if (ok) break; await sleep(500); }
await sleep(800);
const base = `http://127.0.0.1:${port}/api/v1`; const ctl = `http://127.0.0.1:${port + 1000}`;
const r = await fetch(`${base}/auth/google`, { method: 'POST', headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' }, body: JSON.stringify({ idToken: 'tok|s3|s3@bench.test|S' }) });
const j = await r.json(); const cookie = r.headers.get('set-cookie').split(';')[0];
const dash = await (await fetch(`${base}/student/dashboard`, { headers: { cookie } })).json();
const bc = dash.selected.batchCourseId; const ch = dash.chapters[0].chapterId;
const paths = { 'GET /student/dashboard': `/student/dashboard?batchCourseId=${bc}`, 'GET /student/courses': '/student/courses', 'GET /student/chapters/:id': `/student/chapters/${ch}?batchCourseId=${bc}`,
  'GET /student/leaderboard': `/student/leaderboard?batchCourseId=${bc}`, 'GET /student/attendance': '/student/attendance', 'GET /leetcode/sync-status': '/leetcode/sync-status', 'POST /leetcode/request-sync': '/leetcode/request-sync', 'GET /student/rank': `/student/rank?batchCourseId=${bc}`, 'GET /student/practice': '/student/practice' };
for (const want of process.argv.slice(2)) {
  const path = paths[want]; if (!path) { console.log('unknown', want); continue; }
  const method = want.split(' ')[0];
  for (let pass = 0; pass < 2; pass++) { // pass 0 warms caches, pass 1 is the steady path (a POST is only measured once)
    await fetch(`${ctl}/reset`);
    const res = await fetch(`${base}${path}`, { method, headers: { cookie, origin: 'http://localhost:3000', 'x-csrf-token': j.csrfToken, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    const t = (await (await fetch(`${ctl}/trace`)).json()).trace;
    if (pass === 1 || method === 'POST') { console.log(`\n${want} -> HTTP ${res.status}, ${t.length} commands`); t.forEach((c, i) => console.log(`  ${String(i + 1).padStart(2)} ${c}`)); break; }
  }
}
process.exit(0);
