// NEXT ROUND = A LIVE INTERVIEW ON GOOGLE MEET (2026-12-23), end to end on a real
// Postgres (skipped, out loud, without one) and a real SMTP conversation on this
// machine: this app's migrations and screens published into a scratch database,
// its email store in another, @xeplr/factory's own routes and the candidate's
// link routes over HTTP (as app.js mounts them, here without the sign-in gate).
// Holds the app to:
//   - Next round sends the "Choose interview slot" email at once, once, with a
//     time link of its own — no interview to set, no new round;
//   - the time link shows the interview_slot form; a time in the past, a second
//     time, a save from the interview link are refused; the link's round stays;
//   - Send Google Meet invite only once a time is chosen, a https:// link only;
//     the email carries invite.ics for exactly that time (IST → UTC).
// Runs with the clock on UTC, like the live server: Postgres hands a typed
// time back as a Date in the server's own zone, and on 2026-12-23 that showed
// 1:30 PM as 7:00 PM there while every test here (India time) passed.
process.env.TZ = 'UTC';
var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var net = require('node:net');
var os = require('node:os');
var path = require('node:path');
var crypto = require('node:crypto');
var express = require('express');
var knexLib = require('knex');

var DB = 'hirix_api_slot_test_' + process.pid;
var MAIL_DB = 'hirix_email_slot_test_' + process.pid;
var COMPANY = 'cotestslot000000000001';
var admin, server, base, k, smtp, skip = null;

// An SMTP server that keeps each message whole.
function smtpServer() {
  var messages = [];
  return new Promise(function(resolve) {
    var srv = net.createServer(function(socket) {
      var inData = false, buf = '';
      socket.write('220 test ESMTP\r\n');
      socket.on('data', function(chunk) {
        buf += String(chunk);
        var i;
        while ((i = buf.indexOf('\r\n')) !== -1) {
          var line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (inData) { if (line === '.') { inData = false; socket.write('250 queued\r\n'); } else messages[messages.length - 1] += line + '\n'; continue; }
          if (/^(EHLO|HELO)/i.test(line)) socket.write('250-test\r\n250 OK\r\n');
          else if (/^DATA/i.test(line)) { inData = true; messages.push(''); socket.write('354 go on\r\n'); }
          else if (/^QUIT/i.test(line)) { socket.write('221 bye\r\n'); socket.end(); }
          else socket.write('250 OK\r\n');
        }
      });
    });
    srv.listen(0, '127.0.0.1', function() { resolve({ server: srv, messages: messages }); });
  });
}
function subjectOf(msg) {
  var m = /^Subject: (.*)$/m.exec(msg || '');
  if (!m) return null;
  return m[1].replace(/=\?UTF-8\?Q\?(.*?)\?=/gi, function(_, q) { return decodeURIComponent(q.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/g, '%$1')); }).replace(/\s+/g, ' ').trim();
}

