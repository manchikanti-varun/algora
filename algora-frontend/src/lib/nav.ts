/**
 * Navigation helpers shared by the shells, the sign-in flow and the not-found page. No imports at runtime so the
 * module can be unit-tested with plain Node (tests/nav.test.mjs).
 *
 * URL layout: every role lives under its own prefix. /student/*, /trainer/* and /admin/*, each with its own /login.
 * Trainer and admin share one page tree (app/[area]); the prefix decides which role may open it.
 * Public pages stay at top-level URLs ("/"). The former /manage/* tree is kept only as a legacy redirect.
 */
export type PortalRole = 'SUPER_ADMIN' | 'TRAINER' | 'STUDENT';
export const STAFF_AREAS = ['trainer', 'admin'] as const;
export type StaffArea = (typeof STAFF_AREAS)[number];
export type Portal = 'student' | StaffArea;
const PORTALS: readonly Portal[] = ['student', 'trainer', 'admin'];
export const portalOf = (role: PortalRole): Portal => (role === 'STUDENT' ? 'student' : role === 'TRAINER' ? 'trainer' : 'admin');
export const homeOf = (role: PortalRole) => `/${portalOf(role)}/dashboard`;
export const loginPathOf = (portal: Portal) => `/${portal}/login`;
/** First path segments that only the Super Admin may open. Used to pick the right sign-in page for an old /manage link. */
export const ADMIN_ONLY_SEGMENTS = ['trainers', 'colleges', 'integration', 'integrations', 'settings', 'ai-management', 'audit'];
/** Pages that never count as a return destination. "/login" is the former student sign-in, kept as a redirect. */
const SIGN_IN_PATHS = new Set(['/', '/login', ...PORTALS.map(loginPathOf)]);
const LEGACY_MANAGE = '/manage';
const isLegacy = (path: string) => path === LEGACY_MANAGE || path.startsWith(`${LEGACY_MANAGE}/`);
/**
 * Validate a post-sign-in return destination. Only same-origin absolute paths inside the portal the role may use are
 * accepted (open-redirect safe, loop safe). Returns the path with its query string, or null.
 * An old /manage/... destination is translated to the signed-in role's own prefix (/trainer/... or /admin/...).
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
  if (isLegacy(path)) {
    if (!role) return `${url.pathname}${url.search}`;
    return role === 'STUDENT' ? null : `${legacyManageTarget(role, url.pathname)}${url.search}`;
  }
  const inPortal = (p: Portal) => path === `/${p}` || path.startsWith(`/${p}/`);
  if (!PORTALS.some(inPortal)) return null;
  if (role && !inPortal(portalOf(role))) return null;
  return `${url.pathname}${url.search}`;
}
/** /manage/batches/1 -> /trainer/batches/1 (or /admin/...) for a management role. "/manage" alone opens the dashboard. */
export function legacyManageTarget(role: PortalRole, pathname: string): string {
  const rest = pathname.slice(LEGACY_MANAGE.length).replace(/\/+$/, '');
  return `/${portalOf(role)}${rest || '/dashboard'}`;
}
/** Sign-in page for a signed-out visitor who opened an old /manage link: admin-only pages go to the admin sign-in. */
export function legacyLoginPortal(pathname: string): StaffArea {
  const first = pathname.slice(LEGACY_MANAGE.length).split('/').filter(Boolean)[0];
  return first && ADMIN_ONLY_SEGMENTS.includes(first) ? 'admin' : 'trainer';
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
export const portalOfPath = (path: string): Portal | null => PORTALS.find((p) => path === `/${p}` || path.startsWith(`/${p}/`)) ?? null;
/** Append the originating internal path so a detail screen can offer "back to where you were" (filters and page included). */
export function withFrom(href: string, from: string): string {
  const safe = safeNext(from);
  return safe ? `${href}${href.includes('?') ? '&' : '?'}from=${encodeURIComponent(safe)}` : href;
}
const FROM_LABELS: [RegExp, string][] = [
  [/^\/(?:trainer|admin)\/batches\/[^/]+\/students/, 'Batch students'], [/^\/(?:trainer|admin)\/batches\/[^/]+/, 'Batch'], [/^\/(?:trainer|admin)\/analytics/, 'Analytics'],
  [/^\/(?:trainer|admin)\/integration/, 'Integrations'], [/^\/(?:trainer|admin)\/attendance/, 'Attendance'], [/^\/(?:trainer|admin)\/dashboard/, 'Overview'], [/^\/(?:trainer|admin)\/students/, 'Students'],
];
export const fromLabel = (from: string) => FROM_LABELS.find(([re]) => re.test(from))?.[1] ?? 'Back';
