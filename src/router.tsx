import { lazy } from 'react';
import { createBrowserRouter, Navigate, Outlet } from 'react-router-dom';
import { AuthGuard } from '@/components/AuthGuard';
import { PageviewTracker } from '@/components/PageviewTracker';
import { RouteFocus } from '@/components/RouteFocus';
import { RouteTitle } from '@/components/RouteTitle';
import { ScrollReset } from '@/components/ScrollReset';
import { CircleRoute } from '@/components/layout/CircleRoute';
import { StandalonePageLayout } from '@/components/layout/StandalonePageLayout';
import { HelpRouteLayout } from '@/components/layout/HelpRouteLayout';
import { CancelReasonPrompt } from '@/components/subscription/CancelReasonPrompt';
// Public / pre-auth routes stay EAGER: a signed-out visitor's very first paint
// is one of these, so lazy-loading them would trade entry-chunk size for a
// network round trip on the critical path. NotFoundPage is unauthenticated
// too (see the route table below) so it stays eager alongside them.
import LoginPage from '@/pages/LoginPage';
import WelcomePage from '@/pages/WelcomePage';
import SignUpPage from '@/pages/SignUpPage';
import VerifyEmailPage from '@/pages/VerifyEmailPage';
import VerifyRequestPage from '@/pages/VerifyRequestPage';
import ForgotPasswordPage from '@/pages/ForgotPasswordPage';
import ResetPasswordPage from '@/pages/ResetPasswordPage';
import AuthCallbackPage from '@/pages/AuthCallbackPage';
import InviteLandingPage from '@/pages/InviteLandingPage';
import NotFoundPage from '@/pages/NotFoundPage';
import HowItWorksPage from '@/pages/HowItWorksPage';
// Authenticated routes are `React.lazy`: none of this code is reachable (or
// needed) until AuthGuard has confirmed a session, so it ships as separate
// chunks instead of bloating the entry bundle every visitor pays for. Caught
// by the single <Suspense> boundary in src/App.tsx.
const CirclePickerPage = lazy(() => import('@/pages/CirclePickerPage'));
const PendingInvitesPage = lazy(() => import('@/pages/PendingInvitesPage'));
const InviteeWelcomePage = lazy(() => import('@/pages/InviteeWelcomePage'));
const OverviewPage = lazy(() => import('@/pages/OverviewPage'));
const CalendarPage = lazy(() => import('@/pages/CalendarPage'));
const MedicationsPage = lazy(() => import('@/pages/MedicationsPage'));
const TasksPage = lazy(() => import('@/pages/TasksPage'));
const NotesPage = lazy(() => import('@/pages/NotesPage'));
const ActivityFeedPage = lazy(() => import('@/pages/ActivityFeedPage'));
const EmergencyInfoPage = lazy(() => import('@/pages/EmergencyInfoPage'));
const DoctorReportPage = lazy(() => import('@/pages/DoctorReportPage'));
const ProviderVisitsPage = lazy(() => import('@/pages/ProviderVisitsPage'));
const DocumentsPage = lazy(() => import('@/pages/DocumentsPage'));
const MembersPage = lazy(() => import('@/pages/MembersPage'));
const VitalsPage = lazy(() => import('@/pages/VitalsPage'));
const DailyUpdatePage = lazy(() => import('@/pages/DailyUpdatePage'));
const RoutineCheckInPage = lazy(() => import('@/pages/RoutineCheckInPage'));
const EditCirclePage = lazy(() => import('@/pages/EditCirclePage'));
const ProfilePage = lazy(() => import('@/pages/ProfilePage'));
const HelpPage = lazy(() => import('@/pages/HelpPage'));
const HelpArticlePage = lazy(() => import('@/pages/HelpArticlePage'));
const HelpCategoryPage = lazy(() => import('@/pages/HelpCategoryPage'));
const UpgradePage = lazy(() => import('@/pages/UpgradePage'));
const NotificationsPage = lazy(() => import('@/pages/NotificationsPage'));
const CircleNotificationsPage = lazy(() => import('@/pages/CircleNotificationsPage'));
const OpenLinkPage = lazy(() => import('@/pages/OpenLinkPage'));

