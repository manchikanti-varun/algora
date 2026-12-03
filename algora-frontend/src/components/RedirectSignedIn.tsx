'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useAuth } from '@/lib/auth';
import { homeOf } from '@/lib/nav';
/** On the public landing page, send an already signed-in user straight to their own home. Uses the session the shell already loaded. */
export function RedirectSignedIn() {
  const { user } = useAuth();
  const router = useRouter();
  useEffect(() => { if (user) router.replace(homeOf(user.role)); }, [user, router]);
  return null;
}
