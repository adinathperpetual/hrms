import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { UserRound, ShieldCheck, MailCheck, ArrowRight } from 'lucide-react';
import Logo from '../components/Logo.jsx';
import { useBrand } from '../components/Brand.jsx';
import { Segmented, TextInput } from '../components/ui.jsx';
import { api, IS_DEMO, friendlyError, rememberCompany, companyCode } from '../data/api.js';
import { useToast } from '../components/Toast.jsx';
import { isEmail } from '../lib/validate.js';

function Rings() {
  // Quiet echo of the punch dial for the brand panel.
  return (
    <svg viewBox="0 0 400 400" className="absolute -right-24 -bottom-24 w-[460px] opacity-[0.5]" aria-hidden="true">
      {Array.from({ length: 60 }, (_, i) => {
        const a = (i / 60) * Math.PI * 2, r1 = 170, r2 = i % 5 ? 178 : 186;
        return <line key={i} x1={200 + r1 * Math.cos(a)} y1={200 + r1 * Math.sin(a)} x2={200 + r2 * Math.cos(a)} y2={200 + r2 * Math.sin(a)} stroke="rgba(255,255,255,0.18)" strokeWidth={i % 5 ? 1.2 : 2.2} strokeLinecap="round" />;
      })}
      <circle cx="200" cy="200" r="150" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="12" />
      <path d="M200 50 A150 150 0 0 1 336 263" fill="none" stroke="#5B86F0" strokeWidth="12" strokeLinecap="round" />
    </svg>
  );
}

