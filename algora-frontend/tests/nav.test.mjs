// Run: node --test tests/nav.test.mjs   (Node 22.18+ strips TypeScript types natively)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromLabel, homeHref, homeOf, legacyLoginPortal, legacyManageTarget, loginHref, originOf, portalHref, portalOf, portalOfHost, portalOfPath, roleSites, safeNext, withFrom } from '../src/lib/nav.ts';
test('accepts internal paths inside the role portal and keeps the query', () => {
  assert.equal(safeNext('/student/chapters/abc?batchCourseId=1&ai=2', 'STUDENT'), '/student/chapters/abc?batchCourseId=1&ai=2');
  assert.equal(safeNext('/trainer/batches/b1/feedback?chapter=c1', 'TRAINER'), '/trainer/batches/b1/feedback?chapter=c1');
  assert.equal(safeNext('/admin/analytics?tab=students', 'SUPER_ADMIN'), '/admin/analytics?tab=students');
});
test('rejects every other role area for the role', () => {
  assert.equal(safeNext('/trainer/dashboard', 'STUDENT'), null);
  assert.equal(safeNext('/admin/dashboard', 'STUDENT'), null);
  assert.equal(safeNext('/student/dashboard', 'TRAINER'), null);
  assert.equal(safeNext('/admin/audit', 'TRAINER'), null);
  assert.equal(safeNext('/student/dashboard', 'SUPER_ADMIN'), null);
  assert.equal(safeNext('/trainer/batches', 'SUPER_ADMIN'), null);
});
test('rejects open redirects and malformed values', () => {
  for (const bad of ['//evil.com', 'https://evil.com/admin/x', '/\\evil.com', '/trainer/\n', 'javascript:alert(1)', '', null, undefined, '/trainer/../../etc', '/%2F%2Fevil', 'student/dashboard', '/manage/\n', '/' + 'a'.repeat(700)]) {
    assert.equal(safeNext(bad, 'SUPER_ADMIN'), null, String(bad));
    assert.equal(safeNext(bad), null, String(bad));
  }
});
test('rejects sign-in pages, root and API paths to avoid loops', () => {
  for (const p of ['/', '/login', '/student/login', '/trainer/login', '/admin/login', '/admin/login/', '/api/v1/auth/me', '/health']) assert.equal(safeNext(p), null, p);
});
test('without a role it accepts any role area', () => {
  assert.equal(safeNext('/student/leaderboard'), '/student/leaderboard');
  assert.equal(safeNext('/trainer/students'), '/trainer/students');
  assert.equal(safeNext('/admin/trainers'), '/admin/trainers');
  assert.equal(safeNext('/elsewhere/page'), null);
});
test('an old /manage destination is translated to the signed-in role', () => {
  assert.equal(safeNext('/manage/batches/b1/visibility?x=1', 'TRAINER'), '/trainer/batches/b1/visibility?x=1');
  assert.equal(safeNext('/manage/audit', 'SUPER_ADMIN'), '/admin/audit');
  assert.equal(safeNext('/manage', 'TRAINER'), '/trainer/dashboard');
  assert.equal(safeNext('/manage/batches', 'STUDENT'), null);
  assert.equal(safeNext('/manage/batches'), '/manage/batches');
  assert.equal(safeNext('/managers/x', 'TRAINER'), null);
});
test('loginHref keeps only a safe destination', () => {
  assert.equal(loginHref('student', '/student/courses'), '/student/login?next=%2Fstudent%2Fcourses');
  assert.equal(loginHref('trainer', '/trainer/batches/1?tab=a'), '/trainer/login?next=%2Ftrainer%2Fbatches%2F1%3Ftab%3Da');
  assert.equal(loginHref('admin', '/admin/audit?page=2', true), '/admin/login?expired=1&next=%2Fadmin%2Faudit%3Fpage%3D2');
  assert.equal(loginHref('admin', '//evil.com'), '/admin/login');
});
test('homes and portals', () => {
  assert.equal(homeOf('STUDENT'), '/student/dashboard');
  assert.equal(homeOf('TRAINER'), '/trainer/dashboard');
  assert.equal(homeOf('SUPER_ADMIN'), '/admin/dashboard');
  assert.equal(portalOf('SUPER_ADMIN'), 'admin');
  assert.equal(portalOfPath('/admin/x'), 'admin');
  assert.equal(portalOfPath('/trainer'), 'trainer');
  assert.equal(portalOfPath('/trainers'), null);
  assert.equal(portalOfPath('/manage/x'), null);
});
test('legacy /manage helpers', () => {
  assert.equal(legacyManageTarget('TRAINER', '/manage/students/s1'), '/trainer/students/s1');
  assert.equal(legacyManageTarget('SUPER_ADMIN', '/manage/'), '/admin/dashboard');
  assert.equal(legacyLoginPortal('/manage/audit'), 'admin');
  assert.equal(legacyLoginPortal('/manage/trainers'), 'admin');
  assert.equal(legacyLoginPortal('/manage/batches/1/settings'), 'trainer');
  assert.equal(legacyLoginPortal('/manage'), 'trainer');
});
test('withFrom and labels use the new prefixes', () => {
  assert.equal(withFrom('/admin/students/1', '/admin/integration?x=1'), '/admin/students/1?from=%2Fadmin%2Fintegration%3Fx%3D1');
  assert.equal(fromLabel('/trainer/batches/1/students'), 'Batch students');
  assert.equal(fromLabel('/admin/integration'), 'Integrations');
  assert.equal(fromLabel('/trainer/unknown'), 'Back');
});

