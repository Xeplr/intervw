// THE CANDIDATE'S SIDE — the private link a candidate opens, with no account.
//
// PUBLIC, and listed in app.js's auth.publicPaths: a candidate has never
// signed in, so there is no token of ours to send. The link's own token
// (48 random hex characters, made by prepareCandidate) is the only key, and
// it opens one candidate's interview and nothing else. Not in the permission
// catalog for the same reason /health is not: no role is involved.
//
//   GET  /api/interview-session/:token          the session: who, the questions, the screen, and the details form first (or null)
//   POST /api/interview-session/:token/start    { mimeType } — the link is used up (one attempt)
//   PUT  /api/interview-session/:token/chunk?seq=N   the video, one piece (raw bytes), in order
//   POST /api/interview-session/:token/event    { kind, at, detail? } — the timeline
//   POST /api/interview-session/:token/finish   { chunks, durationMs, endedBy } — then sent to storage
//
// A refusal the recorder must not retry (the link expired, already used, the
// interview closed) carries `fatal: true`; ui/src/pages/InterviewSession.jsx
// stops on it.

var express = require('express');
var factory = require('@xeplr/factory');
var interviews = require('../interviews');

var router = express.Router();

// Everything after the token runs INSIDE the candidate's company: their
// interview and questions are read from it, the recording is written to its
// folder (<XEPLR_DATA_DIR>/hirix/<company>/interviews/…), the timeline rows
// are stamped with it, and the upload afterwards inherits it. The token is the
// one thing looked up across companies.
router.param('token', function(req, res, next, token) {
  if (!interviews.TOKEN_RE.test(String(token))) return next();
  // interviews.candidateByToken(token).then(function(candidate) {
  //   if (!candidate) return next();
  //   interviews.runIn(candidate, next);
  // }, next);
  // Or the next round's time link (interview_slots, 2026-12-23): same address, its own token.
  interviews.candidateByToken(token).then(function(candidate) {
    if (candidate) return interviews.runIn(candidate, next);
    return interviews.slotByToken(token).then(function(slot) {
      if (!slot) return next();
      interviews.runIn(slot, next);
    });
  }).catch(next);
});

var WORDS = {
  closed: 'This interview is closed. Contact the person who sent you the link.',
  done: 'This interview has already been completed. Thank you!',
  started: 'This interview was already started, and each link allows one attempt. Contact the person who sent you the link for a new one.',
  expired: 'This interview link has expired. Contact the person who sent you the link for a new one.'
};

function fail(res, err) {
  var status = err.status || 500;
  if (status >= 500) console.error('[interview-session]', err.stack || err.message);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on our side. Try again in a moment.' : err.message, code: err.code, fatal: Boolean(err.fatal) });
}

function refused(state) {
  var err = interviews.httpError(state === 'expired' ? 410 : 409, WORDS[state], 'LINK_' + state.toUpperCase());
  err.fatal = true;
  return err;
}

/** The candidate and interview behind a token — or a refusal said in words a candidate can act on. */
async function load(req) {
  var candidate = await interviews.candidateByToken(req.params.token);
  if (!candidate) { var e = interviews.httpError(404, 'This interview link is not valid. Check that you copied all of it.', 'LINK_UNKNOWN'); e.fatal = true; throw e; }
  var interview = await interviews.interviewById(candidate.interviewId);
  return { candidate: candidate, interview: interview, state: interviews.linkState(candidate, interview) };
}

/** The recorder screen as published (Configure UI can restyle it), with this interview's own words and rule. */
async function sessionScreen(interview) {
  var published = await factory.stores().screens.published('interview_session');
  var doc = published ? published.document : require('../screens/interview_session/interview-session.screen.json');
  // Straight to storage (the recorder's uploadFrom) only when the interview
  // stores in S3 — a Google Drive interview keeps sending its pieces here.
  // var s3 = await interviews.storageTypeOf(interview) === 's3';
  // STRAIGHT TO DRIVE (2026-12-18, approved): S3 and both Google Drive
  // connections — @xeplr/factory 3.9.3 uploadLinkFunction makes a Drive link
  // too (@xeplr/actions drive-upload-link). Any other storage keeps the pieces.
  var s3 = interviews.STRAIGHT_STORAGE.indexOf(await interviews.storageTypeOf(interview)) !== -1;
  return Object.assign({}, doc, {
    nodes: doc.nodes.map(function(n) {
      if (n.type !== 'recorder') return n;
      var props = Object.assign({}, n.props);
      if (!s3) delete props.uploadFrom;
      if (interview.intro) props.intro = interview.intro;
      if (interview.onLeave === 'end' || interview.onLeave === 'log') props.onLeave = interview.onLeave;
      props.title = interview.name || props.title;
      return Object.assign({}, n, { props: props });
    })
  });
}

