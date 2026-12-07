'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { ArrowRight, Clock } from 'lucide-react';
import { Badge, Button, ButtonLink, Card, EmptyState, ErrorState, Notice, PageHeader, PageSkeleton, useToast } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage } from '@/lib/api';
interface Join {
  batch: { name: string; college: string | null; open: boolean };
  state: 'NONE' | 'PENDING' | 'ENROLLED';
  courseHref?: string;
}
/**
 * The batch's shareable registration link. A signed-out visitor is sent to sign in or register first and comes back here.
 * The student then requests access; a Super Admin approves it, and the page offers Open Course.
 */
export default function Page() {
  const { code } = useParams<{ code: string }>();
  const join = useApi<Join>(`/student/join/${encodeURIComponent(code)}`);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // While waiting, coming back to the tab checks again, so an approval shows up without a manual reload.
  const { reload } = join;
  const pending = join.data?.state === 'PENDING';
  useEffect(() => {
    if (!pending) return;
    const check = () => { if (!document.hidden) void reload(); };
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [pending, reload]);
  async function requestAccess() {
    if (busy) return;
    setBusy(true);
    try {
      join.setData(await api<Join>(`/student/join/${encodeURIComponent(code)}/request`, { method: 'POST', body: {} }));
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  if (join.error) {
    if (join.error === 'This registration link is not valid.') {
      return <Card><EmptyState title="This registration link is not valid" body="Check the link with your trainer or college coordinator." /></Card>;
    }
    return <ErrorState message={join.error} retry={join.reload} />;
  }
  if (!join.data) return <PageSkeleton />;
  const { batch, state } = join.data;
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title={batch.name} subtitle={batch.college ?? undefined} docTitle={`Join ${batch.name}`} />
      <Card>
        {state === 'ENROLLED' ? (
          <div className="space-y-4">
            <Badge tone="success">Enrolled</Badge>
            <p className="text-sm text-fg">You have access to this batch.</p>
            <ButtonLink href={join.data.courseHref ?? '/student/courses'} icon={<ArrowRight size={16} aria-hidden />}>Open Course</ButtonLink>
          </div>
        ) : state === 'PENDING' ? (
          <div className="space-y-4">
            <Badge tone="warning"><Clock size={13} aria-hidden />Pending Approval</Badge>
            <Notice tone="info">Your access request is awaiting approval.</Notice>
            <Button variant="secondary" size="sm" onClick={() => void join.reload()} loading={join.loading} loadingText="Checking…">Check again</Button>
          </div>
        ) : !batch.open ? (
          <Notice tone="warn">This batch is no longer accepting new students.</Notice>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-fg">Request access to this batch. You can open the course after your request is approved.</p>
            <Button onClick={() => void requestAccess()} loading={busy} loadingText="Requesting…">Request Access</Button>
          </div>
        )}
      </Card>
    </div>
  );
}
