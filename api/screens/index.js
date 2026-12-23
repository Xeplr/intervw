// THE SCREENS THIS APP SHIPS WITH — designed with @xeplr/ui-factory.
//
// Each entity is two screens: a list, and the add / edit form the list opens
// in a popup. Their records live in a REAL table named for the entity
// ("tasks"), one column per field.
//
// On startup (bin/www) every screen here that has never been published is
// published — which creates its table. After that the DATABASE holds the
// design: change it in the app's Configure UI → Forms, where Publish changes the
// table to match. Editing a .screen.json later changes nothing for an
// already-published screen.
//
// ADD ONE: follow "Create a new UI" in the project's CLAUDE.md — or ask Claude
// to, with the prompt there. Every form's folder holds the same files:
//
//   screens/<form>/<form>.entity.json       its name and fields
//   screens/<form>/<form>-list.screen.json  the list
//   screens/<form>/<form>-edit.screen.json  the add / edit form
//   screens/<form>/<form>.model.js          server model — getters / setters
//
// Code around a form's records — checks on save, an email after — is not in
// these folders: it is a FUNCTION in functions/, named in the screen's
// `events` (task-edit.screen.json names tidyTaskTitle).

module.exports = {
  // Publish order is worked out for you: a table before the dropdowns that
  // point at it, lists last.
  documents: [
    // HOME: the way to every place, as tiles (ui/src/pages/Home.jsx hands in the menu).
    require('./home/home-board.screen.json'),
    require('./task/task-edit.screen.json'),
    require('./task/task-list.screen.json'),
    // VIDEO INTERVIEWS. An interview and its questions (a sub-table on the
    // interview's second step), the candidates invited to one, and the screen
    // a candidate records on (one recorder control; public, by link).
    require('./interview/interview-edit.screen.json'),
    require('./interview/interview-list.screen.json'),
    require('./interview_question/interview-question-edit.screen.json'),
    require('./interview_question/interview-question-list.screen.json'),
    // The candidate's details, sent from their link before the video (once per
    // candidate; routes/candidateForm.js), shown on their page.
    require('./candidate_profile/candidate-profile-edit.screen.json'),
    require('./candidate_profile/candidate-profile-list.screen.json'),
    // The time a candidate chooses for a live interview on Google Meet (2026-12-23),
    // from their link (routes/candidateForm.js) instead of the video.
    require('./interview_slot/interview-slot-edit.screen.json'),
    require('./interview_slot/interview-slot-list.screen.json'),
    require('./candidate/candidate-edit.screen.json'),
    require('./candidate/candidate-list.screen.json'),
    // An interview sent to many candidates at once (2026-12-15): each gets a
    // private link and the invitation mail (interview-rollout.functions.js).
    require('./interview_rollout/interview-rollout-edit.screen.json'),
    require('./interview_rollout/interview-rollout-list.screen.json'),
    require('./interview_rollout/interview-rollout-view.screen.json'),
    // The "Other rounds" popup a rollout's button opens (2026-12-22): its later rounds.
    // Removed 2026-12-23 (the person): Next round no longer sends another interview, so a
    // rollout has no later rounds to choose — the slot email instead (interview_slot).
    // require('./interview_rollout/interview-rollout-rounds.screen.json'),
    // A candidate's result, given after watching the video (the rollout's Results tab).
    // require('./candidate_result/candidate-result.screen.json'),
    // Rounds (2026-12-15): each interview sent to a candidate is an INVITE with its
    // own link, video and result; a candidate keeps every round. The view is the
    // popup a round opens in (the candidate's Interviews list, a rollout's Results).
    require('./interview_invite/interview-invite-edit.screen.json'),
    require('./interview_invite/interview-invite-list.screen.json'),
    require('./interview_invite/interview-invite-view.screen.json'),
    require('./interview_session/interview-session.screen.json'),
    // The company's people: recruiters and company admins (CompanyAdmin only).
    require('./team_member/team-member-edit.screen.json'),
    require('./team_member/team-member-list.screen.json'),
    // A signed-in candidate's own invitations, across companies (Candidate role).
    require('./my_interview/my-interview-list.screen.json'),
    // The emails this app sends (no table: rows from emailTemplateRows); a row
    // opens the email designer (ui/src/pages/EmailTemplate.jsx).
    require('./email_template/email-template-list.screen.json')
  ],

  // How each table's values are shaped — see task/task.model.js.
  models: [
    require('./task/task.model'),
    require('./interview/interview.model'),
    require('./interview_question/interview-question.model'),
    require('./candidate/candidate.model'),
    require('./candidate_profile/candidate-profile.model'),
    require('./interview_slot/interview-slot.model'),
    require('./interview_rollout/interview-rollout.model'),
    require('./interview_invite/interview-invite.model'),
    require('./team_member/team-member.model')
  ]
};