/**
 * BEFORE THE VIDEO: THE CANDIDATE'S DETAILS — xeplr's "candidate_profile_edit"
 * screen as published, when the interview asks for them ("Ask for the
 * candidate's details first", on unless switched off) and this PERSON has not
 * sent them yet (once per candidate: a later round goes straight to the
 * video). Saved through routes/candidateForm.js. null = straight to the video.
 */
async function detailsFor(session, interview) {
  if (interview.askDetails === false) return null;
  var sent = await factory.table('candidate_profiles').where({ candidateId: session.candidateId }).first('id');
  if (sent) return null;
  var published = await factory.stores().screens.published('candidate_profile_edit');
  return {
    screen: published ? published.document : require('../screens/candidate_profile/candidate-profile-edit.screen.json'),
    // What the form is filled in with ({params.name}, {params.email}).
    params: { name: session.name || '', email: session.email || '' }
  };
}

// FIRST VERSION (2026-12-23 morning, replaced the same day — an interview with Round
// type "Live on Google Meet"; the person: no interview to set, Next round asks directly):
// /**
//  * A LIVE INTERVIEW ON GOOGLE MEET (2026-12-23, approved): the interview's Round
//  * type is "Live on Google Meet" — no questions, no video. The link shows
//  * xeplr's "interview_slot_edit" screen as published: the candidate chooses the
//  * date and time, saved through routes/candidateForm.js (this link's gate),
//  * tied to this round by interview-slot.functions.js. Once chosen, the link
//  * says the time they chose.
//  */
// function isLive(interview) { return Boolean(interview && interview.roundType === 'meet'); }
// 
// async function slotFor(session) {
//   var published = await factory.stores().screens.published('interview_slot_edit');
//   return {
//     screen: published ? published.document : require('../screens/interview_slot/interview-slot-edit.screen.json'),
//     params: { name: session.name || '', email: session.email || '' }
//   };
// }
// 
// async function chosenFor(session) {
//   var slot = await factory.table('interview_slots').where({ inviteId: session.id }).orderBy('recordCreatedDate', 'desc').first('preferredAt');
//   return slot ? require('../interviews/calendarInvite').shownAt(slot.preferredAt) : '';
// }

/**
 * THE NEXT ROUND'S TIME (2026-12-23, approved): "Next round" on a round sends
 * a link of its own (interview_slots.token, the same /interview/<token>
 * address). It shows xeplr's "interview_slot_edit" screen as published, with
 * the slot's id as the record: the candidate chooses the date and time, saved
 * through routes/candidateForm.js (this link's gate) and checked by
 * interview-slot.functions.js. Once chosen, the link says the time chosen.
 */
async function slotSession(slot) {
  var invite = await factory.table('interview_invites').where({ id: slot.inviteId }).first('interviewId');
  var interview = invite ? await factory.table('interviews').where({ id: invite.interviewId }).first('name') : null;
  var out = { who: slot.name, interview: (interview && interview.name) || 'your next interview', live: true };
  var state = interviews.slotState(slot);
  if (state === 'done') return Object.assign(out, { chosen: require('../interviews/calendarInvite').shownAt(slot.preferredAt) });
  if (state !== 'open') throw refused(state);
  var published = await factory.stores().screens.published('interview_slot_edit');
  return Object.assign(out, { slot: {
    screen: published ? published.document : require('../screens/interview_slot/interview-slot-edit.screen.json'),
    params: { name: slot.name || '', email: slot.email || '' },
    record: { id: slot.id }
  } });
}

