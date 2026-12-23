import { Routes, Route, Outlet, Navigate, useNavigate } from 'react-router-dom'
import { authRoutes, authFetch, NavPage, ProtectedRoute } from '@xeplr/ui-account'
import { AppSettingsPage } from '@xeplr/ui-setup'
import Home from './pages/Home.jsx'
import Tasks from './pages/Tasks.jsx'
import Interviews from './pages/Interviews.jsx'
import EditInterview from './pages/EditInterview.jsx'
import Candidates from './pages/Candidates.jsx'
import EditCandidate from './pages/EditCandidate.jsx'
import InterviewRollouts from './pages/InterviewRollouts.jsx'
import EditInterviewRollout from './pages/EditInterviewRollout.jsx'
import ViewInterviewRollout from './pages/ViewInterviewRollout.jsx'
// import ViewInterviewRolloutRounds from './pages/ViewInterviewRolloutRounds.jsx'   // rounds page removed 2026-12-23
import InterviewSession from './pages/InterviewSession.jsx'
import MyInterviews from './pages/MyInterviews.jsx'
import Team from './pages/Team.jsx'
import EmailTemplates from './pages/EmailTemplates.jsx'
import EmailTemplate from './pages/EmailTemplate.jsx'
import EditTask from './pages/EditTask.jsx'
import FlowDesigner from './pages/FlowDesigner.jsx'
import Journey from './pages/Journey.jsx'
import FlowsHome from './pages/FlowsHome.jsx'
import ConfigureUI from './pages/ConfigureUI.jsx'
import Connections from './pages/Connections.jsx'
import { appMenu, SETTINGS_KEYS } from './menu.jsx'
import FormDesigner from './pages/FormDesigner.jsx'
import FormRecords from './pages/FormRecords.jsx'
import SelectScope, { ScopeGate } from './pages/SelectScope.jsx'

// Module-level (stable reference) so NavPage's memoization actually holds.
const notifications = { count: 0, onClick: () => {} }
// "A product by Xeplr Labs" after the app's logo (@xeplr/ui-account NavPage
// productBy; the logo is public/xeplr-labs.webp).
// Off since 2026-12-21: intervw's own logo only, no company logo.
// const productBy = { logo: '/xeplr-labs.webp', name: 'Xeplr Labs' }

// Rendered above the framework's built-in Profile / Change Password section.
// `key` is the menu row it matches (shown only to roles given that row); what
// people read is its label, changed in Configure UI → Menu.
// The admin places, from the app's one menu (menu.jsx): Home shows them as
// tiles too.
const settingsOverrides = appMenu().filter((p) => SETTINGS_KEYS.includes(p.key)).map((p) => ({ key: p.key, path: p.path }))


