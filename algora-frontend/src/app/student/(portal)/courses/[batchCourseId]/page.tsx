'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Badge, ButtonLink, Card, EmptyState, ErrorState, PageHeader, PageSkeleton, ProgressBar, LinkPending } from '@/components/ui';
import { useSync } from '@/components/student/SyncProvider';
import { SolveBadge, solvedCount } from '@/components/student/SolveStatus';
import type { Dashboard } from '@/components/student/types';
import { useApi } from '@/hooks/useApi';
import { qs } from '@/lib/api';
export default function Page() {
  const { batchCourseId } = useParams<{ batchCourseId: string }>();
  const { version } = useSync();
  // Kept on screen while it refreshes after a progress update (version change); a different course never shows old data.
  const d = useApi<Dashboard>(`/student/dashboard${qs({ batchCourseId, v: version })}`, { keep: `course:${batchCourseId}` });
  if (d.error) return <ErrorState message={d.error} retry={d.reload} />;
  if (!d.data) return <PageSkeleton variant="list" rows={6} label="Loading course" />;
  const { selected, summary: s, chapters } = d.data;
  if (!selected || selected.batchCourseId !== batchCourseId) {
    return (
      <div>
        <PageHeader title="Course not available" breadcrumbs={[{ label: 'My Learning', href: '/student/courses' }, { label: 'Course' }]} />
        <Card><EmptyState title="This course is not available to you" body="It may have been removed from your batch." action={<ButtonLink href="/student/courses" variant="secondary">Back to My Learning</ButtonLink>} /></Card>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <PageHeader title={selected.courseTitle} subtitle={selected.batchName}
        breadcrumbs={[{ label: 'My Learning', href: '/student/courses' }, { label: selected.courseTitle }]}
        actions={s && (
          <div className="w-56">
            <p className="mb-1 text-right text-[13px] font-medium text-fg">{solvedCount(s.verifiedSolved, s.accessibleProblems)}</p>
            <ProgressBar value={s.completionPct} label="Course progress" />
          </div>
        )} />
      <Card flush>
        {!chapters.length ? <EmptyState title="No chapters yet" body="Your trainer makes chapters visible as the course goes on." /> : (
          <ol className="divide-y divide-line">
            {chapters.map((c, i) => (
              <li key={c.chapterId}>
                <Link href={`/student/chapters/${c.chapterId}?batchCourseId=${batchCourseId}`} prefetch={false} className="block px-4 py-3 transition-colors hover:bg-hover">
                  <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
                    <span className="flex min-w-0 gap-2"><span className="w-5 shrink-0 tabular-nums text-fg-subtle">{i + 1}.</span><span className="truncate font-medium text-fg">{c.title}</span></span>
                    <span className="flex shrink-0 items-center gap-2 tabular-nums text-[13px] text-fg-muted"><LinkPending />{c.feedbackOpen && <Badge tone="info">Feedback open</Badge>}{c.total > 0 && c.solved === c.total ? <SolveBadge state="solved" label="All solved" /> : solvedCount(c.solved, c.total)}</span>
                  </div>
                  <ProgressBar value={c.completionPct} size="sm" label={`${c.title} progress`} className="pl-7" />
                </Link>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
