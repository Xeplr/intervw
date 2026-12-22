var createApp = require('@xeplr/base-apis/express');
var factory = require('@xeplr/factory');
var routes = require('./routes');
var access = require('./routes/access');
var appSettings = require('./routes/appSettings');
var { mtMiddleware } = require('@xeplr/db');
var tenants = require('./routes/tenants');

// Every screen route first checks the caller may use the request's
// company.
var memberGate = tenants.memberGate;

// No `|| 19142` fallback — the port is required in env.required.js, so a
// default could only ever fire in a process that skipped that check.
var port = process.env.HIRIX_PORT;

module.exports = buildApp;
// bin/www hands the same gate to the flows router it starts (workflow.js).
module.exports.memberGate = memberGate;
module.exports.setupMode = setupMode;

/**
 * Core settings missing (bin/www): NO app — the setup page on this port,
 * served by @xeplr/setup through createApp. → { setupMode: true, ready }
 */
function setupMode(setupConfig, invalid) {
  return createApp(port, 'hirix_api', { setup: Object.assign({}, setupConfig, { invalid: invalid || [] }) });
}

/**
 * @param {object} [extraRoutes] { '<mountPath>': router }
 * @param {object} [opts]        { setup: setup.schema.js config() + { env } } — bin/www
 */
function buildApp(extraRoutes, opts) {
  opts = opts || {};
  return createApp(port, 'hirix_api', {
    // GET /setup/status (before the gate): which features are off for which
    // setting. bin/www already decided this is not setup mode.
    setup: opts.setup,
    // Every route needs a valid token, checked against the auth service at
    // AUTH_URL. This app names no `middleware` of its own — it takes the
    // framework's gate rather than writing one.
    auth: {
      // The exceptions, and each earns it: a health check has no token to
      // send, and neither does a CANDIDATE opening their interview link — they
      // have no account; the link's own token is the key, and it opens that
      // one interview only (routes/interviewSession.js). Prefixes, so
      // '/health' also covers '/health/anything'.
      // publicPaths: ['/health', '/api/interview-session']
      // + '/api/recording-play': the signed, short-lived address a recording
      // plays from on the candidate's page (routes/recordings.js) — a <video>
      // tag cannot send the token, so the address itself is the key.
      // publicPaths: ['/health', '/api/interview-session', '/api/recording-play']
      // + '/api/google-drive-callback': where Google sends the browser back
      // after "Sign in with Google" (routes/googleDrive.js) — its signed
      // state is the key.
      // + '/api/interview-form': the candidate's details form, before the video,
      // saved by @xeplr/factory's own router behind the link's gate
      // (routes/candidateForm.js) — the link's token is the key, and it allows
      // saving that one form only.
      // publicPaths: ['/health', '/api/interview-session', '/api/recording-play', '/api/google-drive-callback', '/api/interview-form']
      // + '/api/resume-file': a candidate's resume opened from a rollout's
      // Results tab, in a new tab (routes/recordings.js resume) — signed and
      // short-lived like a recording's play address; the address is the key.
      publicPaths: ['/health', '/api/interview-session', '/api/recording-play', '/api/google-drive-callback', '/api/interview-form', '/api/resume-file']
    },
    log: { logDir: process.env.LOG_DIR || './logs' },
    // Puts the request's x-company-id on every query: rows are
    // stamped with it on insert, and only its rows are read.
    // candidateScope: My interviews, for a signed-in candidate who belongs to
    // no company (routes/candidateScope.js) — after mtMiddleware, on purpose.
    middleware: [mtMiddleware(), require('./routes/candidateScope')],
    routes: Object.assign({}, extraRoutes || {}, {
      '/': routes,

      // A CANDIDATE'S INTERVIEW — public (see publicPaths above): the
      // questions, the video arriving in pieces, the timeline, the finish.
      '/api/interview-session': require('./routes/interviewSession'),
      // THE CANDIDATE'S DETAILS, before the video — public (see publicPaths):
      // xeplr's form router behind the link's gate (routes/candidateForm.js).
      '/api/interview-form': require('./routes/candidateForm'),

      // WATCHING A RECORDING on the candidate's page (routes/recordings.js):
      // /api/recordings/:id/watch — signed in, this company's candidate, its
      // own permission (migrations-auth/0010) — answers a short-lived play
      // address; /api/recording-play/:token — public, the address is the key —
      // streams the video from the local copy or the interview's S3 bucket.
      '/api/recordings': {
        router: [memberGate, require('./routes/recordings').watch],
        catalog: require('./routes/recordings').watchCatalog
      },
      '/api/recording-play': require('./routes/recordings').play,
      // A CANDIDATE'S RESUME from the Results tab — public, signed (see publicPaths).
      '/api/resume-file': require('./routes/recordings').resume,

      // "SIGN IN WITH GOOGLE" for a Google Drive connection a person signs in
      // to (routes/googleDrive.js, interviews/googleDrivePersonal.js): the
      // signed-in start (permission "Sign in to Google Drive",
      // migrations-auth/0011) and Google's way back (public, signed state).
      '/api/google-drive': {
        router: [memberGate, require('./routes/googleDrive').gated],
        catalog: require('./routes/googleDrive').gatedCatalog
      },
      '/api/google-drive-callback': require('./routes/googleDrive').callback,

      // THE APP'S OWN SETTINGS (settings menu → App settings, Super Admin
      // only): the env file seen and changed after setup; the app restarts
      // into the change (routes/appSettings.js, migrations-auth/0006).
      '/api/app-settings': appSettings(opts.setup),

      // SAVED CONNECTIONS (Settings → Connections, @xeplr/ui-connections):
      // list, add, edit, test, remove. Passwords and keys go in and never come
      // back. Its catalog registers every route with the sign-in service; the
      // permissions are in @xeplr/connections/migrations-auth (admins manage,
      // Editors may see and test).
      '/api/connections': {
        router: [memberGate, require('@xeplr/connections').router({ requireApi: require('@xeplr/base-apis').requireApi })],
        catalog: require('@xeplr/connections').catalog
      },
      // EMAIL TEMPLATES (Email templates page and its designer): @xeplr/email's
      // routes, each with its own permission, always one company's
      // (routes/emailTemplates.js).
      '/api/email': require('./routes/emailTemplates')(memberGate),

      // The companies the picker lists and adds to.
      '/api/tenants': tenants.router,

      // THE SCREENS — every form, one set of routes:
      //   /api/factory/screens/...   designs: load, save draft, publish
      //   /api/factory/records/...   a screen's records: list, one, save, delete
      //
      // access: true — each route answers only a caller whose permissions name
      // it ("Save factory record", "Publish factory screen", ...). Granted to
      // Super Admin and CompanyAdmin (everything), Creator (use the screens) and
      // Viewer (read) by node_modules/@xeplr/factory/migrations-auth.
      '/api': factory.router({
        access: true,
        auth: {
          view: memberGate,
          write: memberGate,
          // Designing, new forms and publishing change tables: Super Admin
          // only (routes/access.js).
          design: [memberGate, access.superAdminOnly]
        }
      })
    })
  });
}
