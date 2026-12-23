// VIDEO INTERVIEWS — what the screens cannot say: a candidate's private link,
// the recording arriving in pieces, the timeline, and sending the finished
// video to where the interview keeps its recordings (an S3 bucket or a Google
// Drive folder, picked per interview from Settings → Connections).
//
// The records are ordinary screens' tables — interviews, interview_questions,
// candidates (api/screens/*). This module is used by:
//   - routes/interviewSession.js — the public link a candidate opens;
//   - screens/candidate/candidate.functions.js — the candidate's page;
//   - screens/interview/interview.functions.js — the interview's checks.
//
// THE RECORDING. One continuous video per candidate (the recorder control in
// @xeplr/ui-factory), arriving as numbered pieces. Each piece is written AT
// ITS OFFSET (the bytes received so far), so a piece sent twice — its answer
// lost on the way back — overwrites itself instead of being appended twice.
// It is kept in this app's data folder (XEPLR_DATA_DIR) until the whole video
// is in storage, then the local copy is removed.
//
// SMALLER BEFORE IT IS STORED. A browser records 2–3 Mbit/s (about 1 GB an
// hour); before it goes to S3 or Drive it is re-encoded (@xeplr/actions
// video-compress: H.264 MP4, 720 lines, at most 700 kbit/s) — a person at a
// desk comes out 10–40× smaller and plays in every browser. One at a time
// (compressOne), so interviews ending together do not take the whole server.
// Done once: a retried upload sends the smaller copy already made. If it
// cannot be done (no ffmpeg, an unreadable file), the recording is stored as
// it was recorded, and the timeline says so — a recording is never lost to
// making it smaller.

var crypto = require('crypto');
var fs = require('fs');
var path = require('path');
var { generateId } = require('@xeplr/utils');
var { dataDir, getMtContext, getMtConfig, runWithMt } = require('@xeplr/db');
var actions = require('@xeplr/actions');

var TOKEN_RE = /^[a-f0-9]{48}$/;
/** Kinds the recorder logs that a reviewer should look at — counted on the candidate as Flags. */
var FLAG_KINDS = ['left-page', 'left-full-screen', 'second-screen', 'camera-lost', 'pieces-missing'];
/** The most timeline entries one candidate can write — a page stuck in a loop cannot fill the table. */
var MAX_EVENTS = 2000;
/** The largest piece accepted, in bytes. The recorder sends a few seconds at a time — far less. */
var MAX_PIECE = 25 * 1024 * 1024;

var _knex = null;
async function knex() {
  if (!_knex) _knex = await require('../db/setup');
  return _knex;
}

// ── the company the work runs in ─────────────────────────────────────────
//
// Every table here has mtId1… (the company, x-company-id). A query goes
// through scoped(), so it sees only the company the work runs in: the
// request's header for a recruiter, the candidate's own company for the
// candidate's link (the public routes run inside runIn(candidate)). The ONE
// unscoped read is candidateByToken: the token is how the company is found.

var MT = ['mtId1', 'mtId2', 'mtId3', 'mtId4'];

/**
 * A query narrowed to the company of the current work — @xeplr/factory's rule
 * (lib/tenancy.js): a level the app has but the work does not name matches
 * NOTHING, never everything. So a call with no company (a header left out, a
 * signed-in candidate who belongs to none) reads no row.
 */
function scoped(q) {
  var cfg = getMtConfig();
  if (!cfg.enabled) return q;
  var ctx = getMtContext();
  for (var level = 1; level <= cfg.levels; level++) {
    var m = 'mtId' + level;
    if (!ctx[m]) return q.whereRaw('1 = 0');
    q.where(m, ctx[m]);
  }
  return q;
}

/** The current work's company columns, for a row being inserted. */
function stamp(row) {
  var ctx = getMtContext();
  MT.forEach(function(m) { if (ctx[m]) row[m] = ctx[m]; });
  return row;
}

/** A candidate's company, as a tenant context. */
function mtOf(candidate) {
  var ctx = {};
  MT.forEach(function(m) { if (candidate && candidate[m]) ctx[m] = candidate[m]; });
  return ctx;
}

/** Run fn inside the candidate's company — files in its folder, queries on its rows. */
function runIn(candidate, fn) {
  return runWithMt(mtOf(candidate), fn);
}

function newToken() { return crypto.randomBytes(24).toString('hex'); }

