// Email templates, end to end on a real Postgres (the Mac's own, no password;
// skipped, out loud, without one): the store made and migrated as bin/www
// does, with this app's migrations-email/ (the interview invitation every
// company starts from); the routes as app.js mounts them
// (routes/emailTemplates.js) over HTTP; and the invitation rendered the way
// an interview rollout sends it. Its own database, dropped after.
var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var os = require('node:os');
var path = require('node:path');
var crypto = require('node:crypto');
var express = require('express');
var knexLib = require('knex');

var DB = 'hirix_email_test_' + process.pid;
var admin, server, base, email, skip = null;

before(async function() {
  admin = knexLib({ client: 'pg', connection: { database: 'postgres' } });
  try { await admin.raw('SELECT 1'); } catch (err) { skip = 'no Postgres available (' + err.message + ')'; return; }
  await admin.raw('DROP DATABASE IF EXISTS ??', [DB]);
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  // What setup writes (setup.schema.js): this app's own templates folder.
  process.env.XEPLR_EMAIL_MIGRATIONS = path.join(__dirname, '..', 'migrations-email');
  var login = await require('@xeplr/utils/isomorphic/crypto').encrypt(JSON.stringify({ host: 'localhost', port: 5432, user: os.userInfo().username, password: '' }), process.env.ENCRYPTION_KEY);
  require('@xeplr/db').registerMTs(require('../tenancy').slots);   // this app's tenancy (x-company-id), as db/setup.js
  email = require('@xeplr/email');
  var log = console.log; console.log = function() {};
  try { await email.initTemplates({ connection: login, name: DB }); } finally { console.log = log; }

  // As app.js mounts it: the member gate (here: the caller's permissions, as
  // the sign-in service would give a Recruiter), then routes/emailTemplates.js.
  var app = express();
  app.use(express.json());
  app.use(require('@xeplr/db').mtMiddleware());
  var given = function(req, res, next) {
    req.access = { apis: String(req.headers['x-test-apis'] || '').split('|').filter(Boolean) };
    next();
  };
  var mounted = require('../routes/emailTemplates')(given);
  app.use('/api/email', mounted.router);
  await new Promise(function(r) { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port + '/api/email';
});

after(async function() {
  if (server) server.close();
  if (!skip) {
    await require('@xeplr/email/lib/db').close();
    await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [DB]);
  }
  if (admin) await admin.destroy();
});

var RECRUITER = 'List email templates|Save an email template|Remove an email template|Preview an email template';
function call(method, p, company, body, apis) {
  var h = { 'content-type': 'application/json', 'x-test-apis': apis === undefined ? RECRUITER : apis };
  if (company) h['x-company-id'] = company;
  return fetch(base + p, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined });
}
var VALUES = { name: 'Asha', companyName: 'Acme', link: 'https://hire.example.com/interview/abc123', validUntil: '17 December 2026', message: '' };

test('the invitation every company starts from is there after migrating, and renders as a rollout sends it', async function(t) {
  if (skip) return t.skip(skip);
  var mail = await email.renderTemplate('Interview invitation', VALUES, { mtId1: 'acme', strict: false });
  assert.equal(mail.subject, 'Your interview with Acme');
  assert.match(mail.html, /href="https:\/\/hire\.example\.com\/interview\/abc123"/);
  assert.match(mail.html, /Acme Hiring Team/);
  assert.match(mail.html, /17 December 2026/);
  assert.doesNotMatch(mail.html, /Xeplr|\{\{/, 'no other company\'s name, no value left unfilled');
});

test('a company changes it in the designer: its own copy; every other company keeps the default', async function(t) {
  if (skip) return t.skip(skip);
  var opened = (await (await call('GET', '/email-templates/Interview%20invitation', 'acme')).json()).dataArray[0];
  assert.equal(opened.mtId1, '*', 'no copy yet: the default opens');
  var doc = Object.assign({}, opened.document, { subject: 'Acme would like to meet you, {{name}}' });
  var res = await call('POST', '/email-templates/save', 'acme', { id: opened.id, name: 'Interview invitation', document: doc });
  var body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.copied, true);
  assert.equal((await email.renderTemplate('Interview invitation', VALUES, { mtId1: 'acme', strict: false })).subject, 'Acme would like to meet you, Asha');
  assert.equal((await email.renderTemplate('Interview invitation', VALUES, { mtId1: 'globex', strict: false })).subject, 'Your interview with Acme', 'globex still gets the default (its own company name filled in)');
  var list = (await (await call('GET', '/email-templates', 'globex')).json()).dataArray;
  // assert.deepEqual(list.map(function(x) { return x.subject; }), ['Your interview with {{companyName}}']);
  // The "Rejection" email (migrations-email/hirix_email_0002_rejection.sql) is a default too.
  // assert.deepEqual(list.map(function(x) { return x.subject; }).sort(), ['Your application with {{companyName}}', 'Your interview with {{companyName}}']);
  // The "Interview reminder" email (hirix_email_0003_reminder.sql) is a default too.
  // assert.deepEqual(list.map(function(x) { return x.subject; }).sort(), ['Reminder: your interview with {{companyName}}', 'Your application with {{companyName}}', 'Your interview with {{companyName}}']);
  // The "Office interview" email (hirix_email_0004_office_interview.sql) is a default too.
  // assert.deepEqual(list.map(function(x) { return x.subject; }).sort(), ['In-person interview with {{companyName}}', 'Reminder: your interview with {{companyName}}', 'Your application with {{companyName}}', 'Your interview with {{companyName}}']);
  // "Choose interview slot" and "Google Meet interview" (hirix_email_0005, 0006: a live interview) are defaults too.
  assert.deepEqual(list.map(function(x) { return x.subject; }).sort(), ['Congratulations — choose a time for your next interview with {{companyName}}', 'In-person interview with {{companyName}}', 'Reminder: your interview with {{companyName}}', 'Your application with {{companyName}}', 'Your interview with {{companyName}}', 'Your interview with {{companyName}} — {{date}}, {{time}}']);
});

test('no company chosen, or no permission: refused before any template is read', async function(t) {
  if (skip) return t.skip(skip);
  assert.equal((await call('GET', '/email-templates', null)).status, 400, 'no company: never the shared defaults');
  assert.equal((await call('POST', '/email-templates/save', null, { name: 'Interview invitation', subject: 'x' })).status, 400);
  assert.equal((await call('GET', '/email-templates', 'acme', null, '')).status, 403, 'a Candidate (no rows) gets nothing');
  assert.equal((await call('POST', '/email-templates/save', 'acme', { name: 'Interview invitation', subject: 'x' }, 'List email templates')).status, 403, 'view only cannot save');
});

test('the catalog app.js registers is @xeplr/email\'s, and the auth rows map it to the Recruiter', async function() {
  var fs = require('node:fs');
  assert.equal(require('../routes/emailTemplates')(function(q, s, n) { n(); }).catalog, require('@xeplr/email').templatesCatalog);
  var sql = fs.readFileSync(path.join(__dirname, '..', 'migrations-auth', '0020_email_templates.sql'), 'utf8');
  assert.match(sql, /'emails:view', 'emails:edit'/);
  assert.match(sql, /r\.name = 'Recruiter'/);
  assert.match(sql, /m\.name = 'Email templates'/);
  var setup = require('../setup.schema.js');
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'setup.schema.js'), 'utf8').indexOf('./node_modules/@xeplr/email/migrations-auth,./migrations-auth') !== -1, 'the permission files include @xeplr/email\'s, before the app\'s own');
  assert.ok(setup);
});
