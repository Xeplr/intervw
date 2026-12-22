// THE INTERVIEW FORM — and what the interview screens do in the browser.
//
// The form itself is the "interview_edit" screen, designed in Configure UI → Forms. This
// module holds its HOOKS, used by this page, by the Interviews list and by the
// popup the list opens.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { FactoryScreen, FactoryHooks } from '@xeplr/ui-factory'
import { factory } from '../api/factory.js'

// ── WHAT THE TASK SCREENS DO IN THE BROWSER ──────────────────────────────
// Every method runs the default (super). Change the ones you need; leave the
// rest as they are.
//
//   before    change the input, then call super
//   after     call super, then use or change what it returns
//   override  do not call super
//
// ctx.screen says which screen is calling ("interview_list" or "interview_edit").
// Keep them as methods (save(values, ctx) { … }) — super does not work in
// arrow functions. Rules that must hold belong in a server function
// (api/functions/), named in the screen's events.
export class InterviewHooks extends FactoryHooks {
  /** A list's rows (ctx.many), or the record Edit opens (ctx.id). */
  get(ctx) {
    return super.get(ctx)
  }

  /** The Save button — one AJAX call. Returns the saved record. */
  save(values, ctx) {
    return super.save(values, ctx)
  }

  /** A list row, after the person confirmed. */
  delete(record, ctx) {
    return super.delete(record, ctx)
  }

  /**
   * Before a stepper moves — Next, Back, or a click on the bar.
   *
   * Return false to stay where you are, or a step (its key or its number) to
   * go there instead. ctx.disable(['planning']) rules steps out — they stay on
   * the bar, struck through, and Next and Back pass over them; ctx.enable()
   * brings them all back. The step's own required fields are checked before
   * this runs, so this is for your rules, not theirs. For example:
   *
   *   if (ctx.from === 0 && ctx.values.priority === 'low') {
   *     ctx.disable(['planning'])
   *     return 'attachment'
   *   }
   *   ctx.enable()
   */
  step(ctx) {
    return super.step(ctx)
  }

  /** Extra row buttons beside Edit / Delete: [{ label, onClick: (record, ctx) => … }]. ctx.refresh() reloads. */
  actions(ctx) {
    return super.actions(ctx)
  }
}

export const interviewHooks = new InterviewHooks()

/**
 * The interview form on a page of its own — /interviews/new, or /interviews/:id for one
 * that exists. The list sends people here (its "Opens in" is a page).
 *
 * Nothing is written while typing. Save sends the record (one AJAX call, never
 * a form submit) and comes back to the list; Cancel comes back without
 * saving, asking first if anything is unsaved. Both go through onDone.
 */
export default function EditInterview({ record }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const [screen, setScreen] = useState(null)
  const [rec, setRec] = useState(record || null)
  const [error, setError] = useState(null)

  useEffect(() => {
    factory.loadScreen('interview_edit').then(setScreen, (e) => setError(e.message))
  }, [])

  // The record as it is NOW, through the server's events — not a copy the
  // list happened to have.
  useEffect(() => {
    if (record || !id || id === 'new') return
    factory.fetchRecord({ screen: 'interview_edit', id }).then(setRec, (e) => setError(e.message))
  }, [id, record])

  if (error) return <div className="app-error">Could not load the interview form — {error}</div>
  if (!screen || (id && id !== 'new' && !rec)) return null
  // A NEW interview does not show "Next round interview" (2026-12-22): its next
  // round is usually not made yet; it is picked when the interview is edited.
  // ui-factory has no "only when editing" setting for a field, so the page
  // hides it on New (the server and the table are unchanged).
  const isNew = !id || id === 'new'
  const shown = isNew
    ? { ...screen, nodes: (screen.nodes || []).map((n) => (n.props && n.props.name === 'nextInterviewId' ? { ...n, props: { ...n.props, hidden: true } } : n)) }
    : screen
  return (
    <FactoryScreen
      // document={screen}
      document={shown}
      record={rec}
      {...factory.screenProps}
      hooks={interviewHooks}
      onDone={() => navigate('/interviews')}
    />
  )
}
