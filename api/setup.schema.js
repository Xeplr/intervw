/**
 * EVERY SETTING THIS APP NEEDS, AND HOW EACH ONE GETS A VALUE (@xeplr/setup).
 *
 * So that a deploy never fails because of a setting:
 *   - what can be generated (ENCRYPTION_KEY, AUTH_JWT_SECRET, the first Super
 *     Admin's password) or worked out (the encrypted database logins, the
 *     links in emails, AUTH_URL) is written into the env file by the app;
 *   - what only a person knows (the database server and password, the
 *     database names, the data folder, the Super Admin's email) is asked ONCE
 *     on the app's own setup page — http://<api>/setup, behind the one-time
 *     code in api/SETUP_CODE — when it is missing (bin/www);
 *   - a feature whose settings are missing is OFF, the app runs:
 *       email   SMTP_* (when EMAIL_PROVIDER is smtp) — without it nobody but
 *               the Super Admin can get in (no invites, resets, activations).
 *
 * After setup the same schema is the Super Admin's App settings page
 * (routes/appSettings.js, @xeplr/ui-setup in the UI).
 *
 * The lists come from env.required.js — every library's own requiredEnv —
 * so a requirement a library adds shows up here with nothing to re-type.
 *
 *   config(apiDir, env) → { schema, envFile, codeFile, title }
 */
var fs = require('fs');
var path = require('path');
var setup = require('@xeplr/setup');

// The ONE database login, encrypted into each of these (`xeplr encrypt`
// writes the same two).
var CONNECTIONS = ['HIRIX_CONNECTION', 'AUTH_DB_CONNECTION_INFO_ENCRYPTED'];
var DATABASES = ['DB_API', 'AUTH_DB_NAME', 'DB_WORKFLOW', 'DB_JOBS', 'EMAIL_DB_NAME'];
var SMTP = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];

function notExample(v) { return /@example\.(com|org)$/.test(v) ? 'still the example address' : null; }

/** A wrong value here would stop the sign-in service (@xeplr/auth signInSteps), so it is refused before it is saved. */
function loginMethods(v) {
  var bad = v.split(',').map(function(m) { return m.trim().toLowerCase(); })
    .filter(function(m) { return ['password', 'email_otp'].indexOf(m) === -1; });
  return bad.length ? 'only password and email_otp, with a comma between them' : null;
}
function mailProvider(v) {
  return ['smtp', 'brevo', 'aws', 'azure'].indexOf(v.trim().toLowerCase()) === -1 ? 'one of smtp, brevo, aws, azure' : null;
}

/** https://SERVER_NAME — the address people open. */
function publicUrl(v) { return 'https://' + v.SERVER_NAME; }

/** The database login, encrypted with this install's key; one encryption for both settings. */
function encryptedLogin(encrypt) {
  var made = {};
  return function(v) {
    var login = JSON.stringify([v.DB_HOST, v.DB_PORT, v.DB_USER, v.DB_PASSWORD, v.ENCRYPTION_KEY]);
    if (!made[login]) made[login] = encrypt(JSON.stringify({
      host: v.DB_HOST,
      port: parseInt(v.DB_PORT || '5432', 10),
      user: v.DB_USER || 'postgres',
      password: v.DB_PASSWORD || ''
    }), v.ENCRYPTION_KEY);
    return made[login];
  };
}

