import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { api, friendlyError, rememberCompany } from './data/api.js';
import { AppProvider } from './components/AppContext.jsx';
import { ToastProvider, useToast } from './components/Toast.jsx';
import Layout from './components/Layout.jsx';
import { Skeleton } from './components/ui.jsx';
import Logo from './components/Logo.jsx';
import Login from './pages/Login.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import Home from './pages/Home.jsx';
import MyAttendance from './pages/MyAttendance.jsx';
import Leave from './pages/Leave.jsx';
import Payslips from './pages/Payslips.jsx';
import Profile from './pages/Profile.jsx';
import Policies from './pages/Policies.jsx';
import { DEFAULT_SETTINGS } from './lib/attendance.js';
import { useTheme } from './components/hooks.js';
import { BrandProvider, useBrand, setInstallCompany } from './components/Brand.jsx';
import { refreshPush, forgetPushOnSignOut } from './lib/push.js';
import { isHrRole, isSettingsAdminRole, SETTINGS_ADMIN_PAGES } from './lib/roles.js';
import { ALL_ON, pageAllowed } from './lib/features.js';

const Today = lazy(() => import('./pages/admin/Today.jsx'));
const Employees = lazy(() => import('./pages/admin/Employees.jsx'));
const TeamAttendance = lazy(() => import('./pages/admin/TeamAttendance.jsx'));
const LeaveApprovals = lazy(() => import('./pages/admin/LeaveApprovals.jsx'));
const Payroll = lazy(() => import('./pages/admin/Payroll.jsx'));
const SettingsPage = lazy(() => import('./pages/admin/Settings.jsx'));
const Documents = lazy(() => import('./pages/admin/Documents.jsx'));
const Compliance = lazy(() => import('./pages/admin/Compliance.jsx'));
const Companies = lazy(() => import('./pages/owner/Companies.jsx'));
const TeamApprovals = lazy(() => import('./pages/TeamApprovals.jsx'));

function PageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-4 w-80 max-w-full" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 pt-4"><Skeleton className="h-40" /><Skeleton className="h-40" /><Skeleton className="h-40" /></div>
      <Skeleton className="h-64" />
    </div>
  );
}

function NotLinked({ onSignOut }) {
  return (
    <div className="min-h-[100dvh] flex items-center justify-center p-6">
      <div className="card max-w-md p-8 text-center">
        <Logo className="justify-center mb-6" />
        <h1 className="font-display font-bold text-xl">Your login isn’t linked to an employee yet</h1>
        <p className="text-muted mt-2">You’re signed in, but we can’t find an active employee record with this email. Ask HR to check that your work email is in the employee list and that you’re marked active.</p>
        <button className="btn-primary mt-6 w-full" onClick={onSignOut}>Sign out</button>
      </div>
    </div>
  );
}

