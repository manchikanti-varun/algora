/**
 * Navigation helpers shared by the shells, the sign-in flow and the not-found page. No imports at runtime so the
 * module can be unit-tested with plain Node (tests/nav.test.mjs).
 */
export type PortalRole = 'SUPER_ADMIN' | 'TRAINER' | 'STUDENT';
export type Portal = 'student' | 'manage';
export const portalOf = (role: PortalRole): Portal => (role === 'STUDENT' ? 'student' : 'manage');
export const homeOf = (role: PortalRole) => (role === 'STUDENT' ? '/student/dashboard' : '/manage/dashboard');
export const loginPathOf = (portal: Portal) => (portal === 'student' ? '/login' : '/trainer/login');
const SIGN_IN_PATHS = new Set(['/', '/login', '/trainer/login']);
/**
 * Validate a post-sign-in return destination. Only same-origin absolute paths inside the portal the role may use are
 * accepted (open-redirect safe, loop safe). Returns the path with its query string, or null.
 */
export function safeNext(raw: string | null | undefined, role?: PortalRole): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 600) return null;
  // Control characters, backslashes and protocol-relative or scheme-like starts are never internal paths.
  if (!raw.startsWith('/') || raw.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try { url = new URL(raw, 'http://algora.invalid'); } catch { return null; }
  if (url.origin !== 'http://algora.invalid') return null;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (SIGN_IN_PATHS.has(path) || path.startsWith('/api/')) return null;
  const inPortal = (p: Portal) => path === `/${p}` || path.startsWith(`/${p}/`);
  if (!inPortal('student') && !inPortal('manage')) return null;
  if (role && !inPortal(portalOf(role))) return null;
  return `${url.pathname}${url.search}`;
}
/** Sign-in URL for a portal that remembers where the user was going. */
export function loginHref(portal: Portal, current: string | null, expired = false): string {
  const params = new URLSearchParams();
  if (expired) params.set('expired', '1');
  const next = safeNext(current);
  if (next) params.set('next', next);
  const q = params.toString();
  return `${loginPathOf(portal)}${q ? `?${q}` : ''}`;
}
/** Portal a path belongs to, or null for shared pages. */
export const portalOfPath = (path: string): Portal | null => (path.startsWith('/student') ? 'student' : path.startsWith('/manage') ? 'manage' : null);
/** Append the originating internal path so a detail screen can offer "back to where you were" (filters and page included). */
export function withFrom(href: string, from: string): string {
  const safe = safeNext(from);
  return safe ? `${href}${href.includes('?') ? '&' : '?'}from=${encodeURIComponent(safe)}` : href;
}
const FROM_LABELS: [RegExp, string][] = [
  [/^\/manage\/batches\/[^/]+\/students/, 'Batch students'], [/^\/manage\/batches\/[^/]+/, 'Batch'], [/^\/manage\/analytics/, 'Analytics'],
  [/^\/manage\/integration/, 'Integrations'], [/^\/manage\/attendance/, 'Attendance'], [/^\/manage\/dashboard/, 'Overview'], [/^\/manage\/students/, 'Students'],
];
export const fromLabel = (from: string) => FROM_LABELS.find(([re]) => re.test(from))?.[1] ?? 'Back';