function about(encrypt, decrypt) {
  var a = {
    ENCRYPTION_KEY: { kind: 'generated', generate: 'hex', secret: true, label: 'Encryption key',
      locked: 'Encrypts the stored database logins: a new key would make every one of them unreadable.' },
    AUTH_JWT_SECRET: { kind: 'generated', generate: 'hex', secret: true, label: 'Sign-in token secret',
      locked: 'Signs every sign-in: made once and kept.' },
    // CHOSEN on the setup page, next to the email — so whoever sets the app up
    // signs in straight after, with nothing to read off the server. (Kept in
    // the env file like every setting: mistyped, it can be read there.)
    AUTH_SUPER_ADMIN_PASSWORD: { secret: true, label: 'Super Admin password',
      help: 'The first sign-in, with the email above. At least 10 characters — change it after the first login.',
      validate: function(v) { return v.length < 10 ? 'at least 10 characters' : null; },
      locked: 'Used once, to make the first Super Admin. Change the password from the account menu instead.' },

    DB_HOST: { input: true, label: 'Database server', help: 'The Postgres server every database of this app lives on, e.g. 127.0.0.1.' },
    DB_PORT: { input: true, optional: true, label: 'Database port', help: 'Empty means 5432.' },
    DB_USER: { input: true, optional: true, label: 'Database user', help: 'Empty means postgres. It must be allowed to create databases.' },
    DB_PASSWORD: { input: true, secret: true, optional: true, label: 'Database password', help: 'Encrypted into the app\'s connections; the plain text is not kept.' },

    SERVER_NAME: { input: true, label: 'Domain', help: 'The address people open, e.g. app.yourcompany.com — the links in emails are built from it.' },
    AUTH_ACTIVATION_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/auth/activate'; }, label: 'Activation link' },
    AUTH_INVITE_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/auth/accept-invite'; }, label: 'Invite link' },
    AUTH_RESET_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/auth/reset-password'; }, label: 'Password reset link' },
    // A candidate's video-interview link is this + /<token> (api/interviews).
    INTERVIEW_LINK_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/interview'; }, label: 'Interview link' },

    // Where THIS server reaches the sign-in service (not the public address).
    AUTH_URL: { kind: 'derived', from: ['AUTH_PORT'], derive: function(v) { return 'http://127.0.0.1:' + v.AUTH_PORT; }, label: 'Sign-in service address' },
    HIRIX_PORT: { label: 'API port', help: 'The port this API listens on (the setup page is on it too).' },
    AUTH_PORT: { label: 'Sign-in service port' },

    // Fixed for this app when it was generated — not questions for a person.
    REDIS_PREFIX: { kind: 'derived', from: [], derive: function() { return 'hirix:'; }, label: 'Redis key prefix',
      locked: 'Keeps this app\'s sign-in keys apart from other apps on the same Redis.' },
    AUTH_TENANT_HEADER: { kind: 'derived', from: [], derive: function() { return 'x-company-id'; }, label: 'Company header for roles',
      locked: 'Data belongs to companies (mtId1 = x-company-id): a role made in a company is that company\'s, and a role held there (CompanyAdmin, Recruiter) counts there.' },
    AUTH_REGISTER_ROLES: { kind: 'derived', from: [], derive: function() { return 'Candidate'; }, label: 'Role of a new sign-up',
      help: 'Candidate: sees only the interviews they were invited to. Someone hiring creates a company and is its CompanyAdmin there; recruiters are given the Recruiter role in a company by its admin.' },
    XEPLR_AUTH_MIGRATIONS: { kind: 'derived', from: [],
      derive: function() { return './node_modules/@xeplr/factory/migrations-auth,./node_modules/@xeplr/workflow-api/migrations-auth,./node_modules/@xeplr/connections/migrations-auth,./node_modules/@xeplr/email/migrations-auth,./migrations-auth'; },
      label: 'Sign-in permission files', locked: 'The permission files this app ships, in order.' },
    XEPLR_EMAIL_MIGRATIONS: { kind: 'derived', from: [], derive: function() { return './migrations-email'; },
      label: 'Email templates this app ships', locked: 'The interview invitation every company starts from (Email templates).' },

    XEPLR_DATA_DIR: { where: 'path', label: 'Data folder', help: 'Absolute path, e.g. /var/lib/intervw/data. Every company\'s files live in their own folder under it.' },
    LOG_DIR: { optional: true, label: 'Log folder', help: 'Empty means ./logs.' },

    AUTH_SUPER_ADMIN_EMAIL: { label: 'Super Admin email', help: 'Who signs in first.', validate: notExample },
    // The ways to sign in and what sends the mail: changed on App settings.
    // Optional, so an install without them runs as before.
    AUTH_LOGIN_METHODS: { optional: true, label: 'Ways to sign in', validate: loginMethods,
      help: 'password, or password,email_otp to also offer a code by email. Empty means password. A code by email needs "Mail is sent by" set too.' },
    EMAIL_PROVIDER: { optional: true, label: 'Mail is sent by', validate: mailProvider,
      help: 'smtp for the mail server below.' },
    SMTP_HOST: { label: 'Mail server', help: 'Activation, invite and reset emails go out through it.' },
    SMTP_USER: { label: 'Mail user' },
    SMTP_PASS: { label: 'Mail password', secret: true },
    SMTP_FROM: { label: 'Mail from address', validate: notExample }
  };
  var login = encrypt ? encryptedLogin(encrypt) : null;
  CONNECTIONS.forEach(function(name) {
    a[name] = { kind: 'derived', secret: true, from: ['DB_HOST'], uses: ['DB_PORT', 'DB_USER', 'DB_PASSWORD'], clears: ['DB_PASSWORD'],
      derive: login || function() { throw new Error('cannot encrypt the database login: @xeplr/utils is not installed'); },
      // Set, but can this install's key read it? (setup.verify, bin/www)
      verify: decrypt ? function(v, env) {
        return Promise.resolve(decrypt(v, env.ENCRYPTION_KEY)).then(function(text) {
          var l = JSON.parse(text);
          return l && l.host ? null : 'holds no database server';
        }, function() { return 'cannot be read with this ENCRYPTION_KEY — give the database login again'; });
      } : undefined,
      label: 'Database login (' + name + ')' };
  });
  DATABASES.forEach(function(name) { a[name] = { where: 'database', label: 'Database name (' + name + ')' }; });
  return a;
}

