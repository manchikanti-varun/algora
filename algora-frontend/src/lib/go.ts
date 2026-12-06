'use client';
import { homeHref, type PortalRole } from './nav';
/** This page's origin in the browser (undefined while rendering on the server). */
export const currentOrigin = () => (typeof window === 'undefined' ? undefined : window.location.origin);
const external = (href: string) => /^https?:\/\//i.test(href);
/**
 * Navigate to an in-app path or to another role's site. A path uses the client router; an absolute URL (another role's site)
 * needs a full page load.
 */
export function go(router: { replace: (href: string) => void }, href: string) {
  if (external(href)) window.location.assign(href);
  else router.replace(href);
}
/** The signed-in role's home page, on its own site. */
export const homeOfHere = (role: PortalRole) => homeHref(role, currentOrigin());
