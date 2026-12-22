// WATCHING A CANDIDATE'S RECORDING — inside the app, on the candidate's page.
//
// Two routers, because a <video> tag cannot send the app's sign-in token:
//
//   /api/recordings/:id/watch   SIGNED IN (memberGate + its own permission,
//                               "Watch an interview recording",
//                               migrations-auth/0010). Checks the candidate is
//                               this company's, then answers a SHORT-LIVED play
//                               address (signed with AUTH_JWT_SECRET) and the
//                               moments to jump to (each question, each answer).
//
//   /api/recording-play/:token  PUBLIC (app.js publicPaths): the signed address
//                               IS the key — it names one candidate, its
//                               company and when it stops working. Streams the
//                               video with Range support, so the player can
//                               seek: from the local copy while it is still
//                               here, else from the interview's S3 bucket
//                               through its saved connection. The S3 keys never
//                               reach the browser.
//
// Google Drive recordings are not streamed yet: the answer says so and links
// to Drive.

var crypto = require('crypto');
var fs = require('fs');
var express = require('express');
var { requireApi } = require('@xeplr/base-apis');
var { dataDir } = require('@xeplr/db');
var interviews = require('../interviews');

/** How long a play address works: long enough to watch a long interview, seeking included. */
var PLAY_TTL_MS = 4 * 60 * 60 * 1000;

function secret() { return String(process.env.AUTH_JWT_SECRET || ''); }

function sign(payload) {
  var body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  var mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return body + '.' + mac;
}

/** The payload of a play address, or null when it was not made here or has run out. */
function verify(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 2 || !secret()) return null;
  var mac = crypto.createHmac('sha256', secret()).update(parts[0]).digest('base64url');
  var a = Buffer.from(mac); var b = Buffer.from(parts[1]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    var p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return p && p.c && p.exp > Date.now() ? p : null;
  } catch (_) { return null; }
}

/** "s3://bucket/key" → { bucket, key }. */
function s3Location(where) {
  var m = /^s3:\/\/([^/]+)\/(.+)$/.exec(String((where && where.text) || ''));
  return m ? { bucket: m[1], key: m[2] } : null;
}

function videoType(candidate) {
  return /mp4/.test(String(candidate.mimeType || '')) ? 'video/mp4' : 'video/webm';
}

/** The local copy, when it is still in the data folder (before it reached storage). */
function localFile(candidate) {
  if (!candidate.recordingPath) return null;
  try {
    var file = dataDir.resolve(candidate.recordingPath, 'The recording');
    return fs.existsSync(file) ? file : null;
  } catch (_) { return null; }
}

/** Each question and each answer, as moments in the video (from the timeline). */
async function momentsOf(candidate) {
  var events = (await interviews.eventsOf(candidate.id)).slice().reverse();
  // var questions = await interviews.questionsOf(candidate.interviewId);
  var questions = await interviews.questionsOf(candidate.interviewId, candidate);   // + extra questions (rollout)
  var textOf = {};
  questions.forEach(function(q) { textOf[q.id] = q.text || q.question; });
  var out = [];
  events.forEach(function(e) {
    var d = e.detail || {};
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { d = {}; } }
    var n = Number(d.index) + 1;
    if (e.kind === 'question') out.push({ kind: 'question', number: n, text: textOf[d.id] || '', atMs: Number(e.atMs) || 0 });
    if (e.kind === 'answering') out.push({ kind: 'answer', number: n, atMs: Number(e.atMs) || 0 });
  });
  return out;
}

// ── signed in: the play address ──────────────────────────────────────────

var watch = express.Router();