/** The schema for an env as it stands (mail is asked only when it goes out over SMTP). */
function schemaFor(env, required, encrypt, decrypt) {
  // var core = required.concat(CONNECTIONS, ['AUTH_INVITE_URL', 'LOG_DIR']);
  var core = required.concat(CONNECTIONS, ['AUTH_INVITE_URL', 'LOG_DIR', 'AUTH_LOGIN_METHODS', 'EMAIL_PROVIDER']);
  var lists = { core: core };
  if ((env.EMAIL_PROVIDER || 'smtp') === 'smtp') lists.email = SMTP;
  return setup.fromRequired(lists, about(encrypt, decrypt), {
    features: { email: { label: 'Email', help: 'Without it only the Super Admin can get in: invites, activations and password resets each send a link.' } },
    checks: [setup.checks.postgres({ label: 'Database login' })]
  });
}

/**
 * This process's schema and env file: <api>/<NODE_ENV>.env, the code file beside it.
 *
 * DEPLOYED BY deploy/activate.sh the api runs from <root>/releases/<bundle>/api,
 * and a new release replaces that folder. The long-lived settings are
 * <root>/shared/production.env (activate.sh copies it into each release), so
 * the setup page and App settings write there too (alsoWrite) — otherwise the
 * next deploy would bring back the settings from before — and the setup code
 * goes in shared/, where activate.sh says to look.
 */
function config(apiDir, env, opts) {
  opts = opts || {};
  env = env || process.env;
  var crypto = opts.crypto || require('@xeplr/utils/isomorphic/crypto');
  var envFile = path.join(apiDir, (env.NODE_ENV || 'development') + '.env');
  var releases = path.dirname(path.dirname(path.resolve(apiDir)));
  var shared = path.join(path.dirname(releases), 'shared');
  var underActivate = path.basename(releases) === 'releases' && fs.existsSync(path.join(shared, 'production.env'));
  return {
    schema: schemaFor(env, opts.required || require('./env.required.js'), crypto.encrypt, crypto.decrypt),
    envFile: envFile,
    alsoWrite: underActivate ? [path.join(shared, 'production.env')] : [],
    codeFile: path.join(underActivate ? shared : apiDir, 'SETUP_CODE'),
    title: 'intervw'
  };
}

module.exports = { config: config, schemaFor: schemaFor, CONNECTIONS: CONNECTIONS };
