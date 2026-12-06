import { NextResponse, type NextRequest } from 'next/server';
import { portalOfHost, ROLE_ORIGINS, roleSites, type Portal } from './lib/nav';
/**
 * Role sites. When each role has its own site (see lib/nav.ts), the host decides which pages exist:
 *   codeedge.tech           students only: "/" is the student sign-in, trainer and admin pages are "not found"
 *   trainer.codeedge.tech   trainers only: "/" is the trainer sign-in
 *   admin.codeedge.tech     the Super Admin only: "/" is the admin sign-in
 * Any other host (the old vercel.app address) forwards to the right role site with the same path and query, so old bookmarks
 * keep working; signing in there would fail anyway, because the login cookie belongs to the codeedge.tech sites.
 * Role sites not configured (development, preview builds): everything is served from one site, as before.
 * This only hides pages. Every API request is still authorized by the backend for the signed-in role.
 */
const ROLE_SECTIONS = new Set(['student', 'trainer', 'admin', 'manage']);
export function proxy(request: NextRequest) {
  const portal = portalOfHost(request.headers.get('host'));
  const { pathname, search } = request.nextUrl;
  if (!portal) {
    if (!roleSites()) return NextResponse.next();
    const section = pathname.split('/')[1];
    // Old shared /manage links are staff links: the trainer site forwards a signed-in admin on to the admin site.
    const target: Portal = section === 'trainer' || section === 'manage' ? 'trainer' : section === 'admin' ? 'admin' : 'student';
    // Temporary (307), so browsers do not remember it if the sites ever change.
    return NextResponse.redirect(new URL(`${pathname}${search}`, ROLE_ORIGINS[target]!), 307);
  }
  // The site's home page is its role's sign-in. A signed-in visitor is sent on to their dashboard by the sign-in page.
  if (pathname === '/') return NextResponse.rewrite(new URL(`/${portal}/login${search}`, request.url));
  const section = pathname.split('/')[1];
  if (ROLE_SECTIONS.has(section) && !allowed(portal, section)) {
    // Another role's page: answered exactly like a page that does not exist.
    return NextResponse.rewrite(new URL('/_role-site-not-found', request.url));
  }
  return NextResponse.next();
}
/** The old shared /manage/* links still work on the trainer and admin sites (they forward to /trainer or /admin). */
const allowed = (portal: Portal, section: string) => section === portal || (section === 'manage' && portal !== 'student');
export const config = {
  // Pages only: not the API proxy, Next.js assets, image optimisation, or files such as favicon.ico and /brand/*.png.
  matcher: ['/((?!api/|_next/|.*\\.[a-z0-9]+$).*)'],
};
