# intervw — api

The API (`@xeplr/base-apis`) and the sign-in service (`@xeplr/auth`), with this app's forms served by `@xeplr/factory`.

## Commands

| Command | Does |
|---|---|
| `npm run setup` | create both databases (`hirix_auth`, `hirix_api`), the sign-in tables, permissions and menus |
| `npm run start-auth` | the sign-in service (`bin/auth.js`), port 19141 — waits while the app is being set up, makes its database when missing; refuses to start without Redis or `REDIS_PREFIX`; its banner says whether email works |
| `npm run start-api` | the API, port 19142 — core settings missing: serves the **setup page** at `/setup` instead (the code is in `SETUP_CODE`); otherwise makes `DB_API` when missing, runs `migrations/` and publishes never-published screens on start |
| `npm run migrate:auth` | apply new `migrations-auth/*.sql` (a new menu row, say), then restart sign-in |
| `npm run db:encrypt` | redo the encrypted database connection |
| `npm run check-env` | check every required setting is present |
| `npx xeplr-factory screens screens/<form>/<form>.entity.json -o screens/<form> --no-pages` | a form's screens, server functions and model from its spec |
| `npx xeplr-factory validate <screen>.json` | check a screen document |

## Layout

| Path | What |
|---|---|
| `development.env` | every setting — ports, the encrypted connection, `REDIS_PREFIX`, secrets, the super admin, email |
| `env.required.js` | the settings that must be present — every library's own `requiredEnv` spread in |
| `setup.schema.js` | how each of those gets its value (`@xeplr/setup`): generated (keys), worked out (the encrypted logins from `DB_HOST`/`DB_PASSWORD`, the email links from `SERVER_NAME`, `AUTH_URL`), or asked on the setup page (the Super Admin's email and password among them); mail (`SMTP_*`) is the `email` feature — missing means off, not a stopped app |
| `bin/www`, `bin/auth.js` | the API and the sign-in service: setup mode / wait for setup; in production `bin/auth.js` restarts when the env file changes (`restartOnChange`) |
| `/api/connections` (in `app.js`) | **Saved connections** — `@xeplr/connections`' router with its catalog, behind the member gate: list, add, edit, test, remove. Table `connection_info` in this app's database (its migrations run before `migrations/`), logins sealed with `ENCRYPTION_KEY`. Admins manage, Editors may see and test (`node_modules/@xeplr/connections/migrations-auth`, in `XEPLR_AUTH_MIGRATIONS`). `workflow.js` gives `resolveConnection` to jobs and the workflow engine: a step's `connectionInfoId` becomes the login for that call only |
| `routes/appSettings.js` | **App settings** — `/api/app-settings` (`@xeplr/setup` `settingsRouter`): Super Admin only (`requireApi` + role), audited into `settings_audit` (`migrations/0002`), names only; restarts the API (exit 75) |
| `../deploy/*.service` | systemd units, `Restart=always` — how a saved setting takes effect; rendered per release by `../deploy/install.sh` |
| `../deploy/` | `bundle.sh` → a zip; on the server its `activate.sh` installs, switches, health-checks, rolls back (`../deploy/README.md`). Under it the settings are `<root>/shared/production.env`, which `setup.schema.js` `config()` writes too (`alsoWrite`) |
| `app.js` | the Express app: the auth gate, and the routes |
| `routes/index.js` | this app's own routes — every data address under `/api` |
| `routes/access.js` | who may design and publish forms (Super Admin) |
| `screens/` | the forms this app ships with: per form, its spec, list and edit screens, server functions and model — registered in `screens/index.js` |
| `functions/` | this app's functions — the code screens' events and flows' `decide` pick by name — registered with `@xeplr/actions` by event, loaded at startup |
| `workflow.js` | flows: `@xeplr/workflow-api` started inside this API, in its own database (`DB_WORKFLOW`), with its clock — `@xeplr/jobs`' scheduler, in a database of its own (`DB_JOBS`): a flow's schedules and timed work run as jobs, never on a timer of the app's own |
| `data/` | `XEPLR_DATA_DIR` in development: every file the app keeps, a folder per company — what people attach through a form's **file** field is in `<company>/screens/`. Never committed, and never served: a file comes back only through the API's own route, which checks the caller the way reading a record does |
| `migrations/` | hand-written SQL for tables no form owns |
| `migrations-auth/` | this app's rows in the sign-in database — menus (by key), permissions |
| `migrations-email/` | the email templates this app ships, into `EMAIL_DB_NAME` (insert-if-absent: never puts back wording a company changed) |
| `routes/emailTemplates.js` | `@xeplr/email`'s template routes at `/api/email`, each with its own permission, always one company's |
| `test/` | `npm test` — real local Postgres (skipped without): the template store, its routes, the invitation as a rollout sends it |
| `models/` | models for hand-written tables |

## Settings to know

On a server none of these is typed by hand: the setup page asks what only a person knows, the rest is generated or worked out, and **App settings** changes them later (Super Admin). `SETUP_CODE` (beside the env file, 0600; in `<root>/shared/` when deployed) holds the setup page's one-time code — never in a log; a deploy's run summary shows it. The Super Admin's password is chosen on the setup page.


| Setting | |
|---|---|
| `REDIS_PREFIX` | **required, unique to this app** (`hirix:`) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` | asked by the setup page / App settings only to make the encrypted logins below; the password is cleared from the file once encrypted |
| `SERVER_NAME` | the domain people open — the email links are built from it when they are not set |
| `XEPLR_DATA_DIR` | **required, absolute, existing**: where every file the app keeps lives, a folder per company (`<root>/hirix/<company>/…`). Generated as `api/data`; on a server, somewhere backed up |
| `HIRIX_CONNECTION`, `AUTH_DB_CONNECTION_INFO_ENCRYPTED` | the database, encrypted — `npm run db:encrypt` |
| `DB_API`, `AUTH_DB_NAME` | the two database names — never guessed |
| `DB_WORKFLOW`, `DB_JOBS` | flows' database, and the jobs that are their clock — named by `@xeplr/workflow-api` and `@xeplr/jobs`, created and migrated on first start, never guessed |
| `EMAIL_DB_NAME` | **required**: the email templates' database (`hirix_email`, `@xeplr/email`) — what the interview invitation says, a copy per company once it is changed. Created and migrated on first start. A server set up before it gets it from its deploy, named beside `DB_API` (`deploy/activate.sh`) |
| `XEPLR_EMAIL_MIGRATIONS` | `./migrations-email`, written by setup: the templates this app ships (the invitation every company starts from) |
| `AUTH_SUPER_ADMIN_EMAIL` / `_PASSWORD` | the first account — created once, when the sign-in database is first set up |
| `AUTH_TENANT_HEADER` | `none`: one set of roles for everyone. A multi-tenant app names its company header (e.g. `x-company-id`), so a role made inside a company belongs to it |
| `AUTH_ACTIVATION_URL`, `AUTH_INVITE_URL`, `AUTH_RESET_URL` | the UI pages the emailed links open; the token is appended. The reset address is never taken from the request |
| `AUTH_REGISTER_ROLES` | the role a new sign-up gets when activated (`Viewer`). **Required to register:** unset, or naming a role that does not exist, and registration is refused |
| `EMAIL_PROVIDER` and its settings | needed to register, resend an activation link, invite or reset a password — each is refused while email does not work. Signing in works without it. `smtp` (the default), `brevo` or `aws` (Amazon SES: `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SES_FROM`); the SES clients are installed, so switching to `aws` needs no install |

## Sign-up

Register → an activation email → the link (or an admin's **Activate** on the User Roles screen) → sign in. Lost the email? `/auth/resend-activation` sends a new one. Invited people set their password at `/auth/accept-invite`.
