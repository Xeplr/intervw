// A SENT interview rollout, READ ONLY — /interview-rollouts/:id. The list's
// rows open here (its editScreen is "interview_rollout_view"); + New still
// opens the form (its newScreen, EditInterviewRollout.jsx).
//
// Nothing about the rollout is written in this file. What it shows is the
// SCREEN "interview_rollout_view": a details panel whose sections the server
// function rolloutDetails works out (the interview, when it went out, where
// each candidate is now). This page only loads that screen and the record.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { FactoryScreen } from '@xeplr/ui-factory'
import { factory } from '../api/factory.js'
import { interviewRolloutHooks } from './EditInterviewRollout.jsx'

export default function ViewInterviewRollout() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [screen, setScreen] = useState(null)
  const [rollout, setRollout] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    factory.loadScreen('interview_rollout_view').then(setScreen, (e) => setError(e.message))
  }, [])

  useEffect(() => {
    factory.fetchRecord({ screen: 'interview_rollout_view', id }).then(setRollout, (e) => setError(e.message))
  }, [id])

  if (error) return <div className="app-error">Could not load the interview rollout — {error}</div>
  if (!screen || !rollout) return null
  return (
    <FactoryScreen
      document={screen}
      record={rollout}
      {...factory.screenProps}
      hooks={interviewRolloutHooks}
      onDone={() => navigate('/interview-rollouts')}
      // "Other rounds" opens its own page (2026-12-22).
      // onButtonDone={({ button }) => { if (button && button.id === 'otherRounds') navigate('/interview-rollouts/' + id + '/rounds') }}
      // "Choose round" (2026-12-22): Round 2, 3… open the Other rounds page; Round 1 stays here.
      // Removed 2026-12-23 with the rounds page (Next round = the slot email now):
      // onButtonDone={({ button, result }) => {
      //   const go = result && (result.go || (result.output && result.output.go))
      //   if (button && (button.id === 'otherRounds' || (button.id === 'chooseRound' && go === 'later'))) navigate('/interview-rollouts/' + id + '/rounds')
      // }}
    />
  )
}
