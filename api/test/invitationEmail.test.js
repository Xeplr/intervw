// WHICH EMAIL AN INTERVIEW SENDS, end to end on a real Postgres (the Mac's
// own, no password; skipped, out loud, without one) and a real SMTP
// conversation on this machine: this app's migrations and screens published
// into a scratch database, its email store in another, @xeplr/factory's own
// routes over HTTP (as app.js mounts them, here without the sign-in gate).
// Holds the app to:
//   - the interview's "Invitation email" offers this company's templates;
//   - "Make a copy…" on a template makes a new one of this company's;
//   - a rollout sends the interview's email, else "Interview invitation";
//   - an email an interview still sends cannot be removed; one that is gone
//     stops a rollout before anyone is sent anything.
var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var net = require('node:net');
var os = require('node:os');
var path = require('node:path');
var crypto = require('node:crypto');
var express = require('express');
var knexLib = require('knex');

var DB = 'hirix_api_mail_test_' + process.pid;
var MAIL_DB = 'hirix_email_mail_test_' + process.pid;
var COMPANY = 'cotestmail000000000001';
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

test('an interview offers this company\'s emails; "Make a copy…" makes another; the rollout sends the one picked', async function(t) {
  if (skip) return t.skip(skip);
  var offered = await call('GET', '/fields/interview_edit/invitationEmail/options');
  assert.equal(offered.status, 200, JSON.stringify(offered.body));
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Interview invitation']);
  // The "Rejection" email (migrations-email/hirix_email_0002_rejection.sql) is a default too.
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Interview invitation', 'Rejection']);
  // The "Interview reminder" email (hirix_email_0003_reminder.sql) is a default too.
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Interview invitation', 'Interview reminder', 'Rejection']);
  // The "Office interview" email (hirix_email_0004_office_interview.sql) is a default too.
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Interview invitation', 'Interview reminder', 'Office interview', 'Rejection']);
  // "Choose interview slot" and "Google Meet interview" (hirix_email_0005, 0006: a live interview) are defaults too.
  assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Choose interview slot', 'Google Meet interview', 'Interview invitation', 'Interview reminder', 'Office interview', 'Rejection']);

  var rows = await call('GET', '/rows/email_template_list');
  var invitation = rows.body.dataArray[0].rows.find(function(r) { return r.name === 'Interview invitation'; });
  var copy = await call('POST', '/buttons/email_template_list/copyEmail', { id: invitation.id, values: { newName: '  Campus   invite ' } });
  assert.equal(copy.status, 200, JSON.stringify(copy.body));
  assert.match(copy.body.dataArray[0].message, /"Campus invite" is made/);
  var again = await call('POST', '/buttons/email_template_list/copyEmail', { id: invitation.id, values: { newName: 'Campus invite' } });
  assert.equal(again.status, 422, 'a name already there');

  // The company changes what the copy says (as the designer saves it).
  var store = await require('@xeplr/email').initTemplates();
  var own = await store.get('Campus invite', COMPANY);
  assert.equal(own.mtId1, COMPANY, 'the copy is this company\'s');
  await store.save({ id: own.id, name: own.name, document: Object.assign({}, own.document, { subject: 'Campus drive at {{companyName}}' }) });
  offered = await call('GET', '/fields/interview_edit/invitationEmail/options');
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Campus invite', 'Interview invitation']);
  // The "Rejection" email (migrations-email/hirix_email_0002_rejection.sql) is a default too.
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Campus invite', 'Interview invitation', 'Rejection']);
  // The "Interview reminder" email (hirix_email_0003_reminder.sql) is a default too.
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Campus invite', 'Interview invitation', 'Interview reminder', 'Rejection']);
  // The "Office interview" email (hirix_email_0004_office_interview.sql) is a default too.
  // assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Campus invite', 'Interview invitation', 'Interview reminder', 'Office interview', 'Rejection']);
  // "Choose interview slot" and "Google Meet interview" (hirix_email_0005, 0006: a live interview) are defaults too.
  assert.deepEqual(offered.body.dataArray.map(function(o) { return o.name; }), ['Campus invite', 'Choose interview slot', 'Google Meet interview', 'Interview invitation', 'Interview reminder', 'Office interview', 'Rejection']);

  var picked = await anInterview('Campus invite');
  var before = smtp.messages.length;
  var sent = await rollout(picked);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  await new Promise(function(r) { setTimeout(r, 300); });
  assert.equal(subjectOf(smtp.messages[before]), 'Campus drive at Acme', 'the interview\'s email, filled in');

  var plain = await anInterview(null);
  before = smtp.messages.length;
  assert.equal((await rollout(plain)).status, 200);
  await new Promise(function(r) { setTimeout(r, 300); });
  assert.equal(subjectOf(smtp.messages[before]), 'Your interview with Acme', 'none picked: Interview invitation');
});