function Shell({ initialRecovery, initialAuthError }) {
  const toast = useToast();
  const { setBrand, reload: reloadBrand } = useBrand();
  const [session, setSession] = useState(undefined);
  const [base, setBase] = useState(null);
  const [recovery, setRecovery] = useState(initialRecovery);
  const [pending, setPending] = useState(0);
  const [theme, setTheme] = useTheme();

  useEffect(() => { if (initialAuthError) toast.error('That link didn’t work', { detail: initialAuthError + '. Request a new one below.' }); }, [initialAuthError, toast]);

  useEffect(() => {
    api.getSession().then((s) => { setSession(s); if (s) api.logActivity('session.open', { device: navigator.userAgent.slice(0, 200) }); });
    return api.onAuth((event, s) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery((r) => r || { step: 'new' });
      if (event === 'SIGNED_OUT') { setBase(null); setSession(null); return; }
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') setSession(s ?? null);
    });
  }, []);

  const loadBase = useCallback(async () => {
    try {
      // access = which company this login belongs to, its feature switches, and whether it is the HRMS owner.
      const [me, settings, offices, holidays, access] = await Promise.all([api.me(), api.getSettings().catch(() => DEFAULT_SETTINGS), api.listOffices(), api.listHolidays(),
        api.myAccess().catch(() => ({ is_platform_admin: false, company: null, features: ALL_ON }))]);
      setBase({ me, settings: { ...DEFAULT_SETTINGS, ...settings }, offices, holidays, access, features: access.features || ALL_ON });
      // Loading screen and menu name: the HRMS owner (not on any staff list) sees the product's
      // name; everyone else sees their own company's. Remembered for the next refresh.
      if (!me && access?.is_platform_admin) {
        rememberCompany(null);
        setInstallCompany(null);
        api.platformBranding().then((b) => b && setBrand(b, { fromAccount: true })).catch(() => {});
      } else {
        if (access?.company?.code) rememberCompany(access.company.code);
        // Installing the app from here gives it this company's name and logo.
        setInstallCompany(access?.company?.id || null);
        // If this device already has phone/desktop alerts on, send them to whoever just signed in.
        if (me) refreshPush();
        setBrand({ ...DEFAULT_SETTINGS, ...settings, company_name: settings?.company_name || access?.company?.name }, { fromAccount: true });
      }
      // The company letterhead can be large, so it loads after the app is already on screen.
      // Payslips, letters and reports pick it up from settings.letterhead.
      api.getLetterhead()
        .then((lh) => setBase((b) => (b?.settings ? { ...b, settings: { ...b.settings, letterhead: lh?.template || null, letterhead_info: lh || null } } : b)))
        .catch(() => setBase((b) => (b?.settings ? { ...b, settings: { ...b.settings, letterhead: null, letterhead_info: null } } : b))); // not set up: plain company heading
    } catch (e) {
      toast.error('Couldn’t load your account', { detail: friendlyError(e) });
      setBase({ me: null, error: e });
    }
  }, [toast, setBrand]);

  useEffect(() => { if (session) loadBase(); }, [session?.user?.id, loadBase]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshPending = useCallback(() => {
    if (!isHrRole(base?.me?.role)) return;
    api.listLeaves().then((l) => setPending(l.filter((x) => x.status === 'pending').length)).catch(() => {});
  }, [base?.me?.role]);
  useEffect(() => { refreshPending(); }, [refreshPending]);

  // After signing out, the sign-in page shows this device's company again (or the product name).
  // This device also stops getting the person's phone/desktop alerts.
  const signOut = async () => { await forgetPushOnSignOut(); await api.signOut(); window.history.replaceState(null, '', window.location.pathname + '#/'); setBase(null); setSession(null); reloadBrand(); setInstallCompany(null); toast.info('Signed out'); };

  const exitReset = async () => {
    await api.signOut().catch(() => {});
    window.history.replaceState(null, '', window.location.pathname + '#/');
    setRecovery(null); setBase(null); setSession(null);
  };
  if (recovery) return <ResetPassword initial={recovery} onExit={exitReset} />;
  if (session === undefined) return <Splash />;
  if (!session) return <Login onStartReset={(r) => setRecovery(r)} />;
  if (!base) return <Splash />;
  // The HRMS owner does not have to be on any company's staff list: they get only the owner screen.
  if (!base.me && base.access?.is_platform_admin) return <OwnerOnly onSignOut={signOut} />;
  if (!base.me) return <NotLinked onSignOut={signOut} />;
  const isHr = isHrRole(base.me.role); // HR and the admin both get the HR desk
  const isOwner = !!base.access?.is_platform_admin;
  // A page whose feature is switched off for this company sends the person back to Home.
  const on = (path, el) => (pageAllowed(base.features, path) ? el : <Navigate to="/" replace />);
  const hr = (el, path) => (isHr && (!path || pageAllowed(base.features, path)) ? <Suspense fallback={<PageSkeleton />}>{el}</Suspense> : <Navigate to="/" replace />);
  // Settings and Compliance (company part) are also open to the settings admin.
  const setup = (el, path) => ((isHr || (isSettingsAdminRole(base.me.role) && SETTINGS_ADMIN_PAGES.includes(path))) && pageAllowed(base.features, path) ? <Suspense fallback={<PageSkeleton />}>{el}</Suspense> : <Navigate to="/" replace />);

  return (
    <AppProvider value={{ ...base, reloadBase: loadBase, refreshPending, theme, setTheme, signOut }}>
      <HashRouter>
        <Routes>
          <Route element={<Layout onSignOut={signOut} pending={pending} />}>
            <Route index element={isSettingsAdminRole(base.me.role) ? <Navigate to="/hr/settings" replace /> : <Home />} />
            <Route path="attendance" element={on('/attendance', <MyAttendance />)} />
            <Route path="leave" element={on('/leave', <Leave />)} />
            <Route path="payslips" element={on('/payslips', <Payslips />)} />
            <Route path="profile" element={<Profile />} />
            <Route path="team" element={base.me.role === 'manager' ? <Suspense fallback={<PageSkeleton />}><TeamApprovals /></Suspense> : <Navigate to="/" replace />} />
            <Route path="policies" element={on('/policies', <Policies />)} />
            <Route path="hr" element={hr(<Today />)} />
            <Route path="hr/employees" element={hr(<Employees />)} />
            <Route path="hr/attendance" element={hr(<TeamAttendance />, '/hr/attendance')} />
            <Route path="hr/leave" element={hr(<LeaveApprovals />, '/hr/leave')} />
            <Route path="hr/payroll" element={hr(<Payroll />, '/hr/payroll')} />
            <Route path="hr/documents" element={hr(<Documents />, '/hr/documents')} />
            <Route path="hr/compliance" element={setup(<Compliance />, '/hr/compliance')} />
            <Route path="hr/settings" element={setup(<SettingsPage />, '/hr/settings')} />
            <Route path="owner" element={isOwner ? <Suspense fallback={<PageSkeleton />}><Companies /></Suspense> : <Navigate to="/" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </AppProvider>
  );
}

/** The HRMS owner's own screen, for an owner login that is not on any company's staff list. */
function OwnerOnly({ onSignOut }) {
  return (
    <div className="min-h-[100dvh] p-4 sm:p-8 max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-3 mb-6">
        <Logo size={30} />
        <button className="btn-ghost" onClick={onSignOut}>Sign out</button>
      </div>
      <Suspense fallback={<PageSkeleton />}><Companies /></Suspense>
    </div>
  );
}

function Splash() {
  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-6 bg-navy" aria-busy="true">
      <Logo light size={44} />
      <div className="w-40 h-1 rounded-full bg-white/10 overflow-hidden"><div className="skeleton h-full !bg-white/10" /></div>
    </div>
  );
}

export default function App(props) {
  return (
    <MotionConfig reducedMotion="user">
      <BrandProvider><ToastProvider><Shell {...props} /></ToastProvider></BrandProvider>
    </MotionConfig>
  );
}
