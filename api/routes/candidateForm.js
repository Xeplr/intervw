// A CANDIDATE'S DETAILS, FROM THEIR INTERVIEW LINK — /api/interview-form/:token
//
// The form is xeplr's own: the "candidate_profile_edit" screen, saved by
// @xeplr/factory's OWN router (save, validation, the ID card's upload) — none
// of that is written here. The candidate has no account, so this only fills
// in the one setting @xeplr/factory leaves to the app, its auth gate
// (factory README → "Access": router({ access: true, auth })):
//   - the link's token must be a real, still-open link (as routes/interviewSession.js);
//   - the request runs in that candidate's company (interviews.runIn);
//   - req.access allows ONE thing: "Save factory record: candidate_profile_edit"
//     (factory.formApiName — save and the file field's upload, that form only;
//     every other factory route answers 403);
//   - req.user is the link's candidate — the PERSON (the token names one
//     invite, a round; candidate.candidateId is who it was sent to) — so the
//     form's beforeSave (ownCandidateProfile) ties the record to them and
//     allows it once, whichever round's link it came from.
// Public (app.js publicPaths): the token in the address is the key.
//
// Approved by the person on 2026-12-15 as the only glue around xeplr's form;
// brought back the same day ("Bring it back"), after the rounds work removed it.

var express = require('express');
var factory = require('@xeplr/factory');
var interviews = require('../interviews');

var FORM = 'candidate_profile_edit';
var ALLOWED = [factory.formApiName(factory.API_NAMES.saveRecord, FORM)];
// THE NEXT ROUND'S TIME (2026-12-23, approved): a time link (interview_slots.token)
// allows ONE thing — saving its own interview_slot record (the date and time),
// checked by interview-slot.functions.js (ownInterviewSlot).
var SLOT_FORM = 'interview_slot_edit';
var SLOT_ALLOWED = [factory.formApiName(factory.API_NAMES.saveRecord, SLOT_FORM)];
// STRAIGHT TO S3 (2026-12-16, approved): the recorder of the "interview_session"
// screen asks @xeplr/factory's own POST /factory/upload-link/interview_session
// for a signed link (its uploadFrom, interviewUploadLink in functions/index.js).
// Only that one route, and only while this link's interview is recording.
var SESSION = 'interview_session';
var UPLOAD_PATH = '/factory/upload-link/' + SESSION;
var UPLOAD_ALLOWED = [factory.formApiName(factory.API_NAMES.uploadLink, SESSION)];

// xeplr's form router, as it is, behind the link's gate below — made on the
// first request, because @xeplr/factory must be started (init) first.
var _forms = null;
function forms() {
  if (!_forms) _forms = factory.router({ access: true });
  return _forms;
}

var router = express.Router();

router.use('/:token', async function(req, res, next) {
  try {
    var candidate = await interviews.candidateByToken(req.params.token);
    var slot = candidate ? null : await interviews.slotByToken(req.params.token);
    if (slot) {
      return await interviews.runIn(slot, async function() {
        if (interviews.slotState(slot) !== 'open') return res.status(409).json({ code: 409, message: 'This link can no longer be used.', dataArray: [] });
        req.user = { id: slot.candidateId, name: slot.name, email: slot.email, slotLink: true, slotId: slot.id, candidateId: slot.candidateId };
        req.access = { roles: [], apis: SLOT_ALLOWED.slice() };
        forms()(req, res, next);
      });
    }
    if (!candidate) return res.status(404).json({ code: 404, message: 'This interview link is not valid.', dataArray: [] });
    // The interview is read inside the candidate's company: interviewById is scoped.
    await interviews.runIn(candidate, async function() {
      var interview = await interviews.interviewById(candidate.interviewId);
      // if (interviews.linkState(candidate, interview) !== 'open') {
      var uploading = req.method === 'POST' && req.path === UPLOAD_PATH;
      if (interviews.linkState(candidate, interview) !== (uploading ? 'started' : 'open')) {
        return res.status(409).json({ code: 409, message: 'This interview link can no longer be used.', dataArray: [] });
      }
      // req.user = { id: candidate.candidateId, name: candidate.name, email: candidate.email, candidateLink: true, candidateId: candidate.candidateId };
      // req.access = { roles: [], apis: ALLOWED.slice() };
      // inviteId: which round's recording the upload link is for (interviewUploadLink).
      req.user = { id: candidate.candidateId, name: candidate.name, email: candidate.email, candidateLink: true, candidateId: candidate.candidateId, inviteId: candidate.id };
      req.access = { roles: [], apis: (uploading ? UPLOAD_ALLOWED : ALLOWED).slice() };
      forms()(req, res, next);
    });
  } catch (err) {
    console.error('[interview-form]', err.stack || err.message);
    res.status(500).json({ code: 500, message: 'Something went wrong on our side. Try again in a moment.', dataArray: [] });
  }
});

module.exports = router;