test('an email an interview still sends is kept; one that is gone stops the rollout before anything is sent', async function(t) {
  if (skip) return t.skip(skip);
  var rows = (await call('GET', '/rows/email_template_list')).body.dataArray[0].rows;
  var campus = rows.find(function(r) { return r.name === 'Campus invite'; });
  var dflt = rows.find(function(r) { return r.name === 'Interview invitation'; });
  assert.equal(campus.whose, 'own');
  var refused = await call('POST', '/buttons/email_template_list/removeEmail', { id: campus.id });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.match(refused.body.message, /is the invitation of/);
  var noDefault = await call('POST', '/buttons/email_template_list/removeEmail', { id: dflt.id });
  assert.notEqual(noDefault.status, 200, 'the default everyone starts from is not removed (its Remove is not offered)');

  await k('interviews').where({ invitationEmail: 'Campus invite' }).update({ invitationEmail: null });
  var removed = await call('POST', '/buttons/email_template_list/removeEmail', { id: campus.id });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));

  var orphan = await anInterview('Campus invite');
  var before = smtp.messages.length;
  var stopped = await rollout(orphan);
  assert.equal(stopped.status, 422);
  assert.match(stopped.body.message, /no longer exists/);
  assert.equal(smtp.messages.length, before, 'nothing was sent');
});

test('a rollout stays open: more candidates later (ticked or typed), nobody twice; Remind re-sends to those not started', async function(t) {
  if (skip) return t.skip(skip);
  var x = await anInterview(null);
  var first = await rollout(x);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  var r = first.body.dataArray[0];
  var later = stamp({ id: id('ca'), name: 'Ravi Kumar', email: 'ravi@example.com', status: 'invited' });
  await k('candidates').insert(later);

  var offered = await call('GET', '/buttons/interview_rollout_view/addCandidates/options?id=' + r.id + '&field=candidateIds');
  assert.equal(offered.status, 200, JSON.stringify(offered.body));
  var offeredIds = offered.body.dataArray.map(function(o) { return o.id; });
  assert.ok(offeredIds.indexOf(later.id) !== -1, 'a candidate not in it is offered');
  assert.ok(offeredIds.indexOf(x.person.id) === -1, 'one already in it is not');

  var before = smtp.messages.length;
  var added = await call('POST', '/buttons/interview_rollout_view/addCandidates', { id: r.id, values: {
    candidateIds: [later.id],
    newPeople: [{ name: 'Meera Shah', email: 'Meera@Example.com' }, { name: '', email: '' }]
  } });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.match(added.body.dataArray[0].message, /Sent to 2 more candidates/);
  await new Promise(function(res) { setTimeout(res, 300); });
  var to = smtp.messages.slice(before).map(function(m) { return (/^To: (.*)$/m.exec(m) || [])[1]; }).sort();
  assert.deepEqual(to, ['meera@example.com', 'ravi@example.com'], 'only the new ones were sent to');
  var meera = await k('candidates').where({ email: 'meera@example.com', mtId1: COMPANY }).first();
  assert.ok(meera, 'a typed-in person becomes a candidate of this company');
  var row = await k('interview_rollouts').where({ id: r.id }).first();
  assert.deepEqual(String(row.candidateIds).split(',').sort(), [x.person.id, later.id, meera.id].sort(), 'one rollout holds them all');
  assert.equal(Number(row.sentCount), 3);
  assert.equal(await k('interview_invites').where({ rolloutId: r.id }).count({ n: '*' }).first().then(function(c) { return Number(c.n); }), 3);

  var again = await call('POST', '/buttons/interview_rollout_view/addCandidates', { id: r.id, values: { candidateIds: [later.id], newPeople: [{ name: 'Meera', email: 'meera@example.com' }] } });
  assert.ok(again.status === 400 || again.status === 422, 'one ticked who is in it already is not offered, so refused: ' + again.status);
  var onlyTyped = await call('POST', '/buttons/interview_rollout_view/addCandidates', { id: r.id, values: { newPeople: [{ name: 'Meera', email: 'meera@example.com' }] } });
  assert.equal(onlyTyped.status, 422, 'typed in again, already in it: refused by the function');
  assert.equal(await k('interview_invites').where({ rolloutId: r.id }).count({ n: '*' }).first().then(function(c) { return Number(c.n); }), 3, 'nobody got a second link');

  // One has started; one's link has expired; Remind goes to the rest only.
  await k('interview_invites').where({ rolloutId: r.id, candidateId: x.person.id }).update({ status: 'completed' });
  await k('interview_invites').where({ rolloutId: r.id, candidateId: later.id }).update({ expiresAt: new Date(Date.now() - 60000) });
  before = smtp.messages.length;
  var reminded = await call('POST', '/buttons/interview_rollout_view/remind', { id: r.id, note: 'Only two days left!' });
  assert.equal(reminded.status, 200, JSON.stringify(reminded.body));
  assert.match(reminded.body.dataArray[0].message, /Reminded 1 candidate\. 1 with an expired link were left out/);
  await new Promise(function(res) { setTimeout(res, 300); });
  var sentNow = smtp.messages.slice(before);
  assert.equal(sentNow.length, 1);
  assert.match(sentNow[0], /^To: meera@example\.com$/m);
  var meeraInvite = await k('interview_invites').where({ rolloutId: r.id, candidateId: meera.id }).first();
  assert.ok(sentNow[0].replace(/=\r?\n/g, '').indexOf(meeraInvite.token) !== -1, 'her same link, not a new one');
});
