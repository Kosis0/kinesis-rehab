import { useEffect, useState, type FormEvent } from 'react';
import { useAccessibility } from '../accessibility/AccessibilityContext';
import { ExerciseAnimator } from '../camera/ExerciseAnimator';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { useAuth } from './AuthContext';

type AuthView = 'intro' | 'signup' | 'signin' | 'verify' | 'forgot' | 'recovery';

const INTRO_SLIDES = [
  {
    id: 'guided',
    eyebrow: 'Guided Movement',
    title: 'Move with ease, at your own pace',
    body: 'Follow clear animated exercise guides designed for calm, confident movement at home — whether recovering or staying mobile.',
    motionKind: 'shoulder_abduction' as const,
  },
  {
    id: 'coaching',
    eyebrow: 'Real-Time Coaching',
    title: 'Gentle feedback, never overwhelming',
    body: 'Use your camera for live on-body form guidance and calm voice cues, or switch to the No-Camera Paced Timer anytime.',
    motionKind: 'sit_to_stand' as const,
  },
  {
    id: 'privacy',
    eyebrow: 'Private & Synced',
    title: 'Your camera stays on your device',
    body: 'Video and body tracking never leave your phone or PC. Your account only syncs your plan, sessions, and comfort check-ins.',
    motionKind: 'thumb_opposition' as const,
  },
] as const;

function IntroBrandMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const box = size === 'lg' ? 'h-12 w-12 rounded-[16px]' : 'h-9 w-9 rounded-[12px]';
  const icon = size === 'lg' ? 'h-6 w-6' : 'h-[18px] w-[18px]';
  return (
    <div className={`flex ${box} shrink-0 items-center justify-center bg-[var(--accent)] text-white shadow-sm`}>
      <svg viewBox="0 0 24 24" className={icon} fill="none" aria-hidden="true">
        <path d="M6.5 18.5V5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M6.5 12.2L16.2 6.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M6.5 12.2L17.4 17.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <circle cx="6.5" cy="12.2" r="2.3" fill="#ffffff" />
      </svg>
    </div>
  );
}

/**
 * Full-page introduction walkthrough paired with accessible Email + Password
 * Sign Up, Sign In, Email Verification, and Password Reset flows.
 */
