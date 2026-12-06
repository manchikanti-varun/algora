'use client';
import { ButtonLink } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { homeOfHere } from '@/lib/go';
/** Recovery link that returns the user to their own interface (or the landing page when signed out). */
export function HomeLink({ variant = 'primary' }: { variant?: 'primary' | 'secondary' }) {
  const { user } = useAuth();
  return <ButtonLink href={user ? homeOfHere(user.role) : '/'} variant={variant}>{user ? (user.role === 'STUDENT' ? 'Go to my dashboard' : 'Go to Overview') : 'Go home'}</ButtonLink>;
}
