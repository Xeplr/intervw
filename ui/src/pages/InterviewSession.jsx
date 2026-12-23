// THE CANDIDATE'S PAGE — /interview/:token, opened from the link a recruiter
// sends. No sign-in: the token in the address IS the permission, checked by
// the API on every call (api/routes/interviewSession.js).
//
// Nothing about the session is drawn here. The page is the published
// "interview_session" SCREEN — one `recorder` control (@xeplr/ui-factory),
// which checks the browser (Chrome or Edge, one screen, full screen), turns
// the camera on, walks the questions and records ONE video. This file only
// hands it the questions and where the video goes:
//
//   start      → POST /api/interview-session/:token/start
//   sendChunk  → PUT  /api/interview-session/:token/chunk?seq=N  (in order;
//                the same seq is sent again on a retry, and the server writes
//                it at its offset, so a retry never doubles bytes)
//   log        → POST /api/interview-session/:token/event
//   finish     → POST /api/interview-session/:token/finish
//
// A refusal the candidate cannot fix by trying again (link used, expired,
// interview closed) comes back with `fatal`, and the recorder stops retrying.
//
// BEFORE THE VIDEO: THE CANDIDATE'S DETAILS, when the interview asks for them
// and this person has not sent them yet (the session's `details`; null =
// straight to the video). The form is xeplr's own "candidate_profile_edit"
// screen as published, filled in with their name and email ({params.x}),
// saved by @xeplr/factory's own routes for this link at
// /api/interview-form/<token> (api/routes/candidateForm.js) — the token in
// that address is the key, so plain fetch is enough. Moving on after Save is
// the form's front-end hook (save → super, then the video).
//
// THE NEXT ROUND'S TIME (2026-12-23): "Next round" sends a link of its own
// (same address); the session says `live`. No
// questions and no video: the page shows xeplr's "interview_slot_edit" screen
// (`slot`), where the candidate chooses the date and time, saved the same way
// as the details form (/api/interview-form/<token>). After Save — or when the
// link is opened again — it says the time they chose (`chosen`).
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { FactoryScreen, FactoryHooks, createFactoryApi } from '@xeplr/ui-factory'

const BASE = '/api/interview-session/'
const FORM_BASE = '/api/interview-form/'

/** The details form's hooks: every method runs the default; after Save, the video. */
class DetailsHooks extends FactoryHooks {
  constructor(onSaved) {
    super()
    this.onSaved = onSaved
  }

  save(values, ctx) {
    return Promise.resolve(super.save(values, ctx)).then((saved) => {
      this.onSaved()
      return saved
    })
  }
}

/** One call; a refusal becomes an Error carrying the server's words and `fatal`. */
async function call(url, init) {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(body.error || 'The server answered ' + res.status + '.')
    err.status = res.status
    err.code = body.code
    err.fatal = Boolean(body.fatal)
    throw err
  }
  return body
}

function json(body, signal) {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }
}

/** The time chosen, said back: the session asked again after Save. */
function ChosenTime({ who, interview, chosen }) {
  return (
    <div className="app-interview-slot app-interview-done">
      <h1>Thank you{who ? ', ' + who : ''}!</h1>
      <p>Your time for <strong>{interview}</strong> is noted:</p>
      <p className="app-interview-done-time">{chosen || 'the time you chose'}</p>
      <p>We will email you the Google Meet link and a calendar invite for this time. You can close this page.</p>
    </div>
  )
}

export default function InterviewSession() {
  const { token } = useParams()
  const [session, setSession] = useState(null)
  const [error, setError] = useState(null)
  const path = BASE + encodeURIComponent(token || '')

  useEffect(() => {
    const ctl = new AbortController()
    call(path, { signal: ctl.signal }).then(setSession, (e) => { if (e.name !== 'AbortError') setError(e.message) })
    return () => ctl.abort()
  }, [path])

  const recording = useMemo(() => session && {
    session: { questions: session.questions, who: session.who },
    start: ({ mimeType, signal }) => call(path + '/start', json({ mimeType }, signal)),
    sendChunk: (blob, { seq, signal }) => call(path + '/chunk?seq=' + seq, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: blob, signal
    }),
    log: (entry) => call(path + '/event', json(entry)),
    finish: (summary) => call(path + '/finish', json(summary))
  }, [session, path])

  // xeplr's form API for this link, and the details form's hooks.
  const [detailsSent, setDetailsSent] = useState(false)
  const detailsApi = useMemo(() => createFactoryApi({
    fetch: (url, init) => window.fetch(url, init),
    base: FORM_BASE + encodeURIComponent(token || '')
  }), [token])
  const detailsHooks = useMemo(() => new DetailsHooks(() => setDetailsSent(true)), [])
  // A live interview: after the time is saved, the session again — it now says the time chosen.
  const slotHooks = useMemo(() => new DetailsHooks(() => {
    call(path).then(setSession, (e) => setError(e.message))
  }), [path])

  if (error) {
    return (
      <div className="app-page app-interview">
        <div className="app-error">{error}</div>
      </div>
    )
  }
  if (!session) return null
  if (session.live) {
    return (
      <div className="app-page app-interview">
        {session.slot
          ? <div className="app-interview-slot"><FactoryScreen document={session.slot.screen} params={session.slot.params} record={session.slot.record || {}} {...detailsApi.screenProps} hooks={slotHooks} /></div>
          : <ChosenTime who={session.who} interview={session.interview} chosen={session.chosen} />}
      </div>
    )
  }
  // Their name is shown filled in (they may correct it); the email, given by
  // the link, is not asked at all ({params.email}).
  const details = session.details && !detailsSent
    ? { ...session.details, record: { fullName: (session.details.params && session.details.params.name) || '' } }
    : null
  return (
    <div className="app-page app-interview">
      {details
        ? <div className="app-interview-details"><FactoryScreen document={details.screen} params={details.params} record={details.record} {...detailsApi.screenProps} hooks={detailsHooks} /></div>
        // : <FactoryScreen document={session.screen} recording={recording} />}
        // uploadLink: xeplr's signed link for the recorder's uploadFrom, asked
        // through this link's gate (/api/interview-form/<token>) — the video
        // goes from this browser straight to S3.
        : <FactoryScreen document={session.screen} recording={recording} uploadLink={detailsApi.screenProps.uploadLink} />}
    </div>
  )
}