export function AuthIntroFlow() {
  const auth = useAuth();
  const { settings } = useAccessibility();
  const [view, setView] = useState<AuthView>(() => (auth.passwordRecoveryPending ? 'recovery' : 'intro'));
  const [slideIndex, setSlideIndex] = useState(0);

  // Form states (stable names/ids for browser password managers & autofill)
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    if (auth.passwordRecoveryPending) {
      setView('recovery');
    }
  }, [auth.passwordRecoveryPending]);

  const activeSlide = INTRO_SLIDES[slideIndex] ?? INTRO_SLIDES[0];

  const switchView = (next: AuthView) => {
    setErrorMsg(null);
    setInfoMsg(null);
    setShowPassword(false);
    setView(next);
  };

  const handleSignUpSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!consentAccepted) {
      setErrorMsg('Please confirm cloud progress sync consent to create an account.');
      return;
    }
    setBusy(true);
    try {
      const res = await auth.signUp({
        displayName: fullName,
        email,
        password,
      });
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Could not create your account.');
        return;
      }
      if (res.needsEmailConfirmation) {
        setOtpCode('');
        setInfoMsg(`We sent a confirmation link and code to ${email.trim()}.`);
        setView('verify');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignInSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const res = await auth.signIn({ email, password });
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Could not sign you in.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleVerifySubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await auth.verifyEmailCode({
        email,
        token: otpCode,
        type: 'signup',
      });
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Invalid verification code.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await auth.resendConfirmation(email);
      if (!res.ok) setErrorMsg(res.error ?? 'Could not resend email.');
      else setInfoMsg(`Sent a fresh confirmation email to ${email.trim()}.`);
    } finally {
      setBusy(false);
    }
  };

  const handleForgotSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const res = await auth.sendPasswordReset(email);
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Could not send reset email.');
        return;
      }
      setInfoMsg(`If an account exists for ${email.trim()}, a password reset link is on its way.`);
    } finally {
      setBusy(false);
    }
  };

  const handleRecoverySubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const res = await auth.updatePassword(newPassword);
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Could not update your password.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Clean top bar (brand + instant jump to Sign In) */}
      <header className="mx-auto flex w-full max-w-[960px] items-center justify-between gap-3 px-5 pb-2 pt-[max(env(safe-area-inset-top,0px),18px)]">
        <div className="flex items-center gap-2.5">
          <IntroBrandMark />
          <div>
            <div className="text-[16px] leading-none font-extrabold tracking-[-0.03em]">
              KINESIS
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
              Movement Studio
            </div>
          </div>
        </div>

        {view === 'intro' ? (
          <button
            type="button"
            onClick={() => switchView('signin')}
            className="btn-tactile min-h-11 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
          >
            Sign In
          </button>
        ) : (
          <button
            type="button"
            onClick={() => switchView('intro')}
            className="btn-tactile min-h-11 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-bold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
          >
            ← Back
          </button>
        )}
      </header>

      <main className="mx-auto flex w-full max-w-[960px] flex-1 flex-col justify-center px-5 pb-[max(env(safe-area-inset-bottom,0px),28px)] pt-3">
        {!auth.cloudConfigured && (
          <div
            role="alert"
            className="mb-4 rounded-2xl border border-[var(--amber-border)] bg-[var(--amber-soft)] px-4 py-3 text-xs font-semibold text-[var(--amber-ink)]"
          >
            Backend not configured yet — add <code>VITE_SUPABASE_URL</code> and{' '}
            <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to <code>.env.local</code> to enable sign-up and sign-in.
          </div>
        )}

        {/* VIEW 1: 3-SLIDE INTERACTIVE INTRODUCTION */}
        {view === 'intro' && (
          <div className="view-enter grid grid-cols-1 items-center gap-6 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-10">
            {/* Animated studio preview card (Swiss Precision framed) */}
            <div className="studio-card overflow-hidden rounded-[22px] p-3 sm:p-4 lg:order-last">
              <div className="relative h-56 w-full overflow-hidden rounded-[16px] border border-[var(--border-hairline)] sm:h-72">
                <ExerciseAnimator
                  motionKind={activeSlide.motionKind}
                  title={activeSlide.title}
                  concentricS={2.4}
                  holdMs={1200}
                  eccentricS={2.6}
                  calmMotion={settings.calmMotion}
                />
                <span className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2.5 py-1 font-mono text-[10.5px] font-bold text-[var(--ink-primary)] shadow-xs">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--accent-bright)]" />
                  {activeSlide.eyebrow}
                </span>
              </div>

              {/* Slide indicator + Prev/Next */}
              <div className="mt-3.5 flex items-center justify-between gap-3 px-1">
                <button
                  type="button"
                  aria-label="Previous slide"
                  onClick={() =>
                    setSlideIndex((i) => (i - 1 + INTRO_SLIDES.length) % INTRO_SLIDES.length)
                  }
                  className="btn-tactile flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] text-sm font-bold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                >
                  ‹
                </button>

                <div className="flex items-center gap-0.5" role="tablist" aria-label="Introduction slides">
                  {INTRO_SLIDES.map((s, idx) => {
                    const active = idx === slideIndex;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-label={`Slide ${idx + 1}: ${s.eyebrow}`}
                        onClick={() => setSlideIndex(idx)}
                        className="btn-tactile flex min-h-11 min-w-11 items-center justify-center rounded-full"
                      >
                        <span
                          aria-hidden="true"
                          className={`block h-2.5 rounded-full transition-all ${
                            active
                              ? 'w-7 bg-[var(--accent)]'
                              : 'w-2.5 bg-[var(--border-strong)]'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  aria-label="Next slide"
                  onClick={() => setSlideIndex((i) => (i + 1) % INTRO_SLIDES.length)}
                  className="btn-tactile flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] text-sm font-bold text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                >
                  ›
                </button>
              </div>
            </div>

            {/* Value proposition & primary CTAs */}
            <div className="space-y-5 text-center lg:text-left">
              <div>
                <p className="text-xs font-extrabold tracking-[0.14em] text-[var(--accent-ink)] uppercase">
                  {slideIndex + 1} of {INTRO_SLIDES.length} · {activeSlide.eyebrow}
                </p>
                <h1 className="mt-2.5 text-[2rem] leading-[1.08] font-extrabold tracking-[-0.03em] sm:text-[2.65rem]">
                  {activeSlide.title}
                </h1>
                <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-[var(--ink-secondary)] lg:mx-0">
                  {activeSlide.body}
                </p>
              </div>

              {/* Quick privacy highlights */}
              <ul className="mx-auto flex max-w-md flex-wrap justify-center gap-2 text-xs font-semibold text-[var(--ink-secondary)] lg:mx-0 lg:justify-start">
                <li className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3.5 py-1.5">
                  On-device camera AI
                </li>
                <li className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3.5 py-1.5">
                  Phone &amp; PC sync
                </li>
                <li className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3.5 py-1.5">
                  Voice-guided sessions
                </li>
              </ul>

              <div className="mx-auto flex max-w-sm flex-col gap-2.5 pt-1 lg:mx-0">
                <button
                  type="button"
                  onClick={() => switchView('signup')}
                  className="btn-tactile btn-primary-swiss min-h-14 w-full rounded-[14px] px-8 text-base font-extrabold"
                >
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => switchView('signin')}
                  className="btn-tactile min-h-12 w-full rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-6 text-sm font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)]"
                >
                  I Already Have an Account
                </button>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 2: CREATE ACCOUNT / SIGN IN */}
        {(view === 'signup' || view === 'signin') && (
          <div className="view-enter mx-auto w-full max-w-[440px]">
            <div className="studio-card rounded-[22px] p-5 sm:p-7">
              <SegmentedControl<'signup' | 'signin'>
                mode="tablist"
                ariaLabel="Account access"
                value={view}
                onChange={(next) => switchView(next)}
                fullWidth
                className="mb-5"
                options={[
                  { value: 'signup', label: 'Create Account' },
                  { value: 'signin', label: 'Sign In' },
                ]}
              />

              <h1 className="text-2xl font-extrabold tracking-[-0.03em]">
                {view === 'signup' ? 'Create your account' : 'Welcome back'}
              </h1>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                {view === 'signup'
                  ? 'Save your plan and sync progress across phone and PC.'
                  : 'Sign in to pick up right where you left off.'}
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 py-3 text-xs font-semibold text-[var(--rose-ink)]"
                >
                  {errorMsg}
                </div>
              )}

              {infoMsg && (
                <div
                  role="status"
                  className="mt-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-xs font-semibold text-[var(--accent-ink)]"
                >
                  {infoMsg}
                </div>
              )}

              {view === 'signup' ? (
                <form onSubmit={(e) => void handleSignUpSubmit(e)} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="signup-name" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                      Full name or nickname
                    </label>
                    <input
                      id="signup-name"
                      name="full-name"
                      type="text"
                      autoComplete="name"
                      enterKeyHint="next"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g., Alex Morgan"
                      className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />
                  </div>

                  <div>
                    <label htmlFor="signup-email" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                      Email address
                    </label>
                    <span id="signup-email-hint" className="mb-1.5 block text-[11px] text-[var(--ink-muted)]">
                      Format: you@example.com
                    </span>
                    <input
                      id="signup-email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      spellCheck={false}
                      enterKeyHint="next"
                      required
                      aria-describedby="signup-email-hint"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />
                  </div>

                  <div>
                    <label htmlFor="signup-password" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                      Password
                    </label>
                    <span id="signup-password-hint" className="mb-1.5 block text-[11px] text-[var(--ink-muted)]">
                      At least 8 characters
                    </span>
                    <div className="relative">
                      <input
                        id="signup-password"
                        name="new-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        enterKeyHint="done"
                        minLength={8}
                        required
                        aria-describedby="signup-password-hint"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] py-2 pl-3.5 pr-16 text-sm text-[var(--ink-primary)]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((s) => !s)}
                        aria-pressed={showPassword}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 flex min-h-9 -translate-y-1/2 items-center rounded-lg px-2.5 text-xs font-bold text-[var(--accent-ink)] hover:bg-[var(--surface-card)]"
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>

                  <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={consentAccepted}
                      onChange={(e) => setConsentAccepted(e.target.checked)}
                      required
                      className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]"
                    />
                    <span>
                      I consent to KINESIS securely syncing my exercise progress, check-ins, and symptom notes to my cloud account. Camera video and pose tracking stay on-device.
                    </span>
                  </label>

                  <button
                    type="submit"
                    disabled={busy || !auth.cloudConfigured || !consentAccepted}
                    className="btn-tactile min-h-14 w-full rounded-full bg-[var(--accent)] px-6 text-base font-bold text-white shadow-sm hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    {busy ? 'Creating account…' : 'Create Account'}
                  </button>
                </form>
              ) : (
                <form onSubmit={(e) => void handleSignInSubmit(e)} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="signin-email" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                      Email address
                    </label>
                    <input
                      id="signin-email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      spellCheck={false}
                      enterKeyHint="next"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label htmlFor="signin-password" className="text-xs font-bold text-[var(--ink-primary)]">
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => switchView('forgot')}
                        className="text-xs font-bold text-[var(--accent-ink)] hover:underline"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        id="signin-password"
                        name="current-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        enterKeyHint="done"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] py-2 pl-3.5 pr-16 text-sm text-[var(--ink-primary)]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((s) => !s)}
                        aria-pressed={showPassword}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 flex min-h-9 -translate-y-1/2 items-center rounded-lg px-2.5 text-xs font-bold text-[var(--accent-ink)] hover:bg-[var(--surface-card)]"
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busy || !auth.cloudConfigured}
                    className="btn-tactile min-h-14 w-full rounded-full bg-[var(--accent)] px-6 text-base font-bold text-white shadow-sm hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    {busy ? 'Signing in…' : 'Sign In'}
                  </button>
                </form>
              )}

              <p className="mt-5 text-center text-[11px] leading-relaxed text-[var(--ink-muted)]">
                Camera video and body tracking stay 100% on your device. Only structured progress syncs to your account.
              </p>
            </div>
          </div>
        )}

        {/* VIEW 3: EMAIL CONFIRMATION CODE */}
        {view === 'verify' && (
          <div className="view-enter mx-auto w-full max-w-[440px]">
            <div className="studio-card rounded-[28px] p-6 sm:p-7">
              <h1 className="text-2xl font-extrabold tracking-[-0.03em]">Check your email</h1>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
                Open the confirmation link we sent to <strong>{email}</strong>, or enter your 6-digit code below.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 py-3 text-xs font-semibold text-[var(--rose-ink)]"
                >
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div
                  role="status"
                  className="mt-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-xs font-semibold text-[var(--accent-ink)]"
                >
                  {infoMsg}
                </div>
              )}

              <form onSubmit={(e) => void handleVerifySubmit(e)} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="verify-code" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                    Verification code
                  </label>
                  <input
                    id="verify-code"
                    name="one-time-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    enterKeyHint="done"
                    required
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    placeholder="123456"
                    className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-center font-mono text-lg font-bold tracking-[0.25em] text-[var(--ink-primary)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-tactile min-h-13 w-full rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {busy ? 'Verifying…' : 'Verify & Continue'}
                </button>
              </form>

              <div className="mt-4 flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleResend()}
                  className="font-bold text-[var(--accent-ink)] hover:underline disabled:opacity-50"
                >
                  Resend email
                </button>
                <button
                  type="button"
                  onClick={() => switchView('signin')}
                  className="font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  Back to Sign In
                </button>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 4: FORGOT PASSWORD */}
        {view === 'forgot' && (
          <div className="view-enter mx-auto w-full max-w-[440px]">
            <div className="studio-card rounded-[28px] p-6 sm:p-7">
              <h1 className="text-2xl font-extrabold tracking-[-0.03em]">Reset your password</h1>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
                Enter your email address and we&apos;ll send you a secure reset link.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 py-3 text-xs font-semibold text-[var(--rose-ink)]"
                >
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div
                  role="status"
                  className="mt-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-xs font-semibold text-[var(--accent-ink)]"
                >
                  {infoMsg}
                </div>
              )}

              <form onSubmit={(e) => void handleForgotSubmit(e)} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="reset-email" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                    Email address
                  </label>
                  <input
                    id="reset-email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    spellCheck={false}
                    enterKeyHint="done"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !auth.cloudConfigured}
                  className="btn-tactile min-h-13 w-full rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {busy ? 'Sending…' : 'Send Reset Email'}
                </button>
              </form>

              <button
                type="button"
                onClick={() => switchView('signin')}
                className="btn-tactile mt-4 min-h-11 w-full rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] text-xs font-bold text-[var(--ink-primary)]"
              >
                Back to Sign In
              </button>
            </div>
          </div>
        )}

        {/* VIEW 5: PASSWORD RECOVERY */}
        {view === 'recovery' && (
          <div className="view-enter mx-auto w-full max-w-[440px]">
            <div className="studio-card rounded-[28px] p-6 sm:p-7">
              <h1 className="text-2xl font-extrabold tracking-[-0.03em]">Set a new password</h1>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
                Choose a new password with at least 8 characters to regain access to your account.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 py-3 text-xs font-semibold text-[var(--rose-ink)]"
                >
                  {errorMsg}
                </div>
              )}

              <form onSubmit={(e) => void handleRecoverySubmit(e)} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="recovery-password" className="mb-1 block text-xs font-bold text-[var(--ink-primary)]">
                    New password
                  </label>
                  <input
                    id="recovery-password"
                    name="new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    enterKeyHint="done"
                    minLength={8}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="auth-input min-h-12 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3.5 text-sm text-[var(--ink-primary)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !auth.cloudConfigured}
                  className="btn-tactile min-h-14 w-full rounded-full bg-[var(--accent)] px-6 text-base font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {busy ? 'Updating…' : 'Update Password'}
                </button>
              </form>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
