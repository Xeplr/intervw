// A rollout's OTHER ROUNDS, READ ONLY — /interview-rollouts/:id/rounds (2026-12-22).
// The rollout page's "Other rounds" button comes here. What it shows is the
// SCREEN "interview_rollout_rounds": Details (roundDetails) and Results with a
// Round dropdown (roundCandidates), in interview-rollout.functions.js.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { FactoryScreen } from '@xeplr/ui-factory'
import { factory } from '../api/factory.js'
import { interviewRolloutHooks } from './EditInterviewRollout.jsx'

export default function ViewInterviewRolloutRounds() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [screen, setScreen] = useState(null)
  const [rollout, setRollout] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    factory.loadScreen('interview_rollout_rounds').then(setScreen, (e) => setError(e.message))
  }, [])

  useEffect(() => {
    factory.fetchRecord({ screen: 'interview_rollout_rounds', id }).then(setRollout, (e) => setError(e.message))
  }, [id])

  if (error) return <div className="app-error">Could not load the other rounds — {error}</div>
  if (!screen || !rollout) return null
  return (
    <FactoryScreen
      document={screen}
      record={rollout}
      {...factory.screenProps}
      hooks={interviewRolloutHooks}
      onDone={() => navigate('/interview-rollouts/' + id)}
      // onButtonDone={({ button }) => { if (button && button.id === 'backToRollout') navigate('/interview-rollouts/' + id) }}
      // "Choose round" → Round 1 goes back to the rollout page; another round shows here (2026-12-22).
      onButtonDone={({ button, result }) => {
        const go = result && (result.go || (result.output && result.output.go))
        if (button && (button.id === 'backToRollout' || (button.id === 'chooseRound' && go === 'first'))) navigate('/interview-rollouts/' + id)
      }}
    />
  )
}
