'use client';
import { useState } from 'react';
import { CalendarCheck2, ClipboardList, FileBarChart, Plus, ScanLine } from 'lucide-react';
import { Button, ButtonLink, Card, EmptyState, ErrorState, Grid, PageHeader, PageSkeleton, Refreshing, StatCard, StatusBadge, useConfirm, useToast } from '@/components/ui';
import { AttendanceScopeFilters, type AttendanceScope } from '@/components/attendance/AttendanceFilters';
import { AttendanceTabs } from '@/components/attendance/AttendanceTabs';
import { SessionsTable } from '@/components/attendance/SessionsTable';
import { useApi } from '@/hooks/useApi';
import { useUrlState } from '@/hooks/useUrlState';
import { attendancePct, type SessionSummary } from '@/lib/attendance';
import { api, errorMessage, qs } from '@/lib/api';
import { isAdmin, useAuth } from '@/lib/auth';
import { useStaffBase } from '@/hooks/useStaffBase';

interface Overview {
  totals: { sessions: number; eligible: number; present: number; absent: number; morningSessions: number; afternoonSessions: number; draftSessions: number; cancelledSessions: number; percentage: number | null };
  batches: number; batchesWithAttendance: number; recent: SessionSummary[];
}

export default function Page() {
  const staffBase = useStaffBase();
  const [filters, setFilters] = useUrlState<AttendanceScope>({ batchId: '', collegeId: '', from: '', to: '', sessionType: '' });
  const o = useApi<Overview>(`/attendance/overview${qs(filters)}`, { keep: true });
  const { user } = useAuth(); const toast = useToast(); const confirm = useConfirm();
  const [rechecking, setRechecking] = useState(false);
  const reconcile = async () => {
    if (!await confirm({ title: 'Recheck session counts?', body: 'Recomputes present and absent totals for finalized sessions from their records and repairs any that differ. Records themselves are not changed.', confirmLabel: 'Recheck counts' })) return;
    setRechecking(true);
    try { const r = await api<{ checked: number; repaired: number }>('/attendance/reconcile', { method: 'POST', body: {} }); toast.success(`Checked ${r.checked} sessions, repaired ${r.repaired}`); if (r.repaired) await o.reload(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setRechecking(false); }
  };
  const clear = () => setFilters({ batchId: '', collegeId: '', from: '', to: '', sessionType: '' });
  return (
    <div className="space-y-6">
      <PageHeader title="Attendance" subtitle="QR-scanned attendance for the batches you can access."
        actions={<ButtonLink href={`${staffBase}/attendance/record${filters.batchId ? `?batchId=${filters.batchId}` : ''}`} icon={<Plus size={16} aria-hidden />}>Record attendance</ButtonLink>} />
      <AttendanceTabs />
      <AttendanceScopeFilters value={filters} onChange={(patch) => setFilters(patch)} onClear={clear} updating={o.updating} />
      {o.error ? <ErrorState message={o.error} retry={o.reload} /> : !o.data ? <PageSkeleton /> : (
        <Refreshing active={o.updating} className="space-y-6">
          <Grid>
            <StatCard label="Finalized sessions" value={o.data.totals.sessions} hint={o.data.totals.draftSessions ? `${o.data.totals.draftSessions} draft${o.data.totals.draftSessions === 1 ? '' : 's'} waiting` : undefined} icon={<CalendarCheck2 size={16} aria-hidden />} />
            <StatCard label="Attendance opportunities" value={o.data.totals.eligible} hint="Eligible students × recorded sessions" icon={<ClipboardList size={16} aria-hidden />} />
            <StatCard label="Present records" value={o.data.totals.present} hint={`${o.data.totals.absent} absent`} tone="good" icon={<ScanLine size={16} aria-hidden />} />
            <StatCard label="Overall attendance" value={attendancePct(o.data.totals.percentage)} hint={`${o.data.batchesWithAttendance} of ${o.data.batches} batch${o.data.batches === 1 ? '' : 'es'} with attendance`} icon={<FileBarChart size={16} aria-hidden />} />
          </Grid>
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`${staffBase}/attendance/sessions`} variant="secondary" size="sm">Session history</ButtonLink>
            <ButtonLink href={`${staffBase}/attendance/analytics`} variant="secondary" size="sm">Analytics</ButtonLink>
            <ButtonLink href={`${staffBase}/attendance/register`} variant="secondary" size="sm">Attendance register</ButtonLink>
            <ButtonLink href={`${staffBase}/attendance/students`} variant="secondary" size="sm">Student attendance</ButtonLink>
            {isAdmin(user) && <Button variant="ghost" size="sm" loading={rechecking} loadingText="Rechecking…" onClick={() => void reconcile()}>Recheck session counts</Button>}
          </div>
          <Card title="Recent sessions" description="Newest recorded attendance across the selected scope" actions={
            <div className="flex items-center gap-2 text-[13px] text-fg-muted">
              {o.data.totals.draftSessions > 0 && <StatusBadge status="DRAFT" label={`${o.data.totals.draftSessions} draft`} />}
              {o.data.totals.cancelledSessions > 0 && <span>{o.data.totals.cancelledSessions} cancelled</span>}
            </div>
          } flush>
            <SessionsTable sessions={o.data.recent} showBatch empty={
              <EmptyState icon={CalendarCheck2} title="No attendance recorded yet" body="Record attendance from a scanner CSV to start building history."
                action={<ButtonLink href={`${staffBase}/attendance/record${filters.batchId ? `?batchId=${filters.batchId}` : ''}`} size="sm">Record attendance</ButtonLink>} />
            } />
          </Card>
        </Refreshing>
      )}
    </div>
  );
}
