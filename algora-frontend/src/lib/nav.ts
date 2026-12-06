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
// ------------------------------------------------------------------------------------------------- role sites
/*
 * Optional: each role on its own site (students on codeedge.tech, trainer.codeedge.tech, admin.codeedge.tech) with the API on
 * its own subdomain. Configured with NEXT_PUBLIC_STUDENT_ORIGIN, NEXT_PUBLIC_TRAINER_ORIGIN, NEXT_PUBLIC_ADMIN_ORIGIN and
 * NEXT_PUBLIC_API_URL. With none of them set, every role is served from one site, exactly as before.
 * The paths stay the same either way (/student/..., /trainer/..., /admin/...): only the site in front of them changes.
 */
export type PortalOrigins = Partial<Record<Portal, string | null>>;
/** The scheme, host and port of a URL, or null when it is not set or not a valid http(s) URL. */
export function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch { return null; }
}
// Written out one by one so Next.js can inline each NEXT_PUBLIC_ value into the browser bundle.
export const ROLE_ORIGINS: PortalOrigins = {
  student: originOf(process.env.NEXT_PUBLIC_STUDENT_ORIGIN),
  trainer: originOf(process.env.NEXT_PUBLIC_TRAINER_ORIGIN),
  admin: originOf(process.env.NEXT_PUBLIC_ADMIN_ORIGIN),
};
export const API_ORIGIN = originOf(process.env.NEXT_PUBLIC_API_URL);
/** True when every role has its own site. Each site then shows only its own role (no links to the other sign-ins). */
export const roleSites = (origins: PortalOrigins = ROLE_ORIGINS) => PORTALS.every((p) => !!origins[p]);
/** The role a request's host serves in role-site mode, or null when this host is not one of the configured role sites. */
export function portalOfHost(host: string | null | undefined, origins: PortalOrigins = ROLE_ORIGINS): Portal | null {
  if (!host || !roleSites(origins)) return null;
  const wanted = host.toLowerCase();
  return PORTALS.find((p) => new URL(origins[p]!).host === wanted) ?? null;
}
/**
 * Link or redirect target for a path of `portal`. On that portal's own site (or when role sites are off) it is the path;
 * from another role's site it is the absolute URL on the right site. `currentOrigin` is the browser's location.origin.
 */
export function portalHref(portal: Portal, path: string, currentOrigin?: string | null, origins: PortalOrigins = ROLE_ORIGINS): string {
  const target = roleSites(origins) ? origins[portal] : null;
  return target && target !== currentOrigin ? `${target}${path}` : path;
}
/** A role's home page, on the role's own site. */
export const homeHref = (role: PortalRole, currentOrigin?: string | null, origins: PortalOrigins = ROLE_ORIGINS) =>
  portalHref(portalOf(role), homeOf(role), currentOrigin, origins);
/**
 * Sign-in URL for a portal that remembers where the user was going. `ended` says why the session ended: true (expired) or
 * 'replaced' (the account signed in on another browser or device), so the sign-in page can explain it.
 */
export function loginHref(portal: Portal, current: string | null, ended: boolean | 'replaced' = false): string {
  const params = new URLSearchParams();
  if (ended === 'replaced') params.set('replaced', '1');
  else if (ended) params.set('expired', '1');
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