router.get('/:token', async function(req, res) {
  try {
    var slotLink = await interviews.slotByToken(req.params.token);
    if (slotLink) return res.json(await slotSession(slotLink));
    var s = await load(req);
    // if (isLive(s.interview)) {
    //   if (s.state === 'done') return res.json({ who: s.candidate.name, interview: s.interview.name, live: true, chosen: await chosenFor(s.candidate) });
    //   if (s.state !== 'open') throw refused(s.state);
    //   return res.json({ who: s.candidate.name, interview: s.interview.name, live: true, slot: await slotFor(s.candidate) });
    // }
    if (s.state !== 'open') throw refused(s.state);
    // var questions = await interviews.questionsOf(s.interview.id);
    var questions = await interviews.questionsOf(s.interview.id, s.candidate);   // + the candidate's extra questions (rollout)
    if (!questions.length) { var e = interviews.httpError(409, 'This interview has no questions yet. Contact the person who sent you the link.', 'NO_QUESTIONS'); e.fatal = true; throw e; }
    res.json({
      who: s.candidate.name,
      interview: s.interview.name,
      questions: questions,
      expiresAt: s.candidate.expiresAt,
      screen: await sessionScreen(s.interview),
      details: await detailsFor(s.candidate, s.interview)
    });
  } catch (err) { fail(res, err); }
});

router.post('/:token/start', async function(req, res) {
  try {
    var s = await load(req);
    // A live interview has no video to record (2026-12-23).
    // if (isLive(s.interview)) { var no = interviews.httpError(409, 'This interview is live on Google Meet — there is nothing to record here.', 'LIVE_INTERVIEW'); no.fatal = true; throw no; }
    if (s.state !== 'open') throw refused(s.state);
    await interviews.start(s.candidate, { mimeType: req.body && req.body.mimeType, userAgent: req.get('user-agent') });
    res.json({ ok: true });
  } catch (err) {
    if (err.code === 'ALREADY_STARTED') err.fatal = true;
    fail(res, err);
  }
});

router.put('/:token/chunk', express.raw({ type: function() { return true; }, limit: interviews.MAX_PIECE }), async function(req, res) {
  try {
    var s = await load(req);
    if (s.candidate.status !== 'started') throw refused(s.state === 'open' ? 'closed' : s.state);
    var out = await interviews.writePiece(s.candidate, Number(req.query.seq), req.body);
    res.json(out);
  } catch (err) {
    // Out of order or a second tab: this page cannot fix that by trying again.
    if (err.code === 'CONCURRENT' || err.code === 'NOT_RECORDING') err.fatal = true;
    fail(res, err);
  }
});

router.post('/:token/event', async function(req, res) {
  try {
    var s = await load(req);
    // Logged while recording, and the last few as it ends.
    if (s.candidate.status === 'invited') throw interviews.httpError(409, 'Not started yet.', 'NOT_STARTED');
    if (s.state === 'closed') throw refused('closed');
    if (await interviews.eventCount(s.candidate.id) >= interviews.MAX_EVENTS) return res.json({ ok: true, dropped: true });
    var b = req.body || {};
    var kind = String(b.kind || '');
    if (!/^[a-z][a-z-]{1,39}$/.test(kind)) throw interviews.httpError(400, 'kind must be a recorder event, e.g. "left-page".', 'BAD_KIND');
    var detail = b.detail && typeof b.detail === 'object' ? b.detail : null;
    if (detail && JSON.stringify(detail).length > 2000) detail = { truncated: true };
    await interviews.addEvent(s.candidate.id, kind, b.at, detail);
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.post('/:token/finish', async function(req, res) {
  try {
    var s = await load(req);
    var b = req.body || {};
    // await interviews.finish(s.candidate, { chunks: b.chunks, durationMs: b.durationMs, endedBy: b.endedBy });
    // The browser already sent the whole video to S3 (uploadFrom): { key, bytes }.
    var uploaded = b.uploaded && typeof b.uploaded === 'object' ? { key: String(b.uploaded.key || '').slice(0, 1024), bytes: Math.max(0, Math.round(Number(b.uploaded.bytes) || 0)) } : null;
    await interviews.finish(s.candidate, { chunks: b.chunks, durationMs: b.durationMs, endedBy: b.endedBy, uploaded: uploaded });
    res.json({ ok: true });
    // Straight to S3: only where it is is written down; nothing to send.
    if (uploaded) return void interviews.storedStraight(s.candidate.id, uploaded).catch(function() {});
    // After the answer: the candidate is done; sending to S3 / Drive is the
    // server's, however long it takes. Its outcome is on the candidate's page.
    setImmediate(function() { interviews.sendRecording(s.candidate.id).catch(function() {}); });
  } catch (err) {
    if (err.code === 'NOT_RECORDING') err.fatal = true;
    fail(res, err);
  }
});

module.exports = router;
