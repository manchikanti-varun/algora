// Run: node --test tests/nav.test.mjs   (Node 22.18+ strips TypeScript types natively)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homeOf, loginHref, portalOfPath, safeNext } from '../src/lib/nav.ts';
test('accepts internal paths inside the role portal and keeps the query', () => {
  assert.equal(safeNext('/student/chapters/abc?batchCourseId=1&ai=2', 'STUDENT'), '/student/chapters/abc?batchCourseId=1&ai=2');
  assert.equal(safeNext('/manage/batches/b1/feedback?chapter=c1', 'TRAINER'), '/manage/batches/b1/feedback?chapter=c1');
  assert.equal(safeNext('/manage/analytics?tab=students', 'SUPER_ADMIN'), '/manage/analytics?tab=students');
});
test('rejects the other portal for the role', () => {
  assert.equal(safeNext('/manage/dashboard', 'STUDENT'), null);
  assert.equal(safeNext('/student/dashboard', 'TRAINER'), null);
});
test('rejects open redirects and malformed values', () => {
  for (const bad of ['//evil.com', 'https://evil.com/manage/x', '/\\evil.com', '/manage/\n', 'javascript:alert(1)', '', null, undefined, '/manage/../../etc', '/%2F%2Fevil', 'student/dashboard', '/' + 'a'.repeat(700)]) {
    const r = safeNext(bad, 'SUPER_ADMIN');
    assert.ok(r === null || r.startsWith('/manage') || r.startsWith('/student'), String(bad));
    if (typeof bad === 'string' && /^(\/\/|https?:|\/\\|javascript:|student|\/manage\/\n)/.test(bad)) assert.equal(r, null, String(bad));
  }
});
test('rejects sign-in pages, root and API paths to avoid loops', () => {
  for (const p of ['/', '/login', '/trainer/login', '/login/', '/api/v1/auth/me', '/health']) assert.equal(safeNext(p), null, p);
});
test('without a role it accepts either portal', () => {
  assert.equal(safeNext('/student/leaderboard'), '/student/leaderboard');
  assert.equal(safeNext('/manage/students'), '/manage/students');
});
test('loginHref keeps only a safe destination', () => {
  assert.equal(loginHref('student', '/student/courses'), '/login?next=%2Fstudent%2Fcourses');
  assert.equal(loginHref('manage', '/manage/audit?page=2', true), '/trainer/login?expired=1&next=%2Fmanage%2Faudit%3Fpage%3D2');
  assert.equal(loginHref('manage', '//evil.com'), '/trainer/login');
});
test('homes and portals', () => {
  assert.equal(homeOf('STUDENT'), '/student/dashboard');
  assert.equal(homeOf('TRAINER'), '/manage/dashboard');
  assert.equal(portalOfPath('/manage/x'), 'manage');
  assert.equal(portalOfPath('/nope'), null);
});
