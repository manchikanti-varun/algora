'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, History, Info, MessageSquareText, MoreHorizontal, Sparkles } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { Button, ButtonLink, Card, DifficultyBadge, EmptyState, ErrorState, FilterChips, IconButton, IconLink, InlineSelect, LinkPending, Menu, Modal, PageHeader, PageSkeleton, Popover, ProgressBar, SearchInput, LinkifiedText } from '@/components/ui';
import { FeedbackForm } from '@/components/student/FeedbackForm';
import { useSync } from '@/components/student/SyncProvider';
import { ProblemDetails } from '@/components/student/ProblemDetails';
import { SubmissionDetails } from '@/components/student/SubmissionDetails';
import { SolveBadge, solvedCount, TrackingNotice, useSolveState } from '@/components/student/SolveStatus';
import { useApi } from '@/hooks/useApi';
import { useUrlState } from '@/hooks/useUrlState';
import { api, qs } from '@/lib/api';
import type { Mode } from '@/components/ai/StudentMentor';
const StudentMentor = dynamic(() => import('@/components/ai/StudentMentor'), { ssr: false });
interface P { _id: string; title: string; url: string; slug: string; difficulty: 'EASY' | 'MEDIUM' | 'HARD'; problemNumber: number | null; points: number; topics: string[]; verified: boolean; catalogEligible?: boolean; hasAiHistory?: boolean; evidence: { firstVerifiedAt: string | null; earliestObservedSolvedAt?: string | null; latestObservedSolvedAt: string | null; submissionUrl?: string | null; submissionCount?: number } | null }
interface R { chapter: { _id: string; title: string; description?: string; studentAiEnabled: boolean; aiEnabled: boolean }; course: { _id: string; title: string }; batchName: string; feedback?: { open: boolean }; problems: P[]; prev: { _id: string; title: string } | null; next: { _id: string; title: string } | null }
interface Course { batchCourseId: string; chapters: { _id: string }[] }
const DIFFS = [{ value: '', label: 'All difficulties' }, { value: 'EASY', label: 'Easy' }, { value: 'MEDIUM', label: 'Medium' }, { value: 'HARD', label: 'Hard' }];
// URL values stay `verified` / `awaiting` so saved and shared links keep filtering.
const STATUSES = [{ value: '', label: 'All problems' }, { value: 'verified', label: 'Solved' }, { value: 'awaiting', label: 'Not solved' }];
function NotAvailable() {
  return (
    <div>
      <PageHeader title="Chapter not available" breadcrumbs={[{ label: 'My Learning', href: '/student/courses' }, { label: 'Chapter' }]} />
      <Card><EmptyState title="This chapter is not available to you." action={<ButtonLink href="/student/courses" variant="secondary">Back to My Learning</ButtonLink>} /></Card>
    </div>
  );
}
function Inner() {
  const { chapterId } = useParams<{ chapterId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const batchCourseId = searchParams.get('batchCourseId') ?? '';
  const initialAi = searchParams.get('ai');
  const [mentor, setMentor] = useState<string | null>(null);
  const [mentorMode, setMentorMode] = useState<Mode | undefined>();
  const [detailsFor, setDetailsFor] = useState<P | null>(null);
  const [historyFor, setHistoryFor] = useState<{ slug: string; title: string } | null>(null);
  const stateOf = useSolveState();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // Whether this student already sent feedback is learned on demand (when the form opens or after submitting), never on page load.
  const [feedbackSent, setFeedbackSent] = useState(false);
  const { version } = useSync();
  const [f, setF, resetF] = useUrlState({ q: '', diff: '', status: '' });
  // Old links have no batchCourseId: find the course that contains this chapter.
  const courses = useApi<{ items: Course[] }>(batchCourseId ? null : '/student/courses');
  const found = courses.data?.items.find((c) => c.chapters.some((ch) => ch._id === chapterId))?.batchCourseId;
  useEffect(() => { if (!batchCourseId && found) router.replace(`/student/chapters/${chapterId}${qs({ batchCourseId: found })}`); }, [batchCourseId, found, chapterId, router]);
  // Kept on screen while it refreshes after a progress update; the next chapter starts from its own skeleton.
  const r = useApi<R>(batchCourseId ? `/student/chapters/${chapterId}${qs({ batchCourseId, v: version })}` : null, { keep: `chapter:${chapterId}:${batchCourseId}` });
  const refreshChapter = r.reload;
  useEffect(() => {
    if (!batchCourseId) return;
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshChapter(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [batchCourseId, refreshChapter]);
  if (!batchCourseId) {
    if (courses.error) return <ErrorState message={courses.error} retry={courses.reload} />;
    if (courses.data && !found) return <NotAvailable />;
    return <PageSkeleton variant="list" rows={5} label="Loading chapter" />;
  }
  if (r.error) return r.error === 'Chapter not found' ? <NotAvailable /> : <ErrorState message={r.error} retry={r.reload} />;
  if (!r.data) return <PageSkeleton variant="list" rows={5} label="Loading chapter" />;
  const d = r.data;
  const selectedProblem = d.problems.find((problem) => problem._id === (mentor || initialAi));
  const closeMentor = () => {
    setMentor(null);
    setMentorMode(undefined);
    if (initialAi) {
      const params = new URLSearchParams(searchParams);
      params.delete('ai');
      router.replace(`/student/chapters/${chapterId}?${params}`, { scroll: false });
    }
  };
  const search = f.q.trim().toLowerCase();
  const shown = d.problems.filter((p) => (!f.diff || p.difficulty === f.diff) &&
    (!f.status || (f.status === 'verified') === p.verified) &&
    (!search || p.title.toLowerCase().includes(search) || p.slug.includes(search) || String(p.problemNumber) === search || p.topics.some((t) => t.toLowerCase().includes(search))));
  const verified = d.problems.filter((p) => p.verified).length;
  // The next thing to do: the first unsolved problem in the current view gets the primary Solve button.
  const nextId = shown.find((p) => !p.verified)?._id;
  const pointsBy = Object.fromEntries(d.problems.map((p) => [p.difficulty, p.points])) as Partial<Record<P['difficulty'], number>>;
  const practice = (p: P) => { void api('/student/ai/practice', { method: 'PUT', body: { batchCourseId, problemId: p._id } }).catch(() => {}); };
  const link = (c: { _id: string }) => `/student/chapters/${c._id}?batchCourseId=${batchCourseId}`;
  const chips = [
    ...(f.q ? [{ key: 'q', label: `“${f.q}”`, onRemove: () => setF({ q: '' }) }] : []),
    ...(f.diff ? [{ key: 'd', label: DIFFS.find((o) => o.value === f.diff)?.label ?? f.diff, onRemove: () => setF({ diff: '' }) }] : []),
    ...(f.status ? [{ key: 's', label: STATUSES.find((o) => o.value === f.status)?.label ?? f.status, onRemove: () => setF({ status: '' }) }] : []),
  ];
  return (
    <div className="space-y-6">
      <PageHeader title={d.chapter.title} subtitle={d.chapter.description ? <span className="block max-w-3xl whitespace-pre-line"><LinkifiedText text={d.chapter.description} /></span> : d.batchName}
        breadcrumbs={[{ label: 'My Learning', href: '/student/courses' }, { label: d.course.title, href: `/student/courses/${batchCourseId}` }, { label: d.chapter.title }]}
        actions={(d.problems.length > 0 || d.feedback?.open) && (
          <div className="flex flex-wrap items-center justify-end gap-4">
            {d.feedback?.open && (feedbackSent
              ? <span className="inline-flex items-center gap-1.5 text-sm text-success-fg"><CheckCircle2 size={16} aria-hidden />Feedback submitted</span>
              : <Button variant="secondary" size="sm" onClick={() => setFeedbackOpen(true)}>Give feedback</Button>)}
            {d.problems.length > 0 && (
              <div className="w-56">
                <p className="mb-1 text-right text-[13px] font-medium text-fg">{solvedCount(verified, d.problems.length)}</p>
                <ProgressBar value={(verified / d.problems.length) * 100} label="Chapter progress" />
              </div>
            )}
          </div>
        )} />
      <FeedbackForm chapterId={chapterId} batchCourseId={batchCourseId} open={feedbackOpen} onClose={() => setFeedbackOpen(false)} onSubmitted={() => setFeedbackSent(true)} onAlreadySubmitted={() => setFeedbackSent(true)} />
      <TrackingNotice />
      <Card flush>
        <div className="space-y-2 border-b border-line px-4 py-2.5">
          <div className="grid gap-2 sm:grid-cols-[minmax(240px,1fr)_180px_180px_auto]">
            <SearchInput label="Search problems" placeholder="Search problems or topics" value={f.q} onChange={(v) => setF({ q: v })} />
            <InlineSelect label="Difficulty" value={f.diff} onChange={(v) => setF({ diff: v })} options={DIFFS} />
            <InlineSelect label="Status" value={f.status} onChange={(v) => setF({ status: v })} options={STATUSES} />
            <Popover label="How solve status works" button={<Info size={16} aria-hidden />} className="w-8 justify-self-end px-0">
              <div className="space-y-2 text-[13px] text-fg-muted">
                <p><span className="font-medium text-fg">Solved</span> means CodeEdge saw an accepted submission for the problem from your connected LeetCode account.</p>
                <p>Progress updates run automatically. Use <span className="font-medium text-fg">Update progress</span> at the top of the page after you solve something.</p>
                {Object.keys(pointsBy).length > 0 && <p>Points per solved problem: {(['EASY', 'MEDIUM', 'HARD'] as const).filter((k) => pointsBy[k] !== undefined).map((k) => `${k[0]}${k.slice(1).toLowerCase()} ${pointsBy[k]}`).join(' · ')}.</p>}
              </div>
            </Popover>
          </div>
          <FilterChips chips={chips} onClear={resetF} />
        </div>
        {!d.problems.length ? <EmptyState compact title="No problems yet" body="Your trainer has not added problems to this chapter." />
          : !shown.length ? <EmptyState compact title="No problems match" body="Try a different search or clear the filters." action={<Button variant="secondary" size="sm" onClick={resetF}>Clear filters</Button>} /> : (
            <ul className="divide-y divide-line" aria-label="Problems">
              {shown.map((p) => {
                const state = stateOf(p.verified);
                const submission = p.verified ? p.evidence?.submissionUrl ?? null : null;
                const manySubmissions = p.verified && (p.evidence?.submissionCount ?? 0) > 1;
                const ai = d.chapter.aiEnabled && p.catalogEligible ? 'ask' : p.hasAiHistory ? 'history' : null;
                const openLabel = `Open ${p.title} on LeetCode`;
                return (
                  <li key={p._id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_5.5rem_8.5rem_auto]">
                    <div className="col-start-1 row-start-1 min-w-0">
                      <p className="font-medium text-fg">{p.title}</p>
                      {p.topics.length > 0 && (
                        <ul className="mt-1 flex flex-wrap gap-1" aria-label={`Topics for ${p.title}`}>
                          {p.topics.map((t) => (
                            <li key={t}><button type="button" onClick={() => setF({ q: t })} title={`Show problems about ${t}`}
                              className="rounded bg-subtle px-1.5 py-0.5 text-[11px] text-fg-muted hover:text-fg focus-visible:outline-2">{t}</button></li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <span className="col-start-1 row-start-2 sm:col-start-2 sm:row-start-1"><DifficultyBadge d={p.difficulty} /></span>
                    <span className="col-start-2 row-start-1 justify-self-end sm:col-start-3 sm:justify-self-start"><SolveBadge state={state} /></span>
                    <div className="col-start-2 row-start-2 flex items-center justify-end gap-1 sm:col-start-4 sm:row-start-1">
                      {!p.verified ? (
                        <ButtonLink external href={p.url} variant={p._id === nextId ? 'primary' : 'secondary'} size="sm" icon={<ExternalLink size={14} aria-hidden />} onClick={() => practice(p)}>
                          Solve<span className="sr-only"> {p.title} on LeetCode (opens in a new tab)</span>
                        </ButtonLink>
                      ) : submission ? (
                        <ButtonLink external href={submission} variant="secondary" size="sm" icon={<ExternalLink size={14} aria-hidden />}>
                          View submission<span className="sr-only"> for {p.title} on LeetCode (opens in a new tab)</span>
                        </ButtonLink>
                      ) : null}
                      {/* Secondary actions: inline icons from sm up, one labelled menu on phones. */}
                      <span className="hidden items-center gap-1 sm:inline-flex">
                        {p.verified && <IconLink label={openLabel} href={p.url} icon={<ExternalLink size={15} aria-hidden />} onClick={() => practice(p)} />}
                        <IconButton label={`Details for ${p.title}`} icon={<Info size={15} aria-hidden />} onClick={() => setDetailsFor(p)} />
                        {manySubmissions && <IconButton label={`Submission history for ${p.title}`} icon={<History size={15} aria-hidden />} onClick={() => setHistoryFor({ slug: p.slug, title: p.title })} />}
                        {ai === 'ask' && <Button size="sm" variant="ghost" title={`Ask AI about ${p.title}`} icon={<Sparkles size={14} aria-hidden />} onClick={() => setMentor(p._id)}>Ask AI</Button>}
                        {ai === 'history' && <IconButton label={`AI history for ${p.title}`} icon={<MessageSquareText size={15} aria-hidden />} onClick={() => setMentor(p._id)} />}
                      </span>
                      <span className="sm:hidden">
                          <Menu label={`More actions for ${p.title}`} icon={<MoreHorizontal size={16} aria-hidden />} items={[
                            { label: 'Problem details', icon: <Info size={15} aria-hidden />, onSelect: () => setDetailsFor(p) },
                            { label: 'Open on LeetCode', href: p.url, external: true, icon: <ExternalLink size={15} aria-hidden />, hidden: !p.verified },
                            { label: 'Submission history', icon: <History size={15} aria-hidden />, hidden: !manySubmissions, onSelect: () => setHistoryFor({ slug: p.slug, title: p.title }) },
                            { label: 'Ask AI', icon: <Sparkles size={15} aria-hidden />, hidden: ai !== 'ask', onSelect: () => setMentor(p._id) },
                            { label: 'AI history', icon: <MessageSquareText size={15} aria-hidden />, hidden: ai !== 'history', onSelect: () => setMentor(p._id) },
                          ]} />
                        </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      </Card>
      <Modal open={!!detailsFor} onClose={() => setDetailsFor(null)} title="Problem details" description={detailsFor?.title}>
        {detailsFor && <ProblemDetails key={detailsFor._id} problemId={detailsFor._id} batchCourseId={batchCourseId}
          onOpenOriginal={() => practice(detailsFor)}
          onOpenHints={d.chapter.aiEnabled ? () => { setMentorMode('Hint'); setMentor(detailsFor._id); setDetailsFor(null); } : undefined} />}
      </Modal>
      <Modal open={!!historyFor} onClose={() => setHistoryFor(null)} title="Submission history" description={historyFor?.title}>
        {historyFor && <SubmissionDetails key={`${historyFor.slug}:${version}`} slug={historyFor.slug} />}
      </Modal>
      {selectedProblem && <StudentMentor key={selectedProblem._id} selection={{ batchCourseId, problemId: selectedProblem._id }} close={closeMentor} initialMode={mentorMode} chapterAvailable={d.chapter.aiEnabled} onAvailabilityChange={refreshChapter} />}
      {(d.prev || d.next) && (
        <nav className="grid gap-3 sm:grid-cols-2" aria-label="Chapter navigation">
          {d.prev ? (
            <Link href={link(d.prev)} prefetch={false} className="flex items-center gap-3 rounded-lg border border-line bg-surface p-4 transition-colors hover:border-line-strong hover:bg-hover">
              <ChevronLeft size={18} aria-hidden className="shrink-0 text-fg-subtle" />
              <span className="min-w-0"><span className="flex items-center gap-1.5 text-xs text-fg-subtle">Previous chapter<LinkPending className="!size-3" /></span><span className="block truncate text-sm font-medium text-fg">{d.prev.title}</span></span>
            </Link>
          ) : <span />}
          {d.next ? (
            <Link href={link(d.next)} prefetch={false} className="flex items-center justify-end gap-3 rounded-lg border border-line bg-surface p-4 text-right transition-colors hover:border-line-strong hover:bg-hover sm:col-start-2">
              <span className="min-w-0"><span className="flex items-center justify-end gap-1.5 text-xs text-fg-subtle"><LinkPending className="!size-3" />Next chapter</span><span className="block truncate text-sm font-medium text-fg">{d.next.title}</span></span>
              <ChevronRight size={18} aria-hidden className="shrink-0 text-fg-subtle" />
            </Link>
          ) : null}
        </nav>
      )}
    </div>
  );
}
export default function Page() { return <Suspense fallback={<PageSkeleton variant="list" rows={5} label="Loading chapter" />}><Inner /></Suspense>; }
