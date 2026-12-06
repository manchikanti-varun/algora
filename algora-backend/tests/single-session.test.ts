import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { User } from '../src/models';
import { SESSION_COOKIE, signSession } from '../src/modules/auth/session';
import { app, collegeId, login, resetDb, startDb, stopDb, tok } from './helpers';
/** One active login session per account, for every role. A newer sign-in on another browser or device replaces the older one. */
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
const ORIGIN = 'http://localhost:3000';
const me = (cookie: string) => request(app).get('/api/v1/auth/me').set('Origin', ORIGIN).set('Cookie', cookie);
async function accounts() {
  const admin = tok('sub-admin', env.SUPER_ADMIN_EMAIL, 'Admin');
  await login(admin); // creates the Super Admin
  await User.create({ googleSub: 'sub-trainer', email: 'trainer@example.com', role: 'TRAINER', fullName: 'Rahul', trainerId: 'tr_rahul' });
  await User.create({ googleSub: 'sub-student', email: 'student@example.com', role: 'STUDENT', fullName: 'Asha', rollNumber: 'AB12CD34EF', collegeId: collegeId() });
  return { SUPER_ADMIN: admin, TRAINER: tok('sub-trainer', 'trainer@example.com', 'Rahul'), STUDENT: tok('sub-student', 'student@example.com', 'Asha') };
}
describe('one active session per account', () => {
  for (const role of ['STUDENT', 'TRAINER', 'SUPER_ADMIN'] as const) {
    it(`${role}: a second browser takes over; the first can neither read, write, nor sign out the new session`, async () => {
      const token = (await accounts())[role];
      const first = await login(token);
      expect((await me(first.cookie!)).status).toBe(200);
      // Two tabs in one browser share the cookie: both keep working.
      expect((await me(first.cookie!)).status).toBe(200);
      const second = await login(token);
      expect(second.res.status).toBe(200);
      expect((await me(second.cookie!)).status).toBe(200);
      // The first browser is refused at once, with a reason, and its cookie is cleared.
      const replaced = await me(first.cookie!);
      expect(replaced.status).toBe(401);
      expect(replaced.body.error.code).toBe('SESSION_REPLACED');
      expect(replaced.body.error.message).toBe('You were signed out because your account was signed in on another browser or device.');
      // Every later check from that browser gives the same reason (another tab, a reload).
      expect((await me(first.cookie!)).body.error.code).toBe('SESSION_REPLACED');
      const write = await first.call('post', '/student/leetcode/request-sync', {});
      expect(write.status).toBe(401);
      expect(write.body.error.code).toBe('SESSION_REPLACED');
      // The old browser's sign-out does nothing to the new session.
      expect((await first.call('post', '/auth/logout')).status).toBe(204);
      expect((await me(second.cookie!)).status).toBe(200);
      // The new browser's own sign-out ends it.
      expect((await second.call('post', '/auth/logout')).status).toBe(204);
      expect((await me(second.cookie!)).status).toBe(401);
      expect((await User.findOne({ googleSub: token.split('|')[1] }).lean())!.activeSessionId).toBeNull();
    });
  }
  it('two sign-ins at the same moment leave exactly one active session', async () => {
    const { STUDENT } = await accounts();
    const both = await Promise.all([login(STUDENT), login(STUDENT), login(STUDENT)]);
    const working = (await Promise.all(both.map((b) => me(b.cookie!)))).filter((r) => r.status === 200);
    expect(working).toHaveLength(1);
  });
  it('a token issued before this change (no session ID) is refused, so everyone signs in once more after the deploy', async () => {
    const { TRAINER } = await accounts();
    await login(TRAINER);
    const user = (await User.findOne({ googleSub: 'sub-trainer' }).lean())!;
    const legacy = `${SESSION_COOKIE}=${signSession(String(user._id), user.sessionVersion ?? 0, undefined as unknown as string)}`;
    const r = await me(legacy);
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
  });
  it('suspension still ends the active session immediately', async () => {
    const { STUDENT, SUPER_ADMIN } = await accounts();
    const student = await login(STUDENT);
    const admin = await login(SUPER_ADMIN);
    const id = (await User.findOne({ googleSub: 'sub-student' }).lean())!._id;
    expect((await admin.call('patch', `/students/${id}/status`, { status: 'SUSPENDED' })).status).toBe(200);
    expect((await me(student.cookie!)).status).toBe(401);
    expect((await login(STUDENT)).res.status).toBe(403);
  });
});
