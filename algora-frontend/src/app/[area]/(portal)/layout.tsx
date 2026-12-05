'use client';
import { useParams } from 'next/navigation';
import { StaffShell } from '@/components/Shell';
import type { StaffArea } from '@/lib/nav';
/** Role layout for /trainer and /admin: the sidebar, the sign-in guard and the role check. */
export default function Layout({ children }: { children: React.ReactNode }) {
  const { area } = useParams<{ area: StaffArea }>();
  return <StaffShell area={area}>{children}</StaffShell>;
}
