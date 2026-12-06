'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  Activity, ArrowUpRight, BookOpen, Inbox, ChartNoAxesCombined, GraduationCap, History, House, LayoutDashboard, LibraryBig, LogOut, Menu as MenuIcon,
  CalendarCheck2, ClipboardCheck, PanelLeftClose, PanelLeftOpen, QrCode, School, Sparkles, Search, SlidersHorizontal, Trophy, UserRound, UserRoundCog, UsersRound, X, type LucideIcon,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '@/lib/api';
import { useAuth, type Role, type SessionUser } from '@/lib/auth';
import { loginHref, portalOf, type Portal, type StaffArea } from '@/lib/nav';
import { homeOfHere } from '@/lib/go';
import { ButtonLink, cx, EmptyState, Menu, PageSkeleton, useToast, type MenuItem, LinkIcon } from './ui';
import { themeMenuItems, useTheme } from './ThemePicker';
import { BrandLogo, BrandMark } from './BrandMark';

const StudentAttendanceQrDialog = dynamic(
  () => import('./attendance/AttendanceQr').then((module) => module.StudentAttendanceQrDialog),
  { ssr: false, loading: () => <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-black/30 text-sm text-white">Loading attendance QR…</div> },
);
const CommandPalette = dynamic(
  () => import('./manage/CommandPalette').then((module) => module.CommandPalette),
  { ssr: false, loading: () => <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-black/30 text-sm text-white">Loading search…</div> },
);

export interface NavItem { href: string; label: string; icon: LucideIcon; roles?: Role[]; match?: string[] }
export interface NavSection { section: string; items: NavItem[] }

/**
 * UI guard only. Every API call is independently authorised by the backend.
 * Signed out: go to the portal's sign-in with the current internal path in `next`, so the user lands back here.
 * Signed in to the other portal: stay put and explain, with a link to the user's own home (no silent bounce).
 */
function useGuard(portal: Portal) {
  const { user, loading, expired, replaced, signedOut } = useAuth();
  const router = useRouter();
  // The URL prefix must match the role: /student for students, /trainer for trainers and /admin for the Super Admin.
  const ok = !!user && portalOf(user.role) === portal;
  useEffect(() => {
    if (loading || user) return;
    router.replace(loginHref(portal, signedOut ? null : `${window.location.pathname}${window.location.search}`, replaced ? 'replaced' : expired));
  }, [loading, user, expired, replaced, signedOut, portal, router]);
  return { ok, wrongPortal: !!user && !ok, user };
}
export function WrongPortal({ role }: { role: Role }) {
  const area = role === 'STUDENT' ? 'the student area' : role === 'TRAINER' ? 'the trainer area' : 'the admin area';
  return (
    <main className="grid min-h-screen place-items-center bg-canvas p-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-fg">This page is not available for your account</h1>
        <p className="mt-2 text-sm text-fg-muted">You are signed in for {area}. This page belongs to a different area.</p>
        <div className="mt-5"><ButtonLink href={homeOfHere(role)}>Go to my {role === 'STUDENT' ? 'dashboard' : 'overview'}</ButtonLink></div>
      </div>
    </main>
  );
}
const isActive = (path: string, item: NavItem, home: string) =>
  path === item.href || (item.href !== home && path.startsWith(item.href + '/')) || !!item.match?.some((m) => path.startsWith(m));
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
const roleLabel = (u: SessionUser) => (u.role === 'SUPER_ADMIN' ? 'Super Admin' : u.role === 'TRAINER' ? 'Trainer' : 'Student');

const Logo = ({ href, collapsed, height = 44 }: { href: string; collapsed?: boolean; height?: number }) => (
  <Link href={href} prefetch={false} aria-label="CodeEdge home" className="flex items-center">
    {/* The collapsed desktop sidebar has room for the mark only; everywhere else the full logo is shown. */}
    <span className={cx(collapsed && 'lg:hidden')}><BrandLogo height={height} /></span>
    {collapsed && <span className="hidden lg:inline-flex"><BrandMark size={40} /></span>}
  </Link>
);

/** Account menu: identity, profile (students), theme and sign out. */
function AccountMenu({ user, extra = [], onSignOut }: { user: SessionUser; extra?: MenuItem[]; onSignOut: () => void }) {
  const theme = useTheme();
  return (
    <Menu label="Account menu" nameFromLabel variant="ghost" size="sm" align="end"
      button={<span className="grid h-7 w-7 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent-fg ring-1 ring-accent-line">{initials(user.fullName)}</span>}
      header={<div className="min-w-0"><p className="truncate text-sm font-medium text-fg">{user.fullName}</p><p className="truncate text-xs text-fg-subtle">{user.email}</p><p className="mt-0.5 text-xs text-fg-subtle">{roleLabel(user)}{user.trainerId ? ` · ${user.trainerId}` : ''}</p></div>}
      items={[...extra, ...(extra.length ? ['separator' as const] : []), ...themeMenuItems(theme), 'separator', { label: 'Sign out', icon: <LogOut size={15} aria-hidden />, onSelect: onSignOut }]} />
  );
}

// ---------------------------------------------------------------------------------------------------------------- manage
const COLLAPSE_KEY = 'algora.sidebarCollapsed';
export function StaffShell({ area, children }: { area: StaffArea; children: ReactNode }) {
  const { ok, wrongPortal } = useGuard(area);
  const base = `/${area}`;
  const nav = staffNav(base);
  const { user, logout } = useAuth();
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const openDrawer = () => { drawerRef.current?.showModal(); setOpen(true); };
  const closeDrawer = () => { if (drawerRef.current?.open) drawerRef.current.close(); setOpen(false); };
  // Read once on the client; the shell renders a skeleton on the server, so there is no hydration difference.
  const [collapsed, setCollapsed] = useState(() => { try { return typeof window !== 'undefined' && localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; } });
  const [search, setSearch] = useState(false);
  useEffect(() => {
    const desktop = matchMedia('(min-width: 1024px)');
    const resize = () => { if (desktop.matches) drawerRef.current?.close(); };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, []);
  const toggleCollapsed = () => setCollapsed((v) => { try { localStorage.setItem(COLLAPSE_KEY, v ? '0' : '1'); } catch { /* ignore */ } return !v; });
  useEffect(() => {
    if (!ok) return;
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault(); setSearch((value) => !value);
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [ok]);
  const toast = useToast();
  if (wrongPortal && user) return <WrongPortal role={user.role} />;
  if (!ok || !user) return <div className="mx-auto max-w-6xl p-8"><PageSkeleton /></div>;
  const home = `${base}/dashboard`;
  const sections = nav.map((s) => ({ ...s, items: s.items.filter((i) => !i.roles || i.roles.includes(user.role)) })).filter((s) => s.items.length);
  const items = sections.flatMap((s) => s.items);
  const current = items.find((i) => isActive(path, i, home));
  // A route that exists in the navigation for another role only (for example a trainer typing an admin URL).
  const forbidden = nav.flatMap((s) => s.items).find((i) => i.roles && !i.roles.includes(user.role) && isActive(path, i, home));
  const actions = [
    ...(user.canManageCourses ? [{ href: `${base}/courses/new`, label: 'Create course' }] : []),
    { href: `${base}/batches/new`, label: 'Create batch' },
  ];
  const signOut = async () => {
    try {
      await logout();
      router.replace(`${base}/login`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const narrow = collapsed && !open;
  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col">
      <div className={cx('mb-5 flex items-center justify-between px-2', narrow && 'lg:justify-center lg:px-0')}>
        <Logo href={home} collapsed={narrow} />
        {open && <button type="button" onClick={closeDrawer} aria-label="Close navigation" className="grid h-8 w-8 place-items-center rounded-md text-nav-fg hover:bg-nav-hover lg:hidden"><X size={17} /></button>}
      </div>
      <div className="-mx-1 flex-1 space-y-5 overflow-y-auto px-1">
        {sections.map((s) => (
          <div key={s.section}>
            <p className={cx('mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-nav-fg-muted', narrow && 'lg:sr-only')}>{s.section}</p>
            <ul className="space-y-0.5">
              {s.items.map((i) => {
                const on = isActive(path, i, home);
                return (
                  <li key={i.href}>
                    <Link href={i.href} onClick={closeDrawer} prefetch={false} aria-current={on ? 'page' : undefined} title={narrow ? i.label : undefined}
                      className={cx('flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors', narrow && 'lg:justify-center lg:px-0',
                        on ? 'bg-nav-active font-semibold text-accent-fg' : 'text-nav-fg hover:bg-nav-hover hover:text-fg')}>
                      <LinkIcon><i.icon size={16} className="shrink-0" aria-hidden /></LinkIcon><span className={cx('truncate', narrow && 'lg:sr-only')}>{i.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <div className="mt-4 border-t border-line pt-3">
        <div className={cx('mb-2 flex items-center gap-2 px-2', narrow && 'lg:hidden')}>
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent-fg">{initials(user.fullName)}</span>
          <div className="min-w-0 text-xs"><p className="truncate font-medium text-fg">{user.fullName}</p><p className="truncate text-nav-fg-muted">{roleLabel(user)}</p></div>
        </div>
        <button type="button" onClick={toggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={cx('hidden h-8 w-full items-center gap-2.5 rounded-md px-2 text-[13px] text-nav-fg hover:bg-nav-hover hover:text-fg lg:flex', narrow && 'justify-center px-0')}>
          {collapsed ? <PanelLeftOpen size={16} aria-hidden /> : <PanelLeftClose size={16} aria-hidden />}<span className={cx(narrow && 'sr-only')}>Collapse</span>
        </button>
      </div>
    </nav>
  );
  return (
    <div className="min-h-screen bg-canvas text-fg">
      <a href="#main" className="sr-only z-[70] rounded-md bg-surface px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to content</a>
      <aside className={cx('fixed inset-y-0 left-0 z-30 hidden border-r border-line bg-nav px-3 py-4 lg:block', collapsed ? 'w-16' : 'w-60')}>{sidebar}</aside>
      <dialog ref={drawerRef} onClose={() => setOpen(false)} aria-label="Management navigation"
        className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-64 max-w-[85vw] bg-nav px-3 py-4 lg:hidden">
        {open && sidebar}
      </dialog>
      <div className={cx(collapsed ? 'lg:pl-16' : 'lg:pl-60')}>
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-surface px-3 backdrop-blur sm:px-4 lg:px-6">
          <button type="button" onClick={openDrawer} aria-expanded={open} className="grid h-8 w-8 place-items-center rounded-md text-fg-muted hover:bg-hover lg:hidden" aria-label="Open navigation"><MenuIcon size={18} /></button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg-muted">{current?.label ?? ''}</span>
          <button type="button" aria-keyshortcuts="Meta+K Control+K" onClick={() => setSearch(true)}
            className="flex h-8 items-center gap-2 rounded-md border border-line bg-subtle px-2.5 text-[13px] text-fg-muted hover:bg-hover hover:text-fg sm:w-64">
            <Search size={15} aria-hidden /><span className="hidden flex-1 text-left sm:inline">Search…</span><span className="sr-only sm:hidden">Search</span>
            <kbd className="hidden rounded border border-line bg-surface px-1.5 font-mono text-[11px] text-fg-subtle sm:inline">⌘K</kbd>
          </button>
          <AccountMenu user={user} onSignOut={signOut} />
        </header>
        {search && <CommandPalette destinations={[...items.map((i) => ({ href: i.href, label: i.label })), ...actions]} onClose={() => setSearch(false)} />}
        <main id="main" className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Suspense fallback={<PageSkeleton />}>
            {forbidden ? <EmptyState title="This page is not available" body={`${forbidden.label} is available to the Super Admin only. Everything else you can use is in the sidebar.`} action={<Link className="text-sm font-medium text-accent-fg hover:underline" href={home}>Go to Overview</Link>} /> : children}
          </Suspense>
        </main>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- student
export const STUDENT_NAV: NavItem[] = [
  { href: '/student/dashboard', label: 'Home', icon: House },
  { href: '/student/courses', label: 'My Learning', icon: BookOpen, match: ['/student/chapters'] },
  { href: '/student/leaderboard', label: 'Leaderboard', icon: Trophy },
  { href: '/student/attendance', label: 'Attendance', icon: CalendarCheck2 },
];
export function StudentShell({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  const { ok, wrongPortal } = useGuard('student');
  const { user, logout } = useAuth();
  const path = usePathname();
  const router = useRouter();
  const toast = useToast();
  const [qrOpen, setQrOpen] = useState(false);
  if (wrongPortal && user) return <WrongPortal role={user.role} />;
  if (!ok || !user) return <div className="mx-auto max-w-6xl p-8"><PageSkeleton /></div>;
  const home = '/student/dashboard';
  const signOut = async () => {
    try {
      await logout();
      router.replace('/student/login');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  return (
    <div className="min-h-screen bg-canvas text-fg">
      <a href="#main" className="sr-only z-[70] rounded-md bg-surface px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to content</a>
      <header className="sticky top-0 z-30 border-b border-line bg-surface backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-2 px-4 sm:gap-6 sm:px-6 lg:px-8">
          <Logo href={home} height={40} />
          <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
            {STUDENT_NAV.map((n) => {
              const on = isActive(path, n, home);
              return <Link key={n.href} href={n.href} prefetch={false} aria-current={on ? 'page' : undefined}
                className={cx('flex h-9 items-center gap-2 rounded-lg px-2.5 text-[13px] transition-colors', on ? 'bg-accent-soft font-semibold text-accent-fg' : 'text-fg-muted hover:bg-hover hover:text-fg')}>
                <LinkIcon><n.icon size={15} aria-hidden /></LinkIcon>{n.label}</Link>;
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1.5">
            {aside}
            <AccountMenu user={user} onSignOut={signOut} extra={[
              { label: 'Profile', href: '/student/profile', icon: <UserRound size={15} aria-hidden /> },
              { label: 'Attendance QR', onSelect: () => setQrOpen(true), icon: <QrCode size={15} aria-hidden /> },
              { label: 'My Requests', href: '/student/profile#my-requests', icon: <Inbox size={15} aria-hidden /> },
              { label: 'Connected Accounts', href: '/student/profile#connected-accounts', icon: <ArrowUpRight size={15} aria-hidden /> },
            ]} />
          </div>
        </div>
      </header>
      {qrOpen && <StudentAttendanceQrDialog open onClose={() => setQrOpen(false)} />}
      <main id="main" className="mx-auto max-w-[1440px] px-4 pb-28 pt-6 sm:px-6 lg:px-8 lg:pb-10 md:pt-8">
        <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
      </main>
      {/* Phones and small tablets: bottom tab bar, every destination visible without scrolling. */}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        <ul className="grid grid-cols-5">
          {STUDENT_NAV.map((n) => {
            const on = isActive(path, n, home);
            return <li key={n.href}><Link href={n.href} prefetch={false} aria-current={on ? 'page' : undefined}
              className={cx('flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', on ? 'text-accent-fg' : 'text-fg-muted')}>
              <span className={cx("grid h-[26px] place-items-center rounded-lg px-3 py-1", on && "bg-accent-soft")}><LinkIcon><n.icon size={18} aria-hidden /></LinkIcon></span>{n.label}</Link></li>;
          })}
        </ul>
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- management navigation
/** Sidebar for a management area. `base` is "/trainer" or "/admin"; items marked `roles` are for the Super Admin only. */
export const staffNav = (base: string): NavSection[] => [
  { section: 'Workspace', items: [
    { href: `${base}/dashboard`, label: 'Overview', icon: LayoutDashboard },
    // A batch is the hub for its students, courses, chapter access, feedback, attendance and analytics.
    { href: `${base}/batches`, label: 'Batches', icon: UsersRound },
    // Global find for a student across batches.
    { href: `${base}/students`, label: 'Students', icon: GraduationCap },
    { href: `${base}/attendance`, label: 'Attendance', icon: ClipboardCheck },
  ] },
  { section: 'Content', items: [
    { href: `${base}/courses`, label: 'Courses', icon: BookOpen },
    { href: `${base}/problem-library`, label: 'Problem Library', icon: LibraryBig },
    { href: `${base}/ai-preparation`, label: 'AI Preparation', icon: Sparkles },
  ] },
  { section: 'Insights', items: [
    // Prefetch is disabled for the sidebar: many RSC prefetches at load cost more than they save.
    { href: `${base}/analytics`, label: 'Analytics & Reports', icon: ChartNoAxesCombined, match: [`${base}/reports`] },
    { href: `${base}/leaderboards`, label: 'Leaderboards', icon: Trophy },
  ] },
  { section: 'People & access', items: [
    { href: `${base}/requests`, label: 'Requests', icon: Inbox },
    { href: `${base}/trainers`, label: 'Trainers', icon: UserRoundCog, roles: ['SUPER_ADMIN'] },
    { href: `${base}/colleges`, label: 'Colleges', icon: School, roles: ['SUPER_ADMIN'] },
  ] },
  { section: 'System', items: [
    { href: `${base}/integration`, label: 'LeetCode & Integrations', icon: Activity, roles: ['SUPER_ADMIN'] },
    { href: `${base}/settings`, label: 'Scoring', icon: SlidersHorizontal, roles: ['SUPER_ADMIN'] },
    { href: `${base}/ai-management`, label: 'AI Management', icon: SlidersHorizontal, roles: ['SUPER_ADMIN'] },
    { href: `${base}/audit`, label: 'Audit Logs', icon: History, roles: ['SUPER_ADMIN'] },
  ] },
];
