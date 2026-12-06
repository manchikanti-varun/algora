import type { RequestHandler } from 'express';
import { env } from '../config/env';
import { forbidden, unauthorized, AppError } from '../lib/errors';
import { User, type Role, type UserDoc } from '../models';
import { clearSessionCookie, csrfValid, SESSION_COOKIE, verifySession } from '../modules/auth/session';

declare global {
  namespace Express {
    interface Request { user?: UserDoc; sessionToken?: string }
  }
}

export const SESSION_REPLACED_MESSAGE = 'You were signed out because your account was signed in on another browser or device.';
/**
 * Loads the user from the session and re-validates, on every request, status, session version, Super Admin eligibility and that
 * this is still the account's one active session. The user is read from MongoDB each time, so a newer sign-in on another browser
 * or device takes effect on every API replica as soon as it has been written.
 */
export const requireAuth: RequestHandler = async (req, res, next) => {
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  const p = verifySession(token);
  if (!p) return next(unauthorized());
  const user = await User.findById(p.uid).lean<UserDoc>();
  if (!user || user.status !== 'ACTIVE' || user.sessionVersion !== p.sv) return next(unauthorized('Session expired'));
  // A token from before one-session-per-account (no session ID): the person signs in once more.
  if (!p.sid) { clearSessionCookie(res); return next(unauthorized('Session expired')); }
  // Replaced by a newer sign-in. The cookie is left in place on purpose: it can never work again, and every later check from this
  // browser (another tab, a reload, reopening it tomorrow) keeps getting the same reason until it signs in or out.
  if (user.activeSessionId !== p.sid) return next(new AppError(401, 'SESSION_REPLACED', SESSION_REPLACED_MESSAGE));
  if (user.role === 'SUPER_ADMIN' && user.email !== env.SUPER_ADMIN_EMAIL) return next(unauthorized('Session expired'));
  req.user = user;
  req.sessionToken = token;
  next();
};

export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) =>
  roles.includes(req.user!.role as Role) ? next() : next(forbidden());

/** One of the frontend's own sites (FRONTEND_URL and FRONTEND_EXTRA_URLS). */
export const allowedOrigin = (origin: string | undefined) => !!origin && env.FRONTEND_ORIGINS.includes(origin);
/** Credential bootstrap accepts only JSON from the configured browser origins. */
export const credentialOriginProtection: RequestHandler = (req, _res, next) => {
  if (!allowedOrigin(req.headers.origin)) return next(new AppError(403, 'BAD_ORIGIN', 'Origin not allowed'));
  if (!req.is('application/json')) return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json'));
  next();
};

/** Origin check for every unsafe request, plus a session-bound CSRF token for authenticated ones. */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && !allowedOrigin(origin)) return next(new AppError(403, 'BAD_ORIGIN', 'Origin not allowed'));
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (token) {
    const sent = req.header('x-csrf-token');
    if (!sent || !csrfValid(sent, token)) return next(new AppError(403, 'BAD_CSRF', 'Invalid CSRF token'));
  } else if (!origin && env.isProd) {
    return next(new AppError(403, 'BAD_ORIGIN', 'Origin required'));
  }
  next();
};
