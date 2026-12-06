'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth, type SessionUser } from '@/lib/auth';
import { portalOf, portalHref, roleSites, safeNext, type Portal } from '@/lib/nav';
import { currentOrigin, go, homeOfHere } from '@/lib/go';
import { GoogleSignIn } from './GoogleSignIn';
import { BrandLogo } from './BrandMark';
import { ThemePicker } from './ThemePicker';
import { Button, Checkbox, Combobox, Input, Notice, Spinner, Textarea, usePageTitle } from './ui';
import { loadPublicColleges } from '@/lib/options';

type Step =
  | { kind: 'signin' }
  | { kind: 'register'; idToken: string; email: string; name: string }
  | { kind: 'pending' }
  | { kind: 'rejected'; reason?: string; idToken: string; email: string; name: string };

interface AuthResponse { status: string; user?: SessionUser; csrfToken?: string; profile?: { email: string; name: string }; reason?: string; enrolledBatches?: number }

const COPY: Record<Portal, { title: string; subtitle: string }> = {
  student: { title: 'Student sign in', subtitle: 'Use the Google account you want to learn with.' },
  trainer: { title: 'Trainer sign in', subtitle: 'Trainer access requires approval by the Super Admin.' },
  admin: { title: 'Admin sign in', subtitle: 'For the Super Admin account only.' },
};
const OTHER_LOGINS: Record<Portal, { portal: Portal; label: string }[]> = {
  student: [{ portal: 'trainer', label: 'Trainer sign in' }, { portal: 'admin', label: 'Admin sign in' }],
  trainer: [{ portal: 'student', label: 'Student sign in' }, { portal: 'admin', label: 'Admin sign in' }],
  admin: [{ portal: 'student', label: 'Student sign in' }, { portal: 'trainer', label: 'Trainer sign in' }],
};
export function LoginFlow({ mode, expired, replaced, next }: { mode: Portal; expired?: boolean; replaced?: boolean; next?: string | null }) {
  const router = useRouter();
  usePageTitle(COPY[mode].title);
  const { user, loading, setSession } = useAuth();
  const [step, setStep] = useState<Step>({ kind: 'signin' });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [hasClaim, setHasClaim] = useState(false);
  const [collegeId, setCollegeId] = useState('');
  const [collegeName, setCollegeName] = useState('');
  // Return to the page the user was heading to when their role may open it, otherwise to their own home.
  // A role signing in on another role's site (for example a trainer on the student site) is sent to their own site.
  useEffect(() => {
    if (!user) return;
    const back = safeNext(next, user.role);
    go(router, back ? portalHref(portalOf(user.role), back, currentOrigin()) : homeOfHere(user.role));
  }, [user, next, router]);
  const keepNext = safeNext(next) ? `?next=${encodeURIComponent(safeNext(next)!)}` : '';
  const MESSAGES: Record<string, string> = {
    rollNumber: 'Enter exactly 10 letters or digits.',
    mobile: 'Enter 10 to 15 digits, with an optional + at the start.',
    leetcodeUsername: 'Use letters, digits, underscores or hyphens (up to 40 characters).',
    phone: 'Enter 10 to 15 digits, with an optional + at the start.',
  };
  // Show native constraint failures inline, next to the field, instead of in browser bubbles.
  function onInvalid(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const el = e.target as HTMLInputElement;
    if (!el.name) return;
    const v = el.validity;
    const msg = v.valueMissing ? (el.type === 'checkbox' ? 'Please confirm to continue.' : 'This field is required.')
      : v.patternMismatch || v.typeMismatch ? MESSAGES[el.name] ?? 'Check this value.'
      : v.tooShort ? `Enter at least ${el.minLength} characters.` : el.validationMessage;
    setFieldErrors((prev) => {
      if (!Object.keys(prev).length) queueMicrotask(() => el.focus());
      return { ...prev, [el.name]: msg };
    });
  }
  const clearError = (e: React.FormEvent<HTMLFormElement>) => {
    const n = (e.target as HTMLInputElement).name;
    if (n) setFieldErrors((p) => { if (!(n in p)) return p; const rest = { ...p }; delete rest[n]; return rest; });
  };
  const fe = (n: string) => fieldErrors[n];
  const finish = (r: AuthResponse) => { if (r.user && r.csrfToken) setSession(r.user, r.csrfToken); };

  async function onCredential(idToken: string) {
    setError(undefined);
    try {
      const r = await api<AuthResponse>('/auth/google', { method: 'POST', body: { idToken } });
      if (r.status === 'AUTHENTICATED') {
        // A student on the management login (or the reverse) is still signed in, then routed to their own portal.
        return finish(r);
      }
      if (r.status === 'PENDING_APPROVAL') return setStep({ kind: 'pending' });
      if (r.status === 'REJECTED') return setStep({ kind: 'rejected', reason: r.reason, idToken, email: '', name: '' });
      if (r.status === 'REGISTRATION_REQUIRED') return setStep({ kind: 'register', idToken, email: r.profile!.email, name: r.profile!.name });
    } catch (e) { setError(errorMessage(e)); }
  }

  async function submit(e: React.FormEvent<HTMLFormElement>, idToken: string) {
    e.preventDefault();
    setBusy(true); setError(undefined); setFieldErrors({});
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    if (mode === 'student' && !collegeId) {
      setBusy(false);
      setFieldErrors({ college: 'Select your college from the list.' });
      return;
    }
    try {
      if (mode === 'student') finish(await api<AuthResponse>('/auth/register/student', { method: 'POST', body: { idToken, ...f, collegeId, claimCode: f.claimCode || undefined, leetcodeConsent: f.leetcodeConsent === 'on' } }));
      else {
        await api('/trainer-requests', { method: 'POST', body: { idToken, fullName: f.fullName, phone: f.phone || undefined, collegeId: collegeId || undefined, note: f.note || undefined } });
        setStep({ kind: 'pending' });
      }
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  const waiting = loading || !!user;
  const { title, subtitle } = COPY[mode];
  return (
    <main className="relative grid min-h-screen place-items-center bg-canvas px-4 pb-10 pt-16">
      <div className="absolute right-4 top-4"><ThemePicker /></div>
      <div className="w-full max-w-md">
        <Link href="/" aria-label="CodeEdge home" className="mb-5 flex items-center justify-center"><BrandLogo height={56} priority /></Link>
        <div className="space-y-5 rounded-xl border border-line bg-surface p-6 shadow-panel sm:p-8">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-fg">{step.kind === 'register' ? (mode === 'student' ? 'Create your account' : mode === 'trainer' ? 'Request trainer access' : title) : title}</h1>
            <p className="mt-1 text-sm text-fg-muted">{step.kind === 'register' ? (mode === 'student' ? 'A few details so your trainer can find you.' : mode === 'trainer' ? 'The Super Admin reviews every request.' : subtitle) : subtitle}</p>
          </div>
          {waiting && <p role="status" className="flex items-center justify-center gap-2 py-4 text-sm text-fg-muted"><Spinner />{user ? 'Signing you in…' : 'Checking your session…'}</p>}
          {!waiting && replaced && step.kind === 'signin' && <Notice tone="warn">You were signed out because your account was signed in on another browser or device.</Notice>}
          {!waiting && expired && !replaced && step.kind === 'signin' && <Notice tone="warn">Your session ended. Please sign in again.</Notice>}
          {error && <Notice tone="error">{error}</Notice>}
          {!waiting && step.kind === 'signin' && <GoogleSignIn onCredential={onCredential} />}
          {!waiting && step.kind === 'pending' && <Notice tone="info" title="Access request pending">The Super Admin will review your request. Sign in again once it is approved.</Notice>}
          {!waiting && step.kind === 'rejected' && <Notice tone="error" title="Access request rejected">{step.reason ? `Reason: ${step.reason}. ` : ''}You can submit a new request.</Notice>}
          {!waiting && step.kind === 'rejected' && mode === 'trainer' && <Button variant="secondary" onClick={() => setStep({ kind: 'signin' })}>Sign in again to resubmit</Button>}
          {!waiting && step.kind === 'register' && mode === 'admin' && (
            <Notice tone="error" title="Not an admin account">{step.email} is not the Super Admin account. Students and trainers sign in from their own pages, linked below.</Notice>
          )}
          {!waiting && step.kind === 'register' && mode === 'student' && (
            <form className="space-y-5" onSubmit={(e) => submit(e, step.idToken)} onInvalidCapture={onInvalid} onInput={clearError}>
              <p className="text-sm text-fg-muted">Signed in as <strong className="text-fg">{step.email}</strong>.</p>
              <fieldset className="space-y-3">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">About you</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input label="First name" name="firstName" required maxLength={60} autoComplete="given-name" error={fe('firstName')} />
                  <Input label="Last name" name="lastName" required maxLength={60} autoComplete="family-name" error={fe('lastName')} />
                </div>
                <Input label="Mobile number" name="mobile" required pattern="\+?[0-9]{10,15}" type="tel" autoComplete="tel" error={fe('mobile')} />
              </fieldset>
              <fieldset className="space-y-3">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">College</legend>
                <Input label="Roll number" name="rollNumber" required pattern="[A-Za-z0-9]{10}" maxLength={10} error={fe('rollNumber')} hint="Exactly 10 letters or digits. Contact your trainer if it needs to change later." />
                <Combobox label="College" value={collegeId} selectedLabel={collegeName} load={loadPublicColleges} labelHidden={false}
                  onChange={(value, option) => { setCollegeId(value); setCollegeName(option?.label ?? ''); setFieldErrors((prev) => { const rest = { ...prev }; delete rest.college; return rest; }); }}
                  placeholder="Search and select your college" hint="Can’t find your college? Ask your trainer or administrator to add it." className="[&_input]:h-9" />
                {fe('college') && <p role="alert" className="text-xs text-danger-fg">{fe('college')}</p>}
              </fieldset>
              <fieldset className="space-y-3">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">LeetCode</legend>
                <Input label="LeetCode username" name="leetcodeUsername" required pattern="[A-Za-z0-9_\-]{1,40}" error={fe('leetcodeUsername')} hint="The public account whose accepted submissions CodeEdge should read. You can request a change from your profile." />
                <div>
                  <Checkbox name="leetcodeConsent" required
                    label={<>I agree that CodeEdge may read the <strong>public accepted submissions</strong> of this LeetCode account to verify my progress. CodeEdge never asks for my LeetCode password. I can withdraw and delete this data from my profile at any time.</>} />
                  {fe('leetcodeConsent') && <p role="alert" className="mt-1 text-xs text-danger-fg">{fe('leetcodeConsent')}</p>}
                </div>
              </fieldset>
              {hasClaim
                ? <Input label="Claim code" name="claimCode" autoComplete="off" hint="The code your trainer gave you for a reserved roll number." />
                : <button type="button" onClick={() => setHasClaim(true)} className="text-[13px] font-medium text-accent-fg hover:underline">I have a claim code</button>}
              <Button loading={busy} type="submit" className="w-full">Create account</Button>
            </form>
          )}
          {!waiting && step.kind === 'register' && mode === 'trainer' && (
            <form className="space-y-3" onSubmit={(e) => submit(e, step.idToken)} onInvalidCapture={onInvalid} onInput={clearError}>
              <p className="text-sm text-fg-muted"><strong className="text-fg">{step.email}</strong> is not an approved trainer yet. Request access:</p>
              <Input label="Full name" name="fullName" defaultValue={step.name} required minLength={2} error={fe('fullName')} />
              <Input label="Phone (optional)" name="phone" pattern="\+?[0-9]{10,15}" type="tel" error={fe('phone')} />
              <Combobox label="College or organisation (optional)" value={collegeId} selectedLabel={collegeName} load={loadPublicColleges} labelHidden={false}
                onChange={(value, option) => { setCollegeId(value); setCollegeName(option?.label ?? ''); }} emptyLabel="No college" placeholder="Search colleges" className="[&_input]:h-9" />
              <Textarea label="Note for the Super Admin (optional)" name="note" maxLength={1000} />
              <Button loading={busy} type="submit" className="w-full">Request access</Button>
            </form>
          )}
        </div>
        {/* With a site per role, each site shows only its own sign-in: students never see trainer or admin links. */}
        {!roleSites() && <p className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-center text-sm text-fg-muted">
          {OTHER_LOGINS[mode].map((o) => <Link key={o.portal} className="font-medium text-accent-fg hover:underline" href={`/${o.portal}/login${keepNext}`}>{o.label}</Link>)}
        </p>}
      </div>
    </main>
  );
}