export default function Login({ onStartReset }) {
  const toast = useToast();
  const brand = useBrand(); // this company's name, or the product name on a plain link
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState({});
  const [sent, setSent] = useState(null);

  // Each time the sign-in page opens (also after signing out), ask again which name and
  // logo to show: the company's own only if its package includes the own sign-in page,
  // otherwise the HRMS product's.
  useEffect(() => { brand.reload(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once per visit
  const switchMode = (m) => { setMode(m); setErr({}); setSent(null); };
  // Find the company from the work email, so its name and logo show before signing in.
  // A ?c=company link still works when the email belongs to no single company.
  const findCompany = async () => {
    if (!isEmail(email)) return;
    try {
      const b = await api.brandingForEmail(email);
      if (b?.code && b.code !== companyCode()) { rememberCompany(b.code); brand.setBrand(b); }
    } catch { /* the sign-in itself still works */ }
  };

  const submit = async (e) => {
    e.preventDefault();
    const er = {};
    if (!isEmail(email)) er.email = 'Enter your work email, e.g. name@yourcompany.com';
    if (mode !== 'forgot' && !pw) er.pw = 'Enter your password.';
    if (mode === 'first' && pw.length < 8) er.pw = 'Use at least 8 characters.';
    if (mode === 'first' && pw !== pw2) er.pw2 = 'The two passwords don’t match.';
    setErr(er);
    if (Object.keys(er).length) return;
    setBusy(true);
    try {
      await findCompany();
      if (mode === 'signin') await api.signIn(email, pw);
      if (mode === 'first') {
        const r = await api.signUp(email, pw);
        if (r.needsConfirmation) setSent({ title: 'Check your inbox', body: `We sent a confirmation link to ${email}. Open it on this device to finish setting up your login.` });
        else toast.success('Your login is ready');
      }
      if (mode === 'forgot') { await api.sendReset(email); onStartReset?.({ step: 'sent', email: email.trim() }); }
    } catch (x) { setErr({ form: friendlyError(x) }); } finally { setBusy(false); }
  };

  const quick = async (role) => { setBusy(true); try { await api.quickLogin(role); } finally { setBusy(false); } };

  return (
    <div className="min-h-[100dvh] lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(480px,560px)] bg-bg">
      <section className="relative overflow-hidden bg-navy text-white safe-top">
        <Rings />
        <div className="relative px-6 sm:px-10 pt-8 pb-20 lg:p-14 lg:h-full lg:flex lg:flex-col">
          <Logo light size={40} />
          <div className="mt-10 lg:mt-auto lg:mb-16 max-w-md">
            <h1 className="font-display font-extrabold text-[30px] sm:text-[40px] leading-[1.08] tracking-tight">Your workday, in one place.</h1>
            <p className="text-white/65 mt-3 text-[16px] leading-relaxed hidden sm:block">Punch in from the office, apply for leave and download your payslips{brand.company ? ` — for everyone at ${brand.company}` : ''}.</p>
          </div>
          <p className="hidden lg:block text-white/35 text-sm">© {new Date().getFullYear()} {brand.company || brand.name}</p>
        </div>
      </section>

      <section className="flex items-start lg:items-center justify-center px-4 sm:px-6 py-8 lg:py-12 safe-bottom">
        <div className="w-full max-w-[420px] -mt-14 lg:mt-0 card shadow-lift p-6 sm:p-8 relative">
          <h2 className="font-display font-bold text-[22px]">{mode === 'signin' ? 'Sign in' : mode === 'first' ? 'Create your password' : 'Reset your password'}</h2>
          <p className="text-muted text-[15px] mt-1 mb-5">
            {mode === 'signin' && 'Use your work email and password.'}
            {mode === 'first' && 'First time here? Use the work email HR registered for you.'}
            {mode === 'forgot' && 'We’ll email you a link to set a new password.'}
          </p>
          <Segmented id="login" className="w-full mb-6" size="sm" value={mode} onChange={switchMode}
            options={[{ value: 'signin', label: 'Sign in' }, { value: 'first', label: 'First time' }, { value: 'forgot', label: 'Forgot password' }]} />

          <AnimatePresence mode="wait">
            {sent ? (
              <motion.div key="sent" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="text-center py-4">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-present/10 text-present flex items-center justify-center"><MailCheck className="w-6 h-6" /></div>
                <p className="font-display font-bold text-lg mt-3">{sent.title}</p>
                <p className="text-muted mt-1 text-[15px]">{sent.body}</p>
                <button className="btn-outline mt-5 w-full" onClick={() => switchMode('signin')}>Back to sign in</button>
              </motion.div>
            ) : (
              <motion.form key={mode} onSubmit={submit} noValidate initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} className="space-y-4">
                <TextInput label="Work email or Gmail" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={findCompany} error={err.email} placeholder="name@yourcompany.com" />
                {mode !== 'forgot' && (
                  <TextInput label={mode === 'first' ? 'Choose a password' : 'Password'} name="password" type="password" autoComplete={mode === 'first' ? 'new-password' : 'current-password'} value={pw} onChange={(e) => setPw(e.target.value)} error={err.pw} hint={mode === 'first' ? 'At least 8 characters.' : undefined} />
                )}
                {mode === 'first' && <TextInput label="Type it again" name="password2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} error={err.pw2} />}
                {err.form && <p className="rounded-xl bg-absent/[0.07] border border-absent/20 text-[14px] px-3.5 py-2.5" role="alert">{err.form}</p>}
                <button className="btn-primary w-full !min-h-[48px]" disabled={busy}>
                  {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'first' ? 'Create password' : 'Send reset link'}
                  {!busy && <ArrowRight className="w-4 h-4" />}
                </button>
              </motion.form>
            )}
          </AnimatePresence>

          {/* Google blocks its sign-in inside app web views, so the Android app uses Gmail + password. */}
          {!sent && mode !== 'forgot' && !/PerpetualHRMSApp/.test(navigator.userAgent) && (
            <>
              <div className="flex items-center gap-3 my-4 text-[13px] text-muted"><span className="flex-1 h-px bg-line" />or<span className="flex-1 h-px bg-line" /></div>
              <button type="button" className="btn-outline w-full !min-h-[48px]" disabled={busy}
                onClick={async () => { setErr({}); try { await api.signInWithGoogle(); } catch (x) { setErr({ form: friendlyError(x) }); } }}>
                <svg viewBox="0 0 48 48" className="w-5 h-5" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.2-.1-2.3-.4-3.5z"/></svg>
                Continue with Google
              </button>
            </>
          )}

          {IS_DEMO && (
            <div className="mt-6 pt-5 border-t border-line/70">
              <p className="text-[13px] text-muted mb-3">Demo mode — no database is connected. Explore with sample data:</p>
              <div className="grid grid-cols-2 gap-2">
                <button className="btn-outline" onClick={() => quick('employee')} disabled={busy}><UserRound className="w-4 h-4 text-cobalt" />Employee</button>
                <button className="btn-outline" onClick={() => quick('hr')} disabled={busy}><ShieldCheck className="w-4 h-4 text-cobalt" />HR</button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