watch.get('/:id/watch', requireApi('Watch an interview recording'), async function(req, res) {
  try {
    // var candidate = await interviews.candidateById(req.params.id);   // this company's only
    // ROUNDS: an invite's id, or a candidate's (then their latest invite).
    var candidate = await interviews.inviteById(req.params.id);   // this company's only
    if (!candidate) { var latest = (await interviews.invitesOf(req.params.id))[0]; candidate = latest ? await interviews.inviteById(latest.id) : null; }
    if (!candidate) return res.status(404).json({ error: 'No such candidate.' });
    var where = interviews.storedWhere(candidate);
    var hasLocal = !!localFile(candidate);
    var s3 = s3Location(where);
    // if (!hasLocal && !s3) {
    // + a Google Drive recording saved by a "sign in with Google" connection (where.drive: its file id)
    var drive = where && where.drive;
    if (!hasLocal && !s3 && !drive) {
      if (where && where.href) return res.json({ status: 'elsewhere', message: 'This recording is in Google Drive. Open it there.', href: where.href });
      return res.json({ status: 'none', message: candidate.recordingPath ? 'The recording is not available yet.' : 'No recording yet: the candidate has not taken the interview.' });
    }
    var token = sign({ c: candidate.id, m: interviews.mtOf(candidate), exp: Date.now() + PLAY_TTL_MS });
    res.json({
      status: 'ready',
      url: '/api/recording-play/' + token,
      type: videoType(candidate),
      lengthSeconds: Number(candidate.durationSeconds) || null,
      moments: await momentsOf(candidate)
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Could not open the recording.' });
  }
});

/** What base-apis registers with the sign-in service (one route, one permission). */
var watchCatalog = {
  source: 'hirix',
  groups: ['recordings:view'],
  routes: [{ method: 'GET', path: '/:id/watch', group: 'recordings:view', label: 'Watch an interview recording' }]
};

// ── public: the video itself, behind the signed address ─────────────────

var play = express.Router();

play.get('/:token', function(req, res) {
  var p = verify(req.params.token);
  if (!p) return res.status(403).json({ error: 'This play link has expired. Reload the page.' });
  interviews.runIn(p.m || {}, async function() {
    try {
      // var candidate = await interviews.candidateById(p.c);
      var candidate = await interviews.inviteById(p.c);   // the play address names an invite
      if (!candidate) return res.status(404).json({ error: 'No such recording.' });
      var type = videoType(candidate);
      var range = req.headers.range;

      var file = localFile(candidate);
      if (file) return sendLocal(res, file, type, range);

      var stored = interviews.storedWhere(candidate);
      var s3 = s3Location(stored);
      // if (!s3) return res.status(404).json({ error: 'No recording to play.' });
      var interview = await interviews.interviewById(candidate.interviewId);
      // A Google Drive recording a person's sign-in saved (googleDrivePersonal.js).
      if (!s3 && stored && stored.drive) {
        var dlogin = interview && interview.storageId ? await require('@xeplr/connections').resolveConnection(interview.storageId) : null;
        if (!dlogin || !dlogin.refreshToken) return res.status(409).json({ error: 'The Google Drive this recording is in is no longer connected.' });
        return sendDrive(res, dlogin, stored.drive, type, range);
      }
      if (!s3) return res.status(404).json({ error: 'No recording to play.' });
      var login = interview && interview.storageId ? await require('@xeplr/connections').resolveConnection(interview.storageId) : null;
      if (!login || login.bucket !== s3.bucket) return res.status(409).json({ error: 'The storage this recording is in is no longer connected.' });
      await sendS3(res, login, s3, type, range);
    } catch (err) {
      if (!res.headersSent) res.status(err.status || 500).json({ error: err.message || 'Could not play the recording.' });
      else res.destroy();
    }
  });
});

function sendLocal(res, file, type, range) {
  var size = fs.statSync(file).size;
  var r = parseRange(range, size);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, no-store');
  if (r) {
    res.status(206);
    res.setHeader('Content-Range', 'bytes ' + r.start + '-' + r.end + '/' + size);
    res.setHeader('Content-Length', r.end - r.start + 1);
    return fs.createReadStream(file, { start: r.start, end: r.end }).pipe(res);
  }
  res.setHeader('Content-Length', size);
  fs.createReadStream(file).pipe(res);
}

async function sendS3(res, login, s3, type, range) {
  var { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
  var client = new S3Client({ region: login.region, credentials: { accessKeyId: login.accessKeyId, secretAccessKey: login.secretAccessKey } });
  var cmd = { Bucket: s3.bucket, Key: s3.key };
  if (range && /^bytes=\d*-\d*$/.test(range)) cmd.Range = range;
  var out = await client.send(new GetObjectCommand(cmd));
  res.status(out.ContentRange ? 206 : 200);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, no-store');
  if (out.ContentLength != null) res.setHeader('Content-Length', out.ContentLength);
  if (out.ContentRange) res.setHeader('Content-Range', out.ContentRange);
  out.Body.on('error', function() { res.destroy(); });
  out.Body.pipe(res);
}

async function sendDrive(res, login, fileId, type, range) {
  var { Readable } = require('stream');
  var got = await require('../interviews/googleDrivePersonal').download(login, fileId, range);
  res.status(got.status === 206 ? 206 : 200);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, no-store');
  var len = got.headers.get('content-length'); if (len) res.setHeader('Content-Length', len);
  var cr = got.headers.get('content-range'); if (cr) res.setHeader('Content-Range', cr);
  var body = Readable.fromWeb(got.body);
  body.on('error', function() { res.destroy(); });
  body.pipe(res);
}

/** "bytes=start-end" → { start, end } inside the file, or null for the whole file. */
function parseRange(range, size) {
  var m = /^bytes=(\d*)-(\d*)$/.exec(String(range || ''));
  if (!m || (!m[1] && !m[2])) return null;
  var start, end;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  return start <= end && start < size ? { start: start, end: end } : null;
}

/**
 * A candidate's recording as a details panel's VIDEO section (@xeplr/ui-factory
 * 1.37.2, kind "video"): the same signed, short-lived play address /watch
 * answers, and each question as a mark to jump to. Null when there is nothing
 * to play here (no recording yet, or it is in Google Drive by link only).
 * Called from a recordDetails function, which already checked the caller sees
 * this company's candidate.
 */
async function videoSection(candidate, title) {
  var where = interviews.storedWhere(candidate);
  if (!localFile(candidate) && !s3Location(where) && !(where && where.drive)) return null;
  var token = sign({ c: candidate.id, m: interviews.mtOf(candidate), exp: Date.now() + PLAY_TTL_MS });
  var marks = (await momentsOf(candidate))
    .filter(function(m) { return m.kind === 'question'; })
    .map(function(m) {
      // The question's first line, without a number someone typed in front of it.
      var line = String(m.text || '').split('\n')[0].replace(/^\s*\d+[.)]\s*/, '').trim();
      return { at: Math.max(0, m.atMs) / 1000, label: 'Question ' + m.number + (line ? ': ' + (line.length > 60 ? line.slice(0, 57) + '…' : line) : '') };
    });
  return { kind: 'video', title: title || 'Interview video', src: '/api/recording-play/' + token, type: videoType(candidate), marks: marks };
}

// module.exports = { watch: watch, watchCatalog: watchCatalog, play: play };
// module.exports = { watch: watch, watchCatalog: watchCatalog, play: play, videoSection: videoSection };

// ── A CANDIDATE'S RESUME, opened from the rollout's Results tab (2026-12-22) ──
// A new tab cannot send the sign-in token either, so like a recording the
// address is signed and short-lived: made by rolloutCandidates (signed in,
// this company's rows) for the stored path of the details form's file, and
// served inline here, so a PDF opens in the browser at once.
// /api/resume-file/:token is PUBLIC (app.js publicPaths): the address is the key.
function resumeLink(stored, mt) {
  if (!stored) return '';
  return '/api/resume-file/' + sign({ c: 'resume', f: String(stored), m: mt || {}, exp: Date.now() + PLAY_TTL_MS });
}

var resume = express.Router();
var INLINE = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

resume.get('/:token', function(req, res) {
  var p = verify(req.params.token);
  if (!p || p.c !== 'resume' || !p.f) return res.status(403).send('This resume link has expired. Reload the page and open it again.');
  interviews.runIn(p.m || {}, async function() {
    try {
      // xeplr's own file store: the path is resolved inside this company's folder only.
      var file = await require('@xeplr/factory').stores().files.download(p.f);
      var ext = require('path').extname(file.name || file.path).toLowerCase();
      // ?download=1 ("Download resume"): saved, not shown.
      // if (INLINE[ext] && !req.query.download) {
      // Only Open resume (2026-12-22): a PDF or picture is always shown.
      if (INLINE[ext]) {
        res.setHeader('Content-Type', INLINE[ext]);
        res.setHeader('Content-Disposition', 'inline; filename="' + String(file.name || 'resume' + ext).replace(/[^\w.\- ]/g, '_') + '"');
        return fs.createReadStream(file.path).pipe(res);
      }
      res.download(file.path, file.name);   // a .doc / .docx: the browser cannot show it, so it downloads
    } catch (err) {
      res.status(err.status || 500).send(err.status === 404 ? 'This resume file is no longer there.' : 'Could not open the resume.');
    }
  });
});

module.exports = { watch: watch, watchCatalog: watchCatalog, play: play, videoSection: videoSection, resume: resume, resumeLink: resumeLink };