// Layout route: NavPage and the routed page are independent siblings, and this
// holds no state of its own — lifting page state up here would re-render the
// nav on every unrelated change.
function Shell() {
  const navigate = useNavigate()

  // NO SIDE RAIL (the person's call, 2026-12-16): Home is the way to every
  // place, as tiles (pages/Home.jsx); the top bar's logo goes back to it, and
  // the settings menu (top right) has the admin places. With no drawerItems
  // @xeplr/ui-account's NavPage draws its top bar.
  return (
    <div className="app">
      {/* intervw's own logo (public/: logo-wide.png = the mark and the word,
          in the top bar; logo.png = the mark alone; favicon.png and
          apple-touch-icon.png for the tab and the phone's home screen). The
          top bar's logo links to Home (homePath). */}
      <NavPage
        logo="/logo-wide.png"
        expandedLogo="/logo-wide.png"
        // Until 2026-12-21:
        // The company mark with "Xeplr" and the app's name beside it, one
        // picture like GharArt CRM's (public/logo-xeplr-intervw.svg).
        // logo="/logo-xeplr-intervw.svg"
        // expandedLogo="/logo-xeplr-intervw.svg"
        // productBy={productBy}
        notifications={notifications}
        settingsOverrides={settingsOverrides}
        homePath="/home"
        onHome={() => navigate('/home')}
      />
      <main className="main"><Outlet /></main>
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      {/* @xeplr/ui-account supplies every auth screen — login, register,
          forgot/reset password, activate, profile, change password, and the
          RBAC admin pages. We hand it our Shell so signed-in pages render in
          our own chrome. */}
      {/* {authRoutes({}, { layout: <Shell /> })} */}
      {/* Until 2026-12-21, the sign-in page: the company logo with "A product by intervw" under it
          (@xeplr/ui-account login design 4 and its brand setting). */}
      {/* {authRoutes({ login: { design: 4, props: { brand: { name: 'A product by intervw', logo: '/xeplr-labs.webp' } } } }, { layout: <Shell /> })} */}
      {/* Sign-in page: the same design with intervw's own logo. */}
      {authRoutes({ login: { design: 4, props: { brand: { logo: '/logo-wide.png' } } } }, { layout: <Shell /> })}

      {/* Picking the company — signed in, but outside the gate below. */}
      <Route element={<ProtectedRoute><Shell /></ProtectedRoute>}>
        <Route path="/select" element={<SelectScope />} />
        {/* A candidate's own invitations — they belong to no company, so no picker. */}
        <Route path="/my-interviews" element={<MyInterviews />} />
      </Route>

      <Route element={<ProtectedRoute><ScopeGate><Shell /></ScopeGate></ProtectedRoute>}>
        <Route path="/" element={<Navigate to="/home" replace />} />
        <Route path="/home" element={<Home />} />
        <Route path="/tasks" element={<Tasks />} />
        {/* The task list opens its form on a page — see Tasks.jsx's onOpenRecord. */}
        <Route path="/tasks/new" element={<EditTask />} />
        <Route path="/tasks/:id" element={<EditTask />} />
        <Route path="/interviews" element={<Interviews />} />
        <Route path="/interviews/new" element={<EditInterview />} />
        <Route path="/interviews/:id" element={<EditInterview />} />
        <Route path="/candidates" element={<Candidates />} />
        <Route path="/candidates/new" element={<EditCandidate />} />
        <Route path="/candidates/:id" element={<EditCandidate />} />
        <Route path="/interview-rollouts" element={<InterviewRollouts />} />
        <Route path="/interview-rollouts/new" element={<EditInterviewRollout />} />
        {/* <Route path="/interview-rollouts/:id" element={<EditInterviewRollout />} /> */}
        <Route path="/interview-rollouts/:id" element={<ViewInterviewRollout />} />
        {/* The rollout's "rounds" page (ViewInterviewRolloutRounds) was here — removed 2026-12-23: Next round sends the slot email now. */}
        <Route path="/team" element={<Team />} />
        <Route path="/email-templates" element={<EmailTemplates />} />
        {/* The email designer on one template, by its name (web only). */}
        <Route path="/email-templates/:name" element={<EmailTemplate />} />
        <Route path="/forms/:form" element={<FormRecords />} />
        <Route path="/configure" element={<ConfigureUI />} />
        <Route path="/settings/connections" element={<Connections />} />
        <Route path="/settings/app" element={<AppSettingsPage base="/api/app-settings" fetch={authFetch} statusUrl="/setup/status" />} />
        <Route path="/configure/forms/:form/design/:part" element={<FormDesigner />} />
        {/* Flows — run by @xeplr/workflow inside this app's own API. */}
        <Route path="/flows" element={<FlowsHome />} />
        <Route path="/configure/flows/:flow" element={<FlowDesigner />} />
        {/* A journey: its run id joins the address once it starts, so it can be resumed. */}
        <Route path="/journey/:flow" element={<Journey />} />
        <Route path="/journey/:flow/:run" element={<Journey />} />
      </Route>

      {/* A candidate's interview: no sign-in — the token in the link is the permission (InterviewSession.jsx). */}
      <Route path="/interview/:token" element={<InterviewSession />} />
      <Route path="*" element={<Navigate to="/auth/login" replace />} />
    </Routes>
  )
}