before(async function() {
  admin = knexLib({ client: 'pg', connection: { database: 'postgres' } });
  try { await admin.raw('SELECT 1'); } catch (err) { skip = 'no Postgres available (' + err.message + ')'; return; }
  await admin.raw('DROP DATABASE IF EXISTS ??', [DB]);
  await admin.raw('CREATE DATABASE ??', [DB]);
  smtp = await smtpServer();
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.HIRIX_CONNECTION = await require('@xeplr/utils/isomorphic/crypto').encrypt(JSON.stringify({ host: 'localhost', port: 5432, user: os.userInfo().username, password: '' }), process.env.ENCRYPTION_KEY);
  process.env.DB_API = DB;
  process.env.XEPLR_DATA_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hirix-mail-')));
  process.env.INTERVIEW_LINK_URL = 'https://hire.example.com/interview';
  process.env.XEPLR_EMAIL_MIGRATIONS = path.join(__dirname, '..', 'migrations-email');
  Object.assign(process.env, { EMAIL_PROVIDER: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false', SMTP_IGNORE_TLS: 'true', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'hiring@example.com' });

  var db = require('@xeplr/db');
  db.registerApplication('hirix');
  await db.resolveConfig('api', process.env.HIRIX_CONNECTION);
  var factory = require('@xeplr/factory');
  var log = console.log; console.log = function() {};
  try {
    await db.sqlMigrator.up({ db: DB, dir: factory.migrationsDir, extDir: [require('@xeplr/connections').migrationsDir, path.join(__dirname, '..', 'migrations')], connectionName: 'api' });
    await require('@xeplr/email').initTemplates({ connection: process.env.HIRIX_CONNECTION, name: MAIL_DB });
    k = await require('../db/setup');
    require('../functions');
    var screens = require('../screens');
    await factory.init({ knex: k, models: screens.models });
    var published = await factory.publishScreens(screens.documents);
    assert.deepEqual(published.refused || [], [], 'every screen of this app publishes');
  } finally { console.log = log; }

  var app = express();
  app.use(express.json());
  app.use(db.mtMiddleware());
  app.use('/api/interview-session', require('../routes/interviewSession'));
  app.use('/api/interview-form', require('../routes/candidateForm'));
  app.use(function(req, res, next) { req.user = { id: 'recruiter1', name: 'Rhea' }; next(); });
  app.use('/api', factory.router());
  await new Promise(function(r) { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port + '/api/factory';

  var now = new Date();
  await k('companies').insert({ id: COMPANY, name: 'Acme', isActive: true, mtId1: '*', recordCreatedDate: now, recordModifiedDate: now });
});

after(async function() {
  if (server) server.close();
  if (smtp) smtp.server.close();
  if (k) await k.destroy();
  if (!skip) {
    await require('@xeplr/email/lib/db').close();
    await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [DB]);
    await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [MAIL_DB]);
  }
  if (admin) await admin.destroy();
});

async function call(method, p, body) {
  var res = await fetch(base + p, { method: method, headers: { 'content-type': 'application/json', 'x-company-id': COMPANY }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
var n = 0;
function id(prefix) { n++; return (prefix + '0000000000000000000000').slice(0, 22 - String(n).length) + n; }
var stamp = function(row) { return Object.assign({ isActive: true, mtId1: COMPANY, recordCreatedDate: new Date(), recordModifiedDate: new Date() }, row); };

async function anInterview(invitationEmail) {
  var iv = stamp({ id: id('iv'), name: 'Interview ' + n, status: 'open', linkDays: 7, onLeave: 'log', secondsPerQuestion: 50, askDetails: true, invitationEmail: invitationEmail || null });
  await k('interviews').insert(iv);
  await k('interview_questions').insert(stamp({ id: id('q'), interviewId: iv.id, position: 1, question: 'Why us?', thinkSeconds: 0, answerSeconds: 50 }));
  var person = stamp({ id: id('ca'), name: 'Asha Verma', email: 'asha' + n + '@example.com', status: 'invited' });
  await k('candidates').insert(person);
  return { interview: iv, person: person };
}
async function rollout(x) {
  return call('POST', '/records/interview_rollout_edit/save', { values: { interviewId: x.interview.id, candidateIds: [x.person.id], message: 'See you soon.' } });
}


async function raw(method, url, body) {
  var res = await fetch(base.replace('/api/factory', '') + url, { method: method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(function() { return {}; }) };
}
function plain(m) { return String(m || '').replace(/=\r?\n/g, '').replace(/=3D/g, '=').replace(/=20/g, ' '); }
function icsOf(m) {
  var at = m.search(/text\/calendar/i);
  if (at === -1) return null;
  var part = m.slice(at);
  var body = part.split(/\n\n|\r\n\r\n/)[1] || '';
  body = body.split(/\n--/)[0].replace(/\s+/g, '');
  return Buffer.from(body, 'base64').toString('utf8');
}

test('Next round: the choose-time email at once (no interview to set), the candidate chooses, the Meet invite goes with a calendar invite', async function(t) {
  if (skip) return t.skip(skip);
  var one = await anInterview(null);
  var r = (await rollout(one)).body.dataArray[0];
  var inv = await k('interview_invites').where({ rolloutId: r.id }).first();
  await k('interview_invites').where({ id: inv.id }).update({ status: 'completed' });

  // Meet button before Next round: not offered (slotStatus empty).
  var early = await call('POST', '/buttons/interview_invite_view/sendMeetInvite', { id: inv.id, values: { meetLink: 'https://meet.google.com/abc-defg-hij' } });
  assert.notEqual(early.status, 200);

  // Next round → "Choose interview slot" email at once, with a time link.
  var before = smtp.messages.length;
  var nx = await call('POST', '/buttons/interview_invite_view/result_next_round', { id: inv.id, values: {} });
  assert.equal(nx.status, 200);
  await new Promise(function(r2) { setTimeout(r2, 300); });
  var slotRow = await k('interview_slots').where({ inviteId: inv.id }).first();
  assert.ok(slotRow && slotRow.token, 'a time link');
  assert.equal(await k('interview_invites').where({ rolloutId: r.id }).count({ n: '*' }).first().then(function(x) { return Number(x.n); }), 1, 'no new interview round');
  var m1raw = smtp.messages.slice(before)[0];
  var m1 = plain(m1raw);
  assert.match(subjectOf(m1raw), /choose a time/i);
  assert.ok(m1.indexOf(slotRow.token) !== -1);
  assert.equal((await k('interview_invites').where({ id: inv.id }).first()).slotStatus, 'asked');
  var rows0 = await call('GET', '/rows/interview_rollout_view?node=results&id=' + r.id);

  // Next round pressed again: nothing sent twice.
  before = smtp.messages.length;
  var nx2 = await call('POST', '/buttons/interview_invite_view/result_on_hold', { id: inv.id, values: {} });
  var nx3 = await call('POST', '/buttons/interview_invite_view/result_next_round', { id: inv.id, values: {} });
  await new Promise(function(r2) { setTimeout(r2, 300); });
  assert.equal(smtp.messages.length, before, 'no second email');

  // The candidate's time link: the slot form, not questions.
  var s1 = await raw('GET', '/api/interview-session/' + slotRow.token);
  assert.equal(s1.body.slot.screen.id, 'interview_slot_edit');
  var save = function(token, body) { return raw('POST', '/api/interview-form/' + token + '/factory/records/interview_slot_edit/save', body); };
  var past = await save(slotRow.token, { id: slotRow.id, values: { preferredAt: '2020-01-01T10:00' } });
  assert.notEqual(past.status, 200);
  var asNew = await save(slotRow.token, { values: { preferredAt: '2027-01-05T11:00' } });
  assert.notEqual(asNew.status, 200);
  var viaInvite = await save(inv.token, { id: slotRow.id, values: { preferredAt: '2027-01-05T11:00' } });
  assert.notEqual(viaInvite.status, 200);
  var ok = await save(slotRow.token, { id: slotRow.id, values: { preferredAt: '2027-01-05T11:00', note: 'Free after 4 PM too', token: 'f'.repeat(48), inviteId: 'x' } });
  assert.equal(ok.status, 200);
  var kept = await k('interview_slots').where({ id: slotRow.id }).first();
  assert.equal(kept.token, slotRow.token, 'the token stays'); assert.equal(kept.inviteId, inv.id, 'the round stays');
  var again = await save(slotRow.token, { id: slotRow.id, values: { preferredAt: '2027-01-06T11:00' } });
  assert.notEqual(again.status, 200);
  var s2 = await raw('GET', '/api/interview-session/' + slotRow.token);
  assert.equal(s2.body.chosen, 'Tuesday, 5 January 2027, 11:00 AM IST');
  assert.equal((await k('interview_invites').where({ id: inv.id }).first()).slotStatus, 'chosen');

  var det = await call('GET', '/details/interview_invite_view?node=details&id=' + inv.id);
  var dd = det.body.dataArray ? det.body.dataArray[0] : det.body;
  var rowsOut = [].concat.apply([], dd.sections.map(function(x) { return x.rows || []; })).map(function(x) { return x.label + ': ' + x.text; });
  assert.ok(rowsOut.indexOf('Time they chose: Tuesday, 5 January 2027, 11:00 AM IST') !== -1);

  var bad = await call('POST', '/buttons/interview_invite_view/sendMeetInvite', { id: inv.id, values: { meetLink: 'meet.google.com/abc' } });
  assert.notEqual(bad.status, 200);
  before = smtp.messages.length;
  var sent = await call('POST', '/buttons/interview_invite_view/sendMeetInvite', { id: inv.id, values: { meetLink: 'https://meet.google.com/abc-defg-hij' } });
  assert.equal(sent.status, 200);
  await new Promise(function(r2) { setTimeout(r2, 300); });
  var m2raw = smtp.messages.slice(before)[0];
  var m2 = plain(m2raw);
  var ics = icsOf(m2raw).replace(/\r\n /g, '');
  assert.match(ics, /DTSTART:20270105T053000Z/);
  assert.match(ics, /DTEND:20270105T060000Z/);
  assert.match(ics, /METHOD:REQUEST/);
  assert.match(ics, /ATTENDEE;CN=Asha Verma.*mailto:asha\d+@example\.com/);
  var after = await k('interview_invites').where({ id: inv.id }).first();
  assert.equal(after.slotStatus, 'sent'); assert.equal(after.status, 'completed', 'the round stays finished');
  var rows = await call('GET', '/rows/interview_rollout_view?node=results&id=' + r.id);
  var texts = (rows.body.dataArray ? rows.body.dataArray[0] : rows.body).rows.map(function(x) { return x.resultText; });
  assert.deepEqual(texts, ['Next round · Meet invite sent']);
});
