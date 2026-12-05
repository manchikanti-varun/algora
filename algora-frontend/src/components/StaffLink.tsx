'use client';
import Link from 'next/link';
import type { ComponentProps } from 'react';
import { useStaffBase } from '@/hooks/useStaffBase';
import { withFrom } from '@/lib/nav';
/**
 * A link inside the current management area. `to` is the path below the area ("/students/42"), so the same code serves
 * /trainer and /admin. `from` (also below the area) lets the target offer a "back" link to where the user was.
 */
export function StaffLink({ to, from, ...props }: Omit<ComponentProps<typeof Link>, 'href'> & { to: string; from?: string }) {
  const base = useStaffBase();
  const href = from ? withFrom(`${base}${to}`, `${base}${from}`) : `${base}${to}`;
  return <Link {...props} href={href} />;
}