function httpError(status, message, code) {
  var err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function extensionFor(mimeType) {
  return /mp4/.test(String(mimeType || '')) ? 'mp4' : 'webm';
}

/** A file or folder name from people's words: "Backend — round 1" → "backend-round-1". */
function slug(text) {
  return String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';
}

function addDays(days) {
  return new Date(Date.now() + Math.max(1, Number(days) || 7) * 86400000);
}

// ── reading ────────────────────────────────────────────────────────────
//
// ROUNDS (2026-12-15): a candidate can be sent an interview many times —
// round 1, round 2, again. Each send is an INVITE (screens/interview_invite,
// table interview_invites): its own link (token), status, recording, result.
// The candidate is the person (name, email, phone). Everything below that
// is about ONE link — the session, the recording, storage, the timeline —
// works on an invite, read as the invite with its candidate's name and email
// on top (asSession), so `x.id` is the INVITE's id and `x.candidateId` the
// person's. The candidate's own status / interview / result columns show the
// LATEST invite (touchCandidate), for the Candidates list.

/** An invite with its candidate's name, email and phone — what a session works on. */
function asSession(invite, person) {
  if (!invite) return null;
  return Object.assign({}, invite, { name: person ? person.name : '', email: person ? person.email : '', phone: person ? person.phone : '' });
}

/** One invite of this company, with its candidate (asSession), or null. */
async function inviteById(id) {
  if (!id) return null;
  var k = await knex();
  var invite = await scoped(k('interview_invites')).where({ id: id, isActive: true }).first();
  if (!invite) return null;
  var person = await scoped(k('candidates')).where({ id: invite.candidateId }).first('name', 'email', 'phone');
  return asSession(invite, person);
}

/** A candidate's invites, newest first. */
async function invitesOf(candidateId) {
  var k = await knex();
  return scoped(k('interview_invites')).where({ candidateId: candidateId, isActive: true }).orderBy('recordCreatedDate', 'desc');
}

/**
 * The candidate's own interview / status / recording / result columns follow
 * their LATEST invite — what the Candidates list shows. Never throws.
 */
async function touchCandidate(candidateId) {
  try {
    var k = await knex();
    var latest = await scoped(k('interview_invites')).where({ candidateId: candidateId, isActive: true }).orderBy('recordCreatedDate', 'desc').first();
    if (!latest) return;
    await scoped(k('candidates')).where({ id: candidateId }).update({
      interviewId: latest.interviewId, rolloutId: latest.rolloutId, status: latest.status, storageStatus: latest.storageStatus,
      result: latest.result || 'pending', recordModifiedDate: new Date()
    });
  } catch (err) {
    console.warn('[interviews] could not update candidate ' + candidateId + ' from its latest invite: ' + (err && err.message));
  }
}

/**
 * A NEW invite — a new round, or the same interview sent again: its own link,
 * nothing recorded yet. In the company of the current work (stamp). Returns it.
 */
async function createInvite(o) {
  var k = await knex();
  var now = new Date();
  var row = stamp({
    id: generateId(), candidateId: o.candidateId, interviewId: o.interviewId, rolloutId: o.rolloutId || null,
    additionalQuestions: o.additionalQuestions || null, token: newToken(), status: 'invited', expiresAt: o.expiresAt,
    startedAt: null, finishedAt: null, endedBy: null, durationSeconds: null, flags: 0, mimeType: null, chunks: 0, bytes: 0,
    recordingPath: null, storageStatus: 'none', storedAt: null, storageError: null, result: 'pending', feedback: null,
    isActive: true, recordCreatedDate: now, recordModifiedDate: now
  });
  await k('interview_invites').insert(row);
  await touchCandidate(o.candidateId);
  return row;
}

async function candidateById(id) {
  var k = await knex();
  return scoped(k('candidates')).where({ id: id, isActive: true }).first();
}

// async function candidateByToken(token) {
//   if (!TOKEN_RE.test(String(token || ''))) return null;
//   var k = await knex();
//   return k('candidates').where({ token: token, isActive: true }).first();   // unscoped: the token finds the company
// }
/** The INVITE a link names (asSession: with its candidate's name and email), or null. */
async function candidateByToken(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  var k = await knex();
  var invite = await k('interview_invites').where({ token: token, isActive: true }).first();   // unscoped: the token finds the company
  if (!invite) return null;
  var person = await k('candidates').where({ id: invite.candidateId, mtId1: invite.mtId1 }).first('name', 'email', 'phone');
  return asSession(invite, person);
}

/**
 * THE NEXT ROUND'S TIME (2026-12-23): "Next round" asks the candidate to choose
 * the date and time of a live interview on Google Meet — an interview_slots row
 * with its own link (token), for the round they were given Next round on. The
 * same link address as an interview (INTERVIEW_LINK_URL/<token>); the token
 * finds the company (unscoped, like candidateByToken). With the candidate's
 * name and email, and mtId1 for runIn.
 */
async function slotByToken(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  var k = await knex();
  var slot = await k('interview_slots').where({ token: token, isActive: true }).first();
  if (!slot) return null;
  var person = await k('candidates').where({ id: slot.candidateId, mtId1: slot.mtId1 }).first('name', 'email');
  return Object.assign({}, slot, { name: person ? person.name : '', email: person ? person.email : '' });
}

/** What a time link can do now: 'open' (choose), 'done' (chosen), 'expired'. */
function slotState(slot) {
  if (slot.preferredAt) return 'done';
  if (slot.expiresAt && new Date(slot.expiresAt).getTime() < Date.now()) return 'expired';
  return 'open';
}

async function interviewById(id) {
  if (!id) return null;
  var k = await knex();
  return scoped(k('interviews')).where({ id: id, isActive: true }).first();
}

// async function questionsOf(interviewId) {
//   var k = await knex();
//   var rows = await scoped(k('interview_questions')).where({ interviewId: interviewId, isActive: true }).orderBy([{ column: 'position' }, { column: 'recordCreatedDate' }]);
//   return rows.map(function(q) {
//     return { id: q.id, text: q.question, thinkSeconds: Number(q.thinkSeconds), answerSeconds: Number(q.answerSeconds) };
//   });
// }
// 2026-12-15 (Interview Rollout, approved by the user): after the interview's
// own questions come the candidate's extra questions — the rollout's "Extra
// questions", one per line, kept on the candidate (additionalQuestions) —
// with the timing of the interview's last question.
// ONE TIMER PER QUESTION (2026-12-15, the person's call): no time to think
// first. Each question has its own "Seconds for this question", else the
// interview's "Seconds per question" (50 when an interview from before has
// none); when it runs out the recorder moves to the next question by itself.
// The old think / answer columns stay in the table, unused.
var SECONDS_PER_QUESTION = 50;

function secondsOf(v, fallback) {
  var n = Math.round(Number(v));
  return Number.isFinite(n) && v !== null && v !== '' && n >= 10 ? Math.min(n, 600) : fallback;
}

async function questionsOf(interviewId, candidate) {
  var k = await knex();
  var interview = await scoped(k('interviews')).where({ id: interviewId }).first('secondsPerQuestion');
  var each = secondsOf(interview && interview.secondsPerQuestion, SECONDS_PER_QUESTION);
  var rows = await scoped(k('interview_questions')).where({ interviewId: interviewId, isActive: true }).orderBy([{ column: 'position' }, { column: 'recordCreatedDate' }]);
  var list = rows.map(function(q) {
    return { id: q.id, text: q.question, thinkSeconds: 0, answerSeconds: secondsOf(q.seconds, each) };
  });
  // After the interview's own questions, the candidate's extra ones (the
  // rollout's "Extra questions", one per line), on the interview's time.
  var extra = candidate && candidate.additionalQuestions ? String(candidate.additionalQuestions).split(/\r?\n/).map(function(t) { return t.trim(); }).filter(Boolean) : [];
  extra.forEach(function(text, i) {
    list.push({ id: 'extra-' + (i + 1), text: text, thinkSeconds: 0, answerSeconds: each });
  });
  return list;
}

/** What can happen with this link now: 'open' | 'started' | 'done' | 'expired' | 'closed'. */
function linkState(candidate, interview) {
  if (!interview || interview.status !== 'open') return 'closed';
  if (candidate.status === 'completed' || candidate.status === 'ended_early') return 'done';
  if (candidate.status === 'started') return 'started';
  if (candidate.expiresAt && new Date(candidate.expiresAt).getTime() < Date.now()) return 'expired';
  return 'open';
}

// ── the timeline ───────────────────────────────────────────────────────

// async function addEvent(candidateId, kind, atMs, detail) {
/** One timeline entry of an INVITE (its id); the candidate's id is kept beside it. */
async function addEvent(inviteId, kind, atMs, detail) {
  var k = await knex();
  var flag = FLAG_KINDS.indexOf(kind) !== -1;
  var invite = await scoped(k('interview_invites')).where({ id: inviteId }).first('candidateId');
  await k('interview_events').insert(stamp({
    id: generateId(),
    // candidateId: candidateId,
    candidateId: invite ? invite.candidateId : inviteId,
    inviteId: inviteId,
    kind: String(kind).slice(0, 40),
    atMs: Number.isFinite(Number(atMs)) ? Math.max(0, Math.round(Number(atMs))) : null,
    detail: detail === undefined || detail === null ? null : JSON.stringify(detail),
    flag: flag
  }));
  // if (flag) await scoped(k('candidates')).where({ id: candidateId }).increment('flags', 1);
  if (flag) await scoped(k('interview_invites')).where({ id: inviteId }).increment('flags', 1);
}

// async function eventsOf(candidateId) {
//   var k = await knex();
//   return scoped(k('interview_events')).where({ candidateId: candidateId }).orderBy('recordCreatedDate', 'desc').limit(MAX_EVENTS);
// }
/** An invite's timeline, newest first. */
async function eventsOf(inviteId) {
  var k = await knex();
  return scoped(k('interview_events')).where({ inviteId: inviteId }).orderBy('recordCreatedDate', 'desc').limit(MAX_EVENTS);
}

// async function eventCount(candidateId) {
//   var k = await knex();
//   var row = await scoped(k('interview_events')).where({ candidateId: candidateId }).count({ n: '*' }).first();
//   return Number(row && row.n) || 0;
// }
async function eventCount(inviteId) {
  var k = await knex();
  var row = await scoped(k('interview_events')).where({ inviteId: inviteId }).count({ n: '*' }).first();
  return Number(row && row.n) || 0;
}

// ── the recording, arriving ────────────────────────────────────────────

/**
 * The session starts: the link is used up (one attempt), the local file made
 * empty. Atomic — two tabs pressing Start at once: one wins, one is refused.
 */
async function start(candidate, o) {
  var k = await knex();
  var rel = path.join('interviews', candidate.id, 'recording.' + extensionFor(o.mimeType));
  var file = dataDir.resolve(rel, 'The recording');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // var n = await scoped(k('candidates'))
  var n = await scoped(k('interview_invites'))
    .where({ id: candidate.id, status: 'invited' })
    .update({
      status: 'started', startedAt: new Date(), finishedAt: null, endedBy: null, durationSeconds: null,
      mimeType: String(o.mimeType || '').slice(0, 80) || null, chunks: 0, bytes: 0, flags: 0,
      recordingPath: rel, storageStatus: 'none', storedAt: null, storageError: null, recordModifiedDate: new Date()
    });
  if (!n) throw httpError(409, 'This interview has already been started.', 'ALREADY_STARTED');
  fs.writeFileSync(file, Buffer.alloc(0));
  await addEvent(candidate.id, 'session-start', 0, { mimeType: o.mimeType || '', browser: String(o.userAgent || '').slice(0, 200) });
  await touchCandidate(candidate.candidateId);
}

/**
 * One piece. `seq` must be the next one (chunks so far); one already written
 * is answered as done (it was a retry); one ahead says which is expected.
 * Written at its offset, then counted — in that order, so a crash between the
 * two is mended by the retry writing the same bytes to the same place.
 */
async function writePiece(candidate, seq, body) {
  if (candidate.status !== 'started') throw httpError(409, 'This interview is not recording.', 'NOT_RECORDING');
  var expected = Number(candidate.chunks) || 0;
  if (!Number.isInteger(seq) || seq < 0) throw httpError(400, 'seq must be a whole number from 0.', 'BAD_SEQ');
  if (seq < expected) return { seq: seq, duplicate: true, next: expected };
  if (seq > expected) throw httpError(409, 'Piece ' + seq + ' arrived before piece ' + expected + '.', 'OUT_OF_ORDER');
  if (!Buffer.isBuffer(body) || !body.length) throw httpError(400, 'The piece is empty.', 'EMPTY_PIECE');
  var offset = Number(candidate.bytes) || 0;
  var file = dataDir.resolve(candidate.recordingPath, 'The recording');
  var fd = fs.openSync(file, 'r+');
  try {
    fs.writeSync(fd, body, 0, body.length, offset);
    fs.ftruncateSync(fd, offset + body.length);
  } finally {
    fs.closeSync(fd);
  }
  var k = await knex();
  // var n = await scoped(k('candidates')).where({ id: candidate.id, chunks: expected, status: 'started' })
  var n = await scoped(k('interview_invites')).where({ id: candidate.id, chunks: expected, status: 'started' })
    .update({ chunks: expected + 1, bytes: offset + body.length });
  if (!n) throw httpError(409, 'Another copy of this page is sending pieces.', 'CONCURRENT');
  return { seq: seq, next: expected + 1 };
}

/** The recorder is done: every piece is in. Then the video goes to storage, after the answer. */
async function finish(candidate, o) {
  if (candidate.status !== 'started') throw httpError(409, 'This interview is not recording.', 'NOT_RECORDING');
  var k = await knex();
  var endedBy = String(o.endedBy || 'completed').slice(0, 30);
  // var n = await scoped(k('candidates')).where({ id: candidate.id, status: 'started' }).update({
  var n = await scoped(k('interview_invites')).where({ id: candidate.id, status: 'started' }).update({
    status: endedBy === 'completed' ? 'completed' : 'ended_early',
    endedBy: endedBy,
    finishedAt: new Date(),
    durationSeconds: Math.round((Number(o.durationMs) || 0) / 1000),
    storageStatus: 'pending',
    recordModifiedDate: new Date()
  });
  if (!n) throw httpError(409, 'This interview is not recording.', 'NOT_RECORDING');
  var got = Number(candidate.chunks) || 0;
  // if (Number.isInteger(o.chunks) && o.chunks !== got) await addEvent(candidate.id, 'pieces-missing', o.durationMs, { sent: o.chunks, received: got });
  // await addEvent(candidate.id, 'session-end', o.durationMs, { endedBy: endedBy, pieces: got, bytes: Number(candidate.bytes) || 0 });
  // Straight to S3 (o.uploaded, see storedStraight): no piece came here, so none is missing.
  if (!o.uploaded && Number.isInteger(o.chunks) && o.chunks !== got) await addEvent(candidate.id, 'pieces-missing', o.durationMs, { sent: o.chunks, received: got });
  await addEvent(candidate.id, 'session-end', o.durationMs, { endedBy: endedBy, pieces: o.uploaded ? o.chunks : got, bytes: o.uploaded ? o.uploaded.bytes : Number(candidate.bytes) || 0 });
  await touchCandidate(candidate.candidateId);
}

// ── the recording, stored ──────────────────────────────────────────────

/** A copy made smaller: recording.small.mp4 beside the recording. */
var COMPRESSED_RE = /\.small\.mp4$/;

/** One compression at a time in this process, in the order asked. */
var compressing = Promise.resolve();
function compressOne(fn) {
  var turn = compressing.then(fn, fn);
  compressing = turn.catch(function() {});
  return turn;
}

/**
 * The recording made smaller, once. Resolves to the candidate as it now is
 * (recordingPath, mimeType, bytes of the copy) — or as it was, when there is
 * nothing to do or it could not be done (said in the timeline).
 */
async function compressed(candidate) {
  if (COMPRESSED_RE.test(candidate.recordingPath || '')) return candidate;
  var k = await knex();
  var rel = candidate.recordingPath;
  var output = rel.slice(0, rel.length - path.extname(rel).length) + '.small.mp4';
  var mt = getMtContext();
  var res = await compressOne(function() {
    // The queue's turn may come in another request's context: this one's.
    var go = function() {
      return actions.runAction(actions.builtins.videoCompress, { filePath: rel, output: output, quality: 'balanced', format: 'mp4', deleteSource: true });
    };
    return mt ? runWithMt(mt, go) : go();
  });
  if (res.status !== 'success') {
    var reason = String((res.error && res.error.message) || 'it could not be read').replace(/^video-compress:\s*/, '').slice(0, 500);
    await addEvent(candidate.id, 'compress-failed', null, { reason: reason });
    console.warn('[interviews] could not make the recording of candidate ' + candidate.id + ' smaller; storing it as recorded: ' + reason);
    return candidate;
  }
  var out = res.output;
  if (!out.compressed) return candidate;   // already small: stored as it is
  var changes = { recordingPath: out.filePath, mimeType: out.contentType, bytes: out.bytesAfter, recordModifiedDate: new Date() };
  // await scoped(k('candidates')).where({ id: candidate.id }).update(changes);
  // Rounds: the recording belongs to the invite (candidate.id is the invite's id).
  await scoped(k('interview_invites')).where({ id: candidate.id }).update(changes);
  await addEvent(candidate.id, 'compressed', null, { before: out.bytesBefore, after: out.bytesAfter, seconds: out.seconds });
  return Object.assign({}, candidate, changes);
}

/** Where one candidate's video goes in the interview's storage: <interview>/<candidate>-<id>.<ext>. */
function storedName(candidate, interview) {
  return slug(candidate.name) + '-' + candidate.id + '.' + extensionFor(candidate.mimeType);
}

/** A link a reviewer can open: the S3 console (needs a sign-in to that account), or Drive's own page. */
function s3ConsoleUrl(bucket, region, key) {
  return 'https://s3.console.aws.amazon.com/s3/object/' + encodeURIComponent(bucket) + '?region=' + encodeURIComponent(region || 'us-east-1') + '&prefix=' + encodeURIComponent(key);
}

/**
 * Send a finished recording to its interview's storage. Never throws: the
 * outcome is written on the candidate (storageStatus stored | failed, with
 * the reason) and in the timeline; "Send the recording again" retries.
 */
// async function sendRecording(candidateId) {
/** Send an INVITE's finished recording (its id) to its interview's storage. */
async function sendRecording(candidateId) {
  var k = await knex();
  // var candidate = await candidateById(candidateId);
  var candidate = await inviteById(candidateId);   // candidateId here is the INVITE's id
  if (!candidate || !candidate.recordingPath) return { ok: false, reason: 'No recording.' };
  // var claimed = await scoped(k('candidates')).where({ id: candidateId })
  var claimed = await scoped(k('interview_invites')).where({ id: candidateId }).whereIn('storageStatus', ['pending', 'failed']).update({ storageStatus: 'sending', storageError: null });
  if (!claimed) return { ok: false, reason: 'Already being sent, or already stored.' };
  try {
    var interview = await interviewById(candidate.interviewId);
    if (!interview || !interview.storageId) throw new Error('The interview says nowhere to store recordings — pick one in the interview\'s "Store recordings in".');
    var row = await scoped(k('connection_info')).where({ id: interview.storageId, isActive: true }).first('connectionType', 'label');
    if (!row) throw new Error('The connection "Store recordings in" names was removed. Pick another in the interview.');
    var login = await require('@xeplr/connections').resolveConnection(interview.storageId);
    if (!login) throw new Error('The connection could not be opened.');
    if (!fs.existsSync(dataDir.resolve(candidate.recordingPath, 'The recording'))) throw new Error('The local copy of the recording is missing.');
    candidate = await compressed(candidate);
    var file = dataDir.resolve(candidate.recordingPath, 'The recording');
    var name = storedName(candidate, interview);
    var contentType = /mp4/.test(candidate.mimeType || '') ? 'video/mp4' : 'video/webm';
    var where;

    if (row.connectionType === 's3') {
      var key = [String(login.prefix || '').replace(/^\/+|\/+$/g, ''), slug(interview.name), name].filter(Boolean).join('/');
      var res = await actions.runAction(actions.builtins.s3Upload, { connection: login, filePath: candidate.recordingPath, key: key, contentType: contentType });
      if (res.status !== 'success') throw new Error((res.error && res.error.message) || 'S3 refused the upload.');
      where = { text: 's3://' + login.bucket + '/' + key, href: s3ConsoleUrl(login.bucket, login.region, key) };
    } else if (row.connectionType === 'google_drive') {
      var sent = await actions.runAction(actions.builtins.driveUpload, { connection: login, filePath: candidate.recordingPath, name: slug(interview.name) + ' — ' + name, contentType: contentType });
      if (sent.status !== 'success') throw new Error((sent.error && sent.error.message) || 'Google Drive refused the upload.');
      var made = sent.output;
      where = { text: 'Google Drive: ' + (made.name || name), href: made.webViewLink || ('https://drive.google.com/file/d/' + made.id + '/view') };
    } else if (row.connectionType === 'google_drive_personal') {
      // Google Drive signed in as a person (googleDrivePersonal.js): into the
      // app's own folder in their My Drive. `gdrive:` + the file id, so the
      // candidate's page can play it (routes/recordings.js).
      // var put = await require('./googleDrivePersonal').upload(login, { filePath: candidate.recordingPath, name: slug(interview.name) + ' — ' + name, contentType: contentType });
      // where = { text: 'Google Drive: ' + (put.name || name), href: put.webViewLink || ('https://drive.google.com/file/d/' + put.id + '/view'), drive: put.id };
      // Now through @xeplr/actions, like s3-upload / drive-upload above: the
      // app's own action `drive-personal-upload` (functions/drive-personal-upload.js).
      // var got = await actions.runAction('drive-personal-upload', { connection: login, filePath: candidate.recordingPath, name: slug(interview.name) + ' — ' + name, contentType: contentType });
      // Now xeplr's own built-in (@xeplr/actions builtins.drivePersonalUpload),
      // like s3Upload / driveUpload above. Its default folder is "Uploads", so
      // the connection's empty folder name keeps meaning "Hirix Recordings".
      var got = await actions.runAction(actions.builtins.drivePersonalUpload, { connection: Object.assign({}, login, { folderName: String(login.folderName || '').trim() || 'Hirix Recordings' }), filePath: candidate.recordingPath, name: slug(interview.name) + ' — ' + name, contentType: contentType });
      if (got.status !== 'success') throw new Error((got.error && got.error.message) || 'Google Drive refused the upload.');
      var put = got.output;
      where = { text: 'Google Drive: ' + (put.name || name), href: put.webViewLink || ('https://drive.google.com/file/d/' + put.id + '/view'), drive: put.id };
    } else {
      throw new Error('"' + row.label + '" is a ' + row.connectionType + ' connection — recordings go to an S3 bucket or a Google Drive folder.');
    }

    // await scoped(k('candidates')).where({ id: candidateId }).update({ storageStatus: 'stored', storedAt: JSON.stringify(where), storageError: null, recordModifiedDate: new Date() });
    await scoped(k('interview_invites')).where({ id: candidateId }).update({ storageStatus: 'stored', storedAt: JSON.stringify(where), storageError: null, recordModifiedDate: new Date() });
    await addEvent(candidateId, 'stored', null, { where: where.text, connection: row.label });
    await touchCandidate(candidate.candidateId);
    // Stored: the local copy has done its job (the data folder is not an archive).
    try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
    return { ok: true, where: where };
  } catch (err) {
    var reason = String((err && err.message) || err).slice(0, 1000);
    // await scoped(k('candidates')).where({ id: candidateId }).update({ storageStatus: 'failed', storageError: reason, recordModifiedDate: new Date() });
    await scoped(k('interview_invites')).where({ id: candidateId }).update({ storageStatus: 'failed', storageError: reason, recordModifiedDate: new Date() });
    await addEvent(candidateId, 'store-failed', null, { reason: reason });
    await touchCandidate(candidate.candidateId);
    console.warn('[interviews] could not store the recording of candidate ' + candidateId + ': ' + reason);
    return { ok: false, reason: reason };
  }
}

/**
 * STRAIGHT TO S3 (2026-12-16, approved by the user): the candidate's browser
 * sent the whole video to the interview's S3 bucket with a signed link
 * (@xeplr/factory uploadLinkFunction, registered in functions/index.js as
 * interviewUploadLink) — nothing came through this server, so this only
 * writes down where it is, at the same key sendRecording would have used,
 * and removes the empty local file start() made. No fallback: a video S3
 * refused is not sent anywhere else (the user's choice).
 */
// STRAIGHT TO DRIVE (2026-12-18, approved): the storages whose recorder sends
// the whole video itself (routes/interviewSession.js sessionScreen).
var STRAIGHT_STORAGE = ['s3', 'google_drive', 'google_drive_personal'];

async function storedStraight(inviteId, uploaded) {
  var k = await knex();
  var candidate = await inviteById(inviteId);
  if (!candidate) return { ok: false, reason: 'No such invite.' };
  try {
    var interview = await interviewById(candidate.interviewId);
    var login = interview && interview.storageId ? await require('@xeplr/connections').resolveConnection(interview.storageId) : null;
    // if (!login || !login.bucket) throw new Error('The S3 connection the video was sent to could not be opened.');
    // var key = [String(login.prefix || '').replace(/^\/+|\/+$/g, ''), slug(interview.name), storedName(candidate, interview)].filter(Boolean).join('/');
    // var where = { text: 's3://' + login.bucket + '/' + key, href: s3ConsoleUrl(login.bucket, login.region, key) };
    // STRAIGHT TO DRIVE (2026-12-18): a Drive interview's video went to Drive.
    // Google is asked for the file (xeplr's driveUploadLink.fileNamed), by the
    // name the link used ("<interview> — <name>", uploadLinkFunction's folder +
    // fileName, the same name sendRecording gives it); the browser's word is
    // not taken for it. A "Sign in with Google" one keeps its file id
    // (where.drive) so the candidate's page plays it, as sendRecording does.
    var where;
    if (login && !login.bucket && (login.key || login.clientId || login.refreshToken)) {
      var driveName = slug(interview.name) + ' — ' + storedName(candidate, interview);
      var file = await actions.builtins.driveUploadLink.fileNamed(login, driveName);
      if (!file) throw new Error('The video did not reach Google Drive ("' + driveName + '" is not in the folder).');
      where = { text: 'Google Drive: ' + (file.name || driveName), href: file.webViewLink || ('https://drive.google.com/file/d/' + file.id + '/view') };
      if (!login.key) where.drive = file.id;
      if (file.bytes != null) uploaded = Object.assign({}, uploaded, { bytes: file.bytes });
    } else {
      if (!login || !login.bucket) throw new Error('The S3 connection the video was sent to could not be opened.');
      var key = [String(login.prefix || '').replace(/^\/+|\/+$/g, ''), slug(interview.name), storedName(candidate, interview)].filter(Boolean).join('/');
      where = { text: 's3://' + login.bucket + '/' + key, href: s3ConsoleUrl(login.bucket, login.region, key) };
    }
    await scoped(k('interview_invites')).where({ id: inviteId }).update({ storageStatus: 'stored', storedAt: JSON.stringify(where), storageError: null, bytes: Number(uploaded && uploaded.bytes) || 0, recordModifiedDate: new Date() });
    await addEvent(inviteId, 'stored', null, { where: where.text, straight: true });
    await touchCandidate(candidate.candidateId);
    if (candidate.recordingPath) { try { fs.unlinkSync(dataDir.resolve(candidate.recordingPath, 'The recording')); } catch (_) { /* already gone */ } }
    return { ok: true, where: where };
  } catch (err) {
    var reason = String((err && err.message) || err).slice(0, 1000);
    await scoped(k('interview_invites')).where({ id: inviteId }).update({ storageStatus: 'failed', storageError: reason, recordModifiedDate: new Date() });
    await addEvent(inviteId, 'store-failed', null, { reason: reason });
    await touchCandidate(candidate.candidateId);
    return { ok: false, reason: reason };
  }
}

/** The kind of connection an interview stores recordings in ('s3', 'google_drive', …), or null. */
async function storageTypeOf(interview) {
  if (!interview || !interview.storageId) return null;
  var k = await knex();
  var row = await scoped(k('connection_info')).where({ id: interview.storageId, isActive: true }).first('connectionType');
  return row ? row.connectionType : null;
}

/**
 * ONCE, after the interview_invites table exists (bin/www, after publishing):
 * every candidate who had a link before rounds existed gets it as their first
 * invite — the same id, so the recording's folder, the timeline and play
 * addresses keep working. Idempotent: an invite already there is left alone.
 * Across companies on purpose (a boot step, no request).
 */
async function moveLinksToInvites() {
  var k = await knex();
  var cols = ['interviewId', 'rolloutId', 'additionalQuestions', 'status', 'storageStatus', 'token', 'expiresAt', 'startedAt', 'finishedAt',
    'endedBy', 'durationSeconds', 'flags', 'mimeType', 'chunks', 'bytes', 'recordingPath', 'storedAt', 'storageError', 'result', 'feedback']
    .concat(MT).concat(['isActive', 'recordCreatedDate', 'recordModifiedDate']);
  var quoted = cols.map(function(c) { return '"' + c + '"'; }).join(', ');
  var r = await k.raw('INSERT INTO "interview_invites" ("id", "candidateId", ' + quoted + ') ' +
    'SELECT c."id", c."id", ' + cols.map(function(c) { return 'c."' + c + '"'; }).join(', ') + ' FROM "candidates" c ' +
    'WHERE c."token" IS NOT NULL AND c."interviewId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "interview_invites" i WHERE i."id" = c."id")');
  return r.rowCount || 0;
}

/** storedAt as saved: { text, href }, or null. */
function storedWhere(candidate) {
  if (!candidate || !candidate.storedAt) return null;
  try { return JSON.parse(candidate.storedAt); } catch (_) { return { text: candidate.storedAt }; }
}

/** The link a candidate opens: INTERVIEW_LINK_URL (https://<domain>/interview, env.required.js) + /<token>. */
function linkFor(candidate) {
  return String(process.env.INTERVIEW_LINK_URL).replace(/\/+$/, '') + '/' + candidate.token;
}

// ── interviews left open ───────────────────────────────────────────────
//
// 2026-12-16 (approved by the user): a tab closed in the middle of an
// interview never sends "finish", so the round stayed "Giving it now" for
// ever — no result could be given and the video never went to storage. The
// app's clock is @xeplr/jobs (CLAUDE.md: never a timer of our own): a system
// job runs END_OVERDUE_ACTION every minute (workflow.js keeps it, like the
// workflow engine's own "workflow-due"). A round still "started" once its
// questions' time plus OVERDUE_GRACE_SECONDS has passed ends as "ended early"
// (endedBy "page-closed"), through finish() like any other ending, and the
// part of the video that arrived goes to storage. The grace leaves time for
// pieces still on their way after a dropped connection.
var OVERDUE_GRACE_SECONDS = 10 * 60;
var PIECE_SECONDS = 5;   // the recorder's chunkSeconds (interview-session.screen.json)
var END_OVERDUE_ACTION = 'interview-end-overdue';

/**
 * End every round left open past its time. Reads all companies' "started"
 * rounds (a system job has no company of its own — the same exception as the
 * candidate's link), then works on each INSIDE its own company (runIn).
 * Answers in counts only: a system job's runs are listed to every company.
 */
async function endOverdue() {
  var k = await knex();
  var open = await k('interview_invites').where({ status: 'started', isActive: true }).whereNotNull('startedAt')
    .select('id', 'mtId1', 'mtId2', 'mtId3', 'mtId4');
  var ended = 0;
  var failed = 0;
  for (var i = 0; i < open.length; i++) {
    try {
      var done = await runIn(open[i], async function(row) {
        var invite = await inviteById(row.id);
        if (!invite || invite.status !== 'started') return false;
        var questions = await questionsOf(invite.interviewId, invite);
        var seconds = questions.reduce(function(sum, q) { return sum + (Number(q.thinkSeconds) || 0) + (Number(q.answerSeconds) || 0); }, 0);
        var startedMs = new Date(invite.startedAt).getTime();
        if (Date.now() < startedMs + (seconds + OVERDUE_GRACE_SECONDS) * 1000) return false;
        var pieces = Number(invite.chunks) || 0;
        await finish(invite, { endedBy: 'page-closed', durationMs: Math.min(pieces * PIECE_SECONDS * 1000, Date.now() - startedMs) });
        if (pieces > 0) {
          await sendRecording(invite.id);
        } else {
          // Nothing was recorded: there is no video to send.
          await scoped(k('interview_invites')).where({ id: invite.id }).update({ storageStatus: 'none', recordModifiedDate: new Date() });
          await touchCandidate(invite.candidateId);
        }
        return true;
      }.bind(null, open[i]));
      if (done) ended++;
    } catch (err) {
      failed++;
      console.warn('[interviews] could not end an interview left open: ' + (err && err.message));
    }
  }
  return { checked: open.length, ended: ended, failed: failed };
}

/** The @xeplr/actions action the system job runs (workflow.js registers it with @xeplr/jobs). */
var endOverdueAction = {
  name: END_OVERDUE_ACTION,
  description: 'Every minute: interviews whose page was closed before the end are ended once their time is over, and the video that arrived is stored.',
  inputSchema: [],
  execute: function() { return endOverdue(); }
};

/** The system job, as @xeplr/jobs' keepSchedule takes it (with { system: true }). */
var END_OVERDUE_JOB = {
  id: 'interview-end-overdue',
  name: 'Interviews: end the ones left open',
  description: 'Every minute: an interview whose page was closed before the end is ended once its time is over, and the video that arrived is stored. A system job — it cannot be changed.',
  actionName: END_OVERDUE_ACTION,
  inputs: {},
  cron: '* * * * *'
};

module.exports = {
  endOverdue: endOverdue,
  endOverdueAction: endOverdueAction,
  END_OVERDUE_JOB: END_OVERDUE_JOB,
  TOKEN_RE: TOKEN_RE,
  FLAG_KINDS: FLAG_KINDS,
  MAX_EVENTS: MAX_EVENTS,
  MAX_PIECE: MAX_PIECE,
  newToken: newToken,
  addDays: addDays,
  slug: slug,
  httpError: httpError,
  candidateById: candidateById,
  candidateByToken: candidateByToken,
  inviteById: inviteById,
  invitesOf: invitesOf,
  touchCandidate: touchCandidate,
  createInvite: createInvite,
  moveLinksToInvites: moveLinksToInvites,
  interviewById: interviewById,
  questionsOf: questionsOf,
  linkState: linkState,
  slotByToken: slotByToken,
  slotState: slotState,
  addEvent: addEvent,
  eventsOf: eventsOf,
  eventCount: eventCount,
  start: start,
  writePiece: writePiece,
  finish: finish,
  sendRecording: sendRecording,
  storedStraight: storedStraight,
  STRAIGHT_STORAGE: STRAIGHT_STORAGE,
  storageTypeOf: storageTypeOf,
  storedName: storedName,
  scoped: scoped,
  mtOf: mtOf,
  runIn: runIn,
  storedWhere: storedWhere,
  linkFor: linkFor
};
