'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { WrongPortal } from '@/components/Shell';
import { PageSkeleton } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { legacyLoginPortal, legacyManageTarget, loginHref, portalOf, portalHref } from '@/lib/nav';
import { currentOrigin, go } from '@/lib/go';
/**
 * Old bookmarks and shared links. Trainers and admins used to share /manage/*; they now have /trainer/* and /admin/*.
 * Which one applies depends on who is signed in, so the move happens here in the browser. The path, dynamic ids and the
 * query string are kept. Signed-out visitors go to the matching sign-in and come back to the page they asked for.
 * This only decides where to send the visitor. Pages and the API still enforce access for the destination.
 */
export default function LegacyManage() {
  const { user, loading, signedOut, expired, replaced } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (loading) return;
    const { pathname, search } = window.location;
    if (user) {
      if (user.role !== 'STUDENT') go(router, portalHref(portalOf(user.role), `${legacyManageTarget(user.role, pathname)}${search}`, currentOrigin()));
      return;
    }
    router.replace(loginHref(legacyLoginPortal(pathname), signedOut ? null : `${pathname}${search}`, replaced ? 'replaced' : expired));
  }, [loading, user, signedOut, expired, replaced, router]);
  if (user?.role === 'STUDENT') return <WrongPortal role={user.role} />;
  return <div className="mx-auto max-w-6xl p-8"><PageSkeleton /></div>;
}
