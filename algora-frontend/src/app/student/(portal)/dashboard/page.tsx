'use client';
import Link from 'next/link';
import { ArrowRight, BookOpen, CircleCheck, ExternalLink, GraduationCap, Target, Trophy, Zap } from 'lucide-react';
import { Badge, ButtonLink, Card, Popover, DifficultyBadge, EmptyState, ErrorState, Grid, PageHeader, PageSkeleton, ProgressBar, StatCard, LinkIcon, Notice } from '@/components/ui';
import { ContextPicker } from '@/components/student/ContextPicker';
import { ProgressNotices, ProgressStatusLine } from '@/components/student/SyncProvider';
import { SolveBadge, solvedCount } from '@/components/student/SolveStatus';
import { useDashboardExtras, useStudentDashboard } from '@/components/student/useContextChoice';
import { useAuth } from '@/lib/auth';
import { useApi } from '@/hooks/useApi';
export default function Page() {
  const { user } = useAuth();
  const { data, error, reload, selectedId, choose } = useStudentDashboard();
  const { batchRank, previousPractice } = useDashboardExtras(data);
  // Batches the student has asked to join and that are still waiting for approval.
  const requests = useApi<{ items: { batchName: string; requestedAt: string }[] }>('/student/access-requests');
  const first = user?.fullName.split(' ')[0];
  const title = first ? `Welcome back, ${first}` : 'Welcome back';
  if (error) return <ErrorState message={error} retry={reload} />;
  if (!data) return <PageSkeleton />;
  const s = data.summary;
  const bc = data.selected?.batchCourseId;
  const current = data.chapters.find((c) => c.solved < c.total);
  const next = current?.problems?.find((p) => !p.verified);
  return (
    <div className="space-y-6">
      <PageHeader title={title} docTitle="Home" subtitle={data.selected ? `${data.selected.courseTitle} · ${data.selected.batchName}` : undefined}
        actions={<ContextPicker contexts={data.contexts} value={selectedId} onChange={choose} />} />
      <ProgressNotices />
      {requests.data?.items.map((r) => <Notice key={r.batchName} tone="info" title={`${r.batchName} · Pending Approval`}>Your access request is awaiting approval.</Notice>)}
      {previousPractice && <Card title="Continue practice" description={`${previousPractice.course} · ${previousPractice.chapter}`}>
        <p className="mb-3 font-medium">{previousPractice.title} <DifficultyBadge d={previousPractice.difficulty} /></p>
        <div className="flex flex-wrap gap-2">
          <ButtonLink external variant="secondary" href={previousPractice.url}>Continue on LeetCode</ButtonLink>
          {previousPractice.allowed && <ButtonLink variant="ghost" href={`/student/chapters/${previousPractice.chapterId}?batchCourseId=${previousPractice.batchCourseId}&ai=${previousPractice.problemId}`}>Ask AI</ButtonLink>}
        </div>
      </Card>}
      {!s || !bc ? (
        <Card><EmptyState icon={GraduationCap} title="You are not enrolled in a course yet"
          body="Your trainer enrolls you using your roll number. Once that is done, your course and progress appear here." /></Card>
      ) : (
        <>
          <Card tone="accent" title="Continue learning">
            {!s.accessibleProblems ? (
              <p className="text-sm text-fg-muted">Your trainer hasn’t made any problems available yet. Check back when your next chapter opens.</p>
            ) : current ? (
              <div className="grid items-center gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
                <div className="space-y-2">
                  <p className="text-xl font-semibold tracking-tight text-fg">{current.title}</p>
                  <p className="text-[13px] font-medium text-fg">{solvedCount(current.solved, current.total)}</p>
                  <ProgressBar value={current.completionPct} label={`${current.title} progress`} />
                </div>
                <div className="space-y-3 md:border-l md:border-accent-line md:pl-5">
                {next && (
                  <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
                    <span>Next up:</span><span className="font-medium text-fg">{next.title}</span><DifficultyBadge d={next.difficulty} />
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <ButtonLink href={`/student/chapters/${current.chapterId}?batchCourseId=${bc}`} icon={<ArrowRight size={16} aria-hidden />}>Continue learning</ButtonLink>
                  {next?.url && <ButtonLink external href={next.url} variant="secondary" icon={<ExternalLink size={15} aria-hidden />}>Open on LeetCode<span className="sr-only"> (opens in a new tab)</span></ButtonLink>}
                </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-fg">Every problem in your visible chapters is solved. New chapters appear here when your trainer makes them visible.</p>
                <ButtonLink href={`/student/courses/${bc}`} variant="secondary">Open course</ButtonLink>
              </div>
            )}
            <ProgressStatusLine />
          </Card>
          <Grid>
            <StatCard label="Solved problems" icon={<CircleCheck size={16} />} value={`${s.verifiedSolved} / ${s.accessibleProblems}`} tone="good" />
            <StatCard label="Completion" icon={<Target size={16} />} value={s.completionPct === null ? '—' : `${s.completionPct}%`} hint={s.completionPct === null ? 'No chapters visible yet' : undefined} />
            <StatCard label="Points" icon={<Zap size={16} />} value={s.points} hint={<Popover label="Scoring rules" button="Scoring rules" size="xs"><p className="p-3">Easy {s.scoring.EASY} · Medium {s.scoring.MEDIUM} · Hard {s.scoring.HARD} points per solved problem</p></Popover>} />
            <StatCard label="Batch rank" icon={<Trophy size={16} />} value={batchRank === undefined ? '…' : batchRank ? `#${batchRank}` : 'Unranked'} href="/student/leaderboard"
              hint={batchRank === undefined ? 'Loading your position' : batchRank ? 'View leaderboard' : 'After your first solved problem'} />
          </Grid>
          <Card title="Chapters" description={`${s.completedChapters} of ${s.unlockedChapters} complete`} flush>
            {!data.chapters.length ? <EmptyState compact title="No chapters yet" body="Your trainer makes chapters visible as the course goes on." /> : (
              <ul className="divide-y divide-line">
                {data.chapters.map((c) => (
                  <li key={c.chapterId}>
                    <Link href={`/student/chapters/${c.chapterId}?batchCourseId=${bc}`} prefetch={false} className="grid items-center gap-3 px-5 py-3 transition-colors hover:bg-hover sm:grid-cols-[minmax(0,1fr)_minmax(120px,0.6fr)_auto]">
                      <div className="flex min-w-0 items-center gap-3 text-sm">
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-subtle text-accent-fg"><LinkIcon><BookOpen size={16} aria-hidden /></LinkIcon></span>
                        <span className="min-w-0"><span className="block break-words font-medium text-fg">{c.title}</span>
                          <span className="tabular-nums text-xs text-fg-muted">{solvedCount(c.solved, c.total)}</span></span>
                      </div>
                      <ProgressBar value={c.completionPct} size="sm" label={`${c.title} progress`} />
                      <span className="flex items-center justify-between gap-3">{c.total > 0 && c.solved === c.total ? <SolveBadge state="solved" label="All solved" /> : <Badge tone="neutral">{c.total ? `${c.total - c.solved} left` : 'No problems'}</Badge>}<ArrowRight size={16} aria-hidden className="text-accent-fg" /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