const SITES = { student: 'https://codeedge.tech', trainer: 'https://trainer.codeedge.tech', admin: 'https://admin.codeedge.tech' };
test('role sites are on only when every role has a valid site', () => {
  assert.equal(roleSites(SITES), true);
  assert.equal(roleSites({ ...SITES, admin: null }), false);
  assert.equal(roleSites({}), false);
  assert.equal(originOf('https://codeedge.tech/some/path?x=1'), 'https://codeedge.tech');
  for (const bad of ['', null, undefined, 'codeedge.tech', 'javascript:alert(1)', 'ftp://codeedge.tech']) assert.equal(originOf(bad), null, String(bad));
});
test('each host serves exactly its own role', () => {
  assert.equal(portalOfHost('codeedge.tech', SITES), 'student');
  assert.equal(portalOfHost('trainer.codeedge.tech', SITES), 'trainer');
  assert.equal(portalOfHost('ADMIN.codeedge.tech', SITES), 'admin');
  for (const other of ['algora-one-wine.vercel.app', 'localhost:3000', 'evil.codeedge.tech', '', null]) assert.equal(portalOfHost(other, SITES), null, String(other));
  assert.equal(portalOfHost('codeedge.tech', { ...SITES, trainer: null }), null); // partly configured: single-site behaviour
  const local = { student: 'http://lvh.me:3000', trainer: 'http://trainer.lvh.me:3000', admin: 'http://admin.lvh.me:3000' };
  assert.equal(portalOfHost('trainer.lvh.me:3000', local), 'trainer');
  assert.equal(portalOfHost('trainer.lvh.me', local), null); // the port is part of the site
});
test('links stay paths on the right site and become absolute URLs from another role site', () => {
  assert.equal(portalHref('trainer', '/trainer/dashboard', 'https://trainer.codeedge.tech', SITES), '/trainer/dashboard');
  assert.equal(portalHref('trainer', '/trainer/dashboard', 'https://codeedge.tech', SITES), 'https://trainer.codeedge.tech/trainer/dashboard');
  assert.equal(homeHref('SUPER_ADMIN', 'https://codeedge.tech', SITES), 'https://admin.codeedge.tech/admin/dashboard');
  assert.equal(homeHref('STUDENT', 'https://admin.codeedge.tech', SITES), 'https://codeedge.tech/student/dashboard');
  assert.equal(homeHref('STUDENT', 'https://codeedge.tech', SITES), '/student/dashboard');
  // Role sites off: always a path, as before.
  assert.equal(homeHref('TRAINER', 'https://algora-one-wine.vercel.app', {}), '/trainer/dashboard');
});
test('loginHref explains why the session ended', () => {
  assert.equal(loginHref('student', '/student/courses', 'replaced'), '/student/login?replaced=1&next=%2Fstudent%2Fcourses');
  assert.equal(loginHref('admin', null, 'replaced'), '/admin/login?replaced=1');
  assert.equal(loginHref('trainer', null, true), '/trainer/login?expired=1');
});
