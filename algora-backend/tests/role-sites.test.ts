import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { app, resetDb, startDb, stopDb, tok } from './helpers';
/**
 * Role sites: codeedge.tech (FRONTEND_URL) plus trainer. and admin. (FRONTEND_EXTRA_URLS) call api.codeedge.tech directly.
 * Each listed site is treated exactly like the primary one; every other origin is still refused.
 */
const TRAINER_SITE = 'https://trainer.codeedge.test';
const original = [...env.FRONTEND_ORIGINS];
beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => { await resetDb(); env.FRONTEND_ORIGINS.splice(0, env.FRONTEND_ORIGINS.length, env.FRONTEND_ORIGIN, TRAINER_SITE); });
afterEach(() => { env.FRONTEND_ORIGINS.splice(0, env.FRONTEND_ORIGINS.length, ...original); });
const signIn = (origin: string) => request(app).post('/api/v1/auth/google').set('Origin', origin).send({ idToken: tok('sub-admin', env.SUPER_ADMIN_EMAIL, 'Admin') });
describe('role sites', () => {
  it('lets a listed site sign in, read with CORS credentials, and pass the CSRF origin check', async () => {
    const res = await signIn(TRAINER_SITE);
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(TRAINER_SITE);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    // A credentialed read from the trainer site, then a write with its CSRF token.
    const me = await request(app).get('/api/v1/auth/me').set('Origin', TRAINER_SITE).set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.headers['access-control-allow-origin']).toBe(TRAINER_SITE);
    expect(me.headers['access-control-expose-headers']).toMatch(/Retry-After/i);
    expect(me.headers['access-control-expose-headers']).toMatch(/Content-Disposition/i);
    const write = await request(app).post('/api/v1/auth/logout').set('Origin', TRAINER_SITE).set('Cookie', cookie).set('X-CSRF-Token', me.body.csrfToken);
    expect(write.status).toBeLessThan(400);
  });
  it('keeps refusing every other origin', async () => {
    const evil = await signIn('https://evil.codeedge.test');
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('BAD_ORIGIN');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const ok = await signIn(TRAINER_SITE);
    const cookie = (ok.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    const forged = await request(app).post('/api/v1/auth/logout').set('Origin', 'https://evil.codeedge.test').set('Cookie', cookie).set('X-CSRF-Token', me.body.csrfToken);
    expect(forged.status).toBe(403);
    const preflight = await request(app).options('/api/v1/auth/me').set('Origin', 'https://evil.codeedge.test').set('Access-Control-Request-Method', 'GET');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });
});