export const router = createBrowserRouter([
  // Root layout: keeps the per-route document <title> (RouteTitle) in sync,
  // moves focus to the new page's heading after an in-app page change
  // (RouteFocus, WCAG 2.4.3) and fires sanitized $pageview events
  // (PageviewTracker) for every path while leaving each page's own rendering
  // untouched (WCAG 2.4.2).
  {
    element: (
      <>
        <RouteTitle />
        <RouteFocus />
        <ScrollReset />
        <PageviewTracker />
        <Outlet />
      </>
    ),
    children: [
  // Public routes — no auth required
  // 1.4.6: the landing for a visitor who never signed in on this browser (AuthGuard decides).
  { path: '/welcome', element: <WelcomePage /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/signup', element: <SignUpPage /> },
  // Pre-auth "See how it works" walkthrough (mobile's Preview screen).
  { path: '/how-it-works', element: <HowItWorksPage /> },
  { path: '/verify-email', element: <VerifyEmailPage /> },
  // "Have a verification code?" — email step before /verify-email.
  { path: '/verify-email/start', element: <VerifyRequestPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/auth/callback', element: <AuthCallbackPage /> },
  { path: '/invite/:code', element: <InviteLandingPage /> },
  // Help is reachable signed in AND signed out (the Login / Sign up pages link
  // here), so it sits outside AuthGuard; HelpRouteLayout picks the chrome.
  {
    element: <HelpRouteLayout />,
    children: [
      { path: '/help', element: <HelpPage /> },
      { path: '/help/c/:category', element: <HelpCategoryPage /> },
      { path: '/help/:slug', element: <HelpArticlePage /> },
    ],
  },

  // Authenticated routes
  {
    element: (
      <AuthGuard>
        <Outlet />
        {/* Post-cancel "why?" prompt — renders nothing unless eligible; lives
            here so it unmounts with the session. docs/plans/cancel-reason-prompt.md */}
        <CancelReasonPrompt />
      </AuthGuard>
    ),
    children: [
      { path: '/', element: <Navigate to="/circles" replace /> },
      // Email deep links `/open/<target>?c=<circleId>&src=<tag>` (lib/openLink.ts). Inside AuthGuard on purpose: a
      // signed-out visitor signs in through the existing flow and is returned to this exact URL. With the app
      // installed the OS claims these URLs and opens the app instead (apple-app-site-association / assetlinks).
      { path: '/open', element: <OpenLinkPage /> },
      { path: '/open/:target', element: <OpenLinkPage /> },
      { path: '/open/:target/*', element: <OpenLinkPage /> },
      // These standalone pages render without AppLayout, so they need their own
      // <main> landmark (provided by StandalonePageLayout) for a11y.
      {
        element: <StandalonePageLayout />,
        children: [
          { path: '/circles', element: <CirclePickerPage /> },
          { path: '/invites', element: <PendingInvitesPage /> },
          // Notifications inbox: account-level (spans circles). Always on (no flag).
          { path: '/notifications', element: <NotificationsPage /> },
          { path: '/profile', element: <ProfilePage /> },
          // One settings page per row of the profile list (lib/settingsSections.ts).
          { path: '/profile/:section', element: <ProfilePage /> },
          { path: '/upgrade', element: <UpgradePage /> },
          // Onboarding 1.3.1: shown once after a NEW member accepts an invite,
          // then Today. Standalone chrome (no circle sidebar), as the design.
          { path: '/circles/:circleId/welcome', element: <InviteeWelcomePage /> },
        ],
      },
      {
        path: '/circles/:circleId',
        // CircleRoute refuses a malformed :circleId (path traversal) before
        // AppLayout or any page can build a request from it.
        element: <CircleRoute />,
        children: [
          { index: true, element: <OverviewPage /> },
          { path: 'calendar', element: <CalendarPage /> },
          { path: 'meds', element: <MedicationsPage /> },
          { path: 'tasks', element: <TasksPage /> },
          { path: 'notes', element: <NotesPage /> },
          { path: 'activity', element: <ActivityFeedPage /> },
          { path: 'emergency', element: <EmergencyInfoPage /> },
          // "Report for the doctor": one page, one PDF (docs/plans/unified-doctor-report.md). `?from=` = the entry point.
          { path: 'report', element: <DoctorReportPage /> },
          // One doctor's Visits & notes (docs/plans/notes-by-doctor.md).
          { path: 'providers/:providerId', element: <ProviderVisitsPage /> },
          { path: 'documents', element: <DocumentsPage /> },
          { path: 'vitals', element: <VitalsPage /> },
          { path: 'members', element: <MembersPage /> },
          { path: 'settings', element: <EditCirclePage /> },
          // Daily update: today, or a dated view (`:date` or `?date=`) within
          // the last 7 recipient-local days (docs/plans/daily-update.md §6).
          { path: 'daily-update', element: <DailyUpdatePage /> },
          { path: 'daily-update/:date', element: <DailyUpdatePage /> },
          // Quiet-circle back-off (1.4.2): "Has the routine changed?" (the routine_checkin
          // inbox row, the paused notice). Mobile deep link: circles/:circleId/routine-check-in.
          { path: 'routine-check-in', element: <RoutineCheckInPage /> },
          // One circle's notifications (the circle card's count, the in-circle bell).
          // `/notifications` stays the all-circles inbox.
          { path: 'notifications', element: <CircleNotificationsPage /> },
        ],
      },
    ],
  },

  // Fallback — a real 404 instead of silently redirecting broken links home.
  // Public: signed-out visitors see it too; its CTA goes through AuthGuard.
  { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
