'use client';
import { LinkTabs } from '@/components/ui';
import { useStaffBase } from '@/hooks/useStaffBase';

/** Contextual navigation shared by every attendance destination. */
export function AttendanceTabs() {
  const staffBase = useStaffBase();
  return (
    <LinkTabs label="Attendance sections" items={[
      { href: `${staffBase}/attendance`, label: 'Overview', exact: true },
      { href: `${staffBase}/attendance/sessions`, label: 'Sessions' },
      { href: `${staffBase}/attendance/register`, label: 'Register' },
      { href: `${staffBase}/attendance/analytics`, label: 'Analytics' },
      { href: `${staffBase}/attendance/students`, label: 'Students' },
    ]} />
  );
}
