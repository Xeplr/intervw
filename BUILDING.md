# Building hirix, step by step

Everything it takes to grow this app into a full application — and, for each
step, whether it is a **click** (Configure UI, as Super Admin, no code) or
**code** (a function you write in `api/`, which the designer then lets you
pick from a dropdown).

The split is deliberate. **A screen holds no code**: what it looks like, its
fields and its rules are a document you design. What it **does** — a button
that changes a status, a list worked out from three tables, an email after a
save — is a function on the server, written once and **picked by name** in the
designer. So:

1. you write the function in `api/functions/` and restart the API;
2. it appears in the designer's dropdown for what it was written for;
3. you pick it, give it its values, and publish.

Publishing refuses a function nobody registered, one written for something
else, or a value it does not take — by name — so a mistake is found then, not
when somebody presses the button.

| | Step | How |
|---|---|---|
| 1 | [Lists other forms choose from](#1-masters--click) — departments, statuses | **Click** |
| 2 | [A form and its list](#2-a-form-and-its-list--click) — the records, in a real table | **Click** |
| 3 | [Home's tiles](#3-homes-tiles--click) | **Click** |
| 4 | [Who may do what](#4-who-may-do-what--click) | **Click** |
| 5 | [Forms one after another](#5-flows--click) | **Click** (plus a function to choose the next step) |
| 6 | [What the app does](#6-what-the-app-does--code-then-click) — buttons, worked-out lists, rules, emails | **Code**, then **click** |
| 7 | [What a screen cannot say yet](#7-what-a-screen-cannot-say-yet--code) — a page written by hand | **Code** |

Everything below is in **Configure UI**: the settings menu, top right, for
Super Admin only.

---

## 1. Masters — click

**Configure UI → Masters.** The small lists the rest of the app points at:
departments, statuses, categories. A master is an ordinary form with a flag,
so it has a table, a list and an edit form like any other. Make them first —
a dropdown on another table needs that table to exist.

## 2. A form and its list — click

**Configure UI → Forms → New form.**

1. Give it a **label** (what people read, renamed any time) and a **key**
   (`farming_department` — it names the table and never changes once
   published).
2. **Design → Form**: drag controls onto the sheet, or click one to add it.
   Select a control to set its label, field name, required, default, rules
   and look.
3. **Design → List**: which columns the list shows, its title, its look.
4. **Publish.** This creates the table — one column per field — or changes it
   to match. Removing a field asks first, because its column and data go.
5. **Add to menu.** It is now a tile on Home, at `/forms/<key>`: the list,
   with New and Edit opening the form in a popup.

What a form can hold, all by clicking:

| | |
|---|---|
| **Inputs** | text, long text, number, date, date and time, tick box, dropdown, radio buttons, several from a list, file (gallery, camera, several), text with suggestions* |
| **Ready-made fields** | email, phone, website, LinkedIn, age, date of birth, gender, country, amount, percentage, yes / no, postal code — keyboard, format check and options included |
| **Rules** | required, min / max, length, pattern, file types and size — checked in the browser **and** on the server |
| **Dropdowns** | a fixed list of options, or the rows of another table (a master) |
| **Layout** | steps across the top (or tabs), headings and text, colours, fonts, sizes. On a phone the form stacks itself |
| **Rows that belong to it** | a **Form** control (Data → Form): another form drawn inside this one, saving into its own table — an order's lines |
| **Buttons, details, comments, worked-out lists*** | Actions → Buttons; Data → Details, Comments & history, List — see step 6 |

\* These run a function — step 6.

Change a published form at any time the same way: design, then **Publish**.
Never rename a field that is already a column (its data would be left
behind) — add a new field instead.

## 3. Home's tiles — click

There is no side rail: **Home** shows a tile for every place a person may open (the screen `home_board`, the places in `ui/src/menu.jsx`), and the logo in the top bar comes back to it. **Configure UI → Menu**: rename, reorder and hide those places. Out of the box: Home first, then the records (Tasks and the forms you add), then Flows. The
label is what people read; the key underneath never changes, so renaming
breaks nothing.

## 4. Who may do what — click

**Admin** (settings menu): users, roles, and the permissions each role has.
Activate new accounts there. Designing and publishing forms stays Super Admin
only (`api/routes/access.js`).

**Connections** (settings menu, admins): the systems this app reads from and writes to. **Add a connection** asks what — Google Sheets, Shopify, a database, an API, an S3 bucket — then only that type's boxes. Google Sheets is one box for the key file Google gives a service account (IAM → Service accounts → Keys → Add key → JSON); the saved connection then says which address to share each sheet with. **Try it** before saving; **Test** later. A flow step or a job picks a connection by name and gets its login only while it runs. *Click.*

**App settings** (settings menu, Super Admin only): the install's own settings — database login, mail, folders, domain — changed in place; the app restarts into them (about 20 seconds). Secrets show only *set*; generated keys cannot be changed; the database login is tried before anything is saved; every change is recorded (who, when, which names). On a new server the API shows a **setup page** at `/setup` first (the code is in `api/SETUP_CODE` on the server).

**Hiring roles** (`0009_hiring_roles.sql`, README "Video interviews"): a
new form a recruiter should use needs its four `"<Op> factory record: <screen>"`
rows mapped to **Recruiter** and **CompanyAdmin** in a new migration, and its
menu row mapped to them (menuRolesMapping). Recruiters are added on **Team**,
never by SQL; candidates by signing up (`AUTH_REGISTER_ROLES`).

A button only some people may press — Reopen, for managers — checks the
caller's roles inside its function (step 6, `system.access.roles`).

## 5. Flows — click

**Configure UI → Flows**: forms one after another — a sign-up, then its
documents, then a review. For each step: which form, what runs around its
records (its **events**, step 6), and where it goes once saved: another form,
the end, or **a function that decides** (`decide`, step 6). People start a
flow from **Flows** on Home; a half-done one can be left and resumed.

Not here: approvals (another person's turn, with an assignee and a timeout).

---

## 6. What the app does — code, then click

### The pattern, every time

1. **Write the function** in a file under `api/functions/`, for example
   `api/functions/orders.js`, and add `require('./orders')` to
   `api/functions/index.js`.
2. **Register it** with `@xeplr/actions` — a `name`, the **`event`** it is
   for (the table below), a `description` people read in the designer, and
   `execute`.
3. **Restart the API** (`npm run start-api`) — functions are loaded at start.
4. **Pick it** in the designer, where the table says. The dropdown offers only
   the functions written for that purpose; if there are none it says which
   event to register.
5. **Publish** the form.

```js
// api/functions/orders.js
var { register } = require('@xeplr/actions');

register({
  name: 'setOrderStatus',
  event: 'button',
  description: 'Sets the order status',
  execute: async function ({ input, system }) { /* … */ }
});
```

Every function runs **on the server**, sees only the signed-in person's
company, and can refuse with `ctx.reject('message', { field })` — the message
shows on that field.

### Which event, and where you pick it

| I want… | `event` | Pick it in the designer | Gets | Returns |
|---|---|---|---|---|
| **A button** — set a status, confirm, approve, merge | `button` | select a **Buttons** control (Actions → Buttons) → a button → **Runs** | `{ input, system }` — `input`: the button's values; `system`: `record`, `id`, `user`, `access`, `db`, `knex`, `reject` | `{ message }` — shown to the person |
| **A checklist or choice inside a button's popup** — the products still out | `buttonOptions` | the button → Ask first → Asks for → a checklist → **Entries from** | `ctx.record`, `ctx.id`, `ctx.field` | `[{ id, label, sub?, image? }]` |
| **A list worked out by you** — from several tables, with search, filter chips, KPI cards and a date range | `listRows` | select the **List** → **Rows from** (then Filter chips, KPI cards, Date range in the same panel) | `ctx.query` — `{ q, filter, kpi, from, to }`; on a record's screen `ctx.record` | `{ rows, counts: { chip: n }, kpis: { card: n } }` |
| **A hover box on a list cell** — the last activity | `rowDetails` | the List → a column drawn as activity → **Hover box from** | `ctx.id`, `ctx.column` | `[{ text, sub?, at? }]` |
| **What is known about a record** — its products, contact, delivery | `recordDetails` | a **Details** control (Data → Details) → **Details from** | `ctx.record`, `ctx.id`, `ctx.query.more` | `{ sections: [{ title, rows: [{ label, text }] }] }` |
| **Comments and history** on a record | `feedEntries` | a **Comments & history** control → **Entries from** | `ctx.record`, `ctx.id` | `[{ id, kind: 'comment' \| 'event', text, author?, at? }]` |
| **Suggestions as someone types** — a product from the shop | `suggest` | an **Autocomplete** field → **Suggestions from** | `ctx.query.q` | `[{ value, label?, sub?, fill? }]` |
| **A rule on save** — must / only if / check against, or work a value out | `beforeSave` | the form's designer, nothing selected → **Server rules** → **Before save** — it runs wherever the form is used | `ctx.values`, `ctx.isNew`, `ctx.previous` | the values to save; or `ctx.reject(…)` |
| **Something after a save** — an email, another record | `afterSave` | Server rules → **After save** | `ctx.result` (the saved row), `ctx.isNew` | — |
| **Only some rows** — a person sees their own | `beforeLoad` | Server rules → **Before load** | `ctx.query` (narrow it) | — |
| **A check before delete** | `beforeDelete` | Server rules → **Before delete** | `ctx.previous` | — (or `ctx.reject`) |
| **When load / save / delete failed** | `onError` | Server rules → **On error** | `ctx.error` | — |
| **Where a flow goes next** | `decide` | Configure UI → Flows → a step → **Let a function decide** | `ctx.values`, `ctx.targets` | one of `ctx.targets` |

Every `ctx` also has `user`, `access` (`{ roles }`), `tenant`, `knex` (the
database) and `db(table)` (a table, this company's active rows only).

### Recipes

**A row of status buttons — one function, not one per status.** Register it
with an `inputSchema` saying what it takes; `options` are the values allowed,
and the designer shows them as a dropdown per button:

```js
register({
  name: 'setOrderStatus', event: 'button',
  description: 'Sets the order status',
  inputSchema: [
    { name: 'status', type: 'string', required: true,
      options: [{ value: 'packed', label: 'Packed' }, { value: 'shipped', label: 'Shipped' }] },
    { name: 'note', type: 'string' }
  ],
  execute: async function ({ input, system }) {
    await system.db('orders').where('id', system.id).update({ status: input.status });
    return { message: 'Now ' + input.status };
  }
});
```

Then, on the order's form: **Actions → Buttons**, add *Packed* and *Shipped*,
both **Runs** `setOrderStatus`, with status `packed` / `shipped`. Still by
clicking, per button:

- **Ask first** — a confirmation, a note box (the function takes `note`),
  values to type (**Asks for** — a parcel's weight), photos (`files`).
- **Shows when / Greyed out when / Shown as the current choice when** — rules
  on the record (`status` equals `packed`). The server checks them again on
  the press, so a hidden button cannot be pressed by hand.
- **Opens** a form instead of running a function — an Edit button.

A button acts on the record the form has open — a saved one.

**A board — a list with chips and KPI cards:**

```js
register({
  name: 'orderBoard', event: 'listRows',
  description: 'Open orders, newest first',
  execute: async function (ctx) {
    var q = ctx.db('orders');
    if (ctx.query.filter === 'packed') q = q.where('status', 'packed');
    if (ctx.query.from) q = q.where('placedOn', '>=', ctx.query.from);
    var rows = await q.orderBy('placedOn', 'desc');
    return { rows: rows, counts: { all: rows.length, packed: rows.filter(function (r) { return r.status === 'packed'; }).length } };
  }
});
```

Then the form's **List** → **Rows from** `orderBoard`, add the chips (*All*,
*Packed*) and, if you want them, KPI cards and a date range. The text in each
cell is what the function wrote — format dates and money there.

**A rule that must hold:**

```js
register({
  name: 'checkCreditLimit', event: 'beforeSave',
  description: 'Refuses an order over the customer\'s credit limit',
  execute: async function (ctx) {
    var customer = await ctx.knex('customers').where('id', ctx.values.customerId).first();
    if (ctx.values.amount > customer.creditLimit) ctx.reject('Over the credit limit', { field: 'amount' });
    return ctx.values;
  }
});
```

Rules that must hold always go here, on the server — never only in the
browser, where a person can skip them.

**Storing a value differently from how it is shown** (an array kept as text,
a code in capitals): the form's server **model**, `api/screens/<form>/<form>.model.js`
— see "Create a new UI" in `CLAUDE.md`.

The full reference for each — every option of a button's popup, a list's
columns, cards instead of a table — is `ui/node_modules/@xeplr/ui-factory/AUTHORING.md`
and that package's README ("Buttons", "A list whose rows a function works
out", "What is known about a record", "Comments and history"). For the server
side: `api/node_modules/@xeplr/factory/README.md`, "Events" and "Buttons and
worked-out lists".

---

## 7. What a screen cannot say yet — code

These are not in Configure UI today. Each needs files in the project:

| I want… | What to write |
|---|---|
| **A screen that is not a form and its list** — a record's own view (its details, comments and buttons, with Edit opening the form), a board of its own, a Home page with tiles | the screen as a document in `api/screens/<name>/`, registered in `api/screens/index.js`; a page that loads it (copy `ui/src/pages/FormRecords.jsx`); its route in `ui/src/App.jsx`; a side-rail item and its menu row — the steps in "Create a new UI", `CLAUDE.md`. Once it is published, its look is designed in the designer like any other |
| **A record on a page of its own**, rather than in a popup | the list page and form page pattern of Tasks — `ui/src/pages/Tasks.jsx` and `EditTask.jsx` |
| **A field that shows, hides or fills itself as another changes** | the form's front-end hooks, in its page (`EditTask.jsx` shows where). Browser only — anything that must hold goes in `beforeSave` as well |
| **Charts and dashboards** | a page written by hand — there is no chart control yet |
| **Recordings in a person's own Google Drive** — a personal Gmail, no JSON key, no shared drive | connection type `google_drive_personal` (`api/interviews/googleDrivePersonal.js`, added in `bin/www`): Settings → Connections → Add → "Google Drive (sign in with Google)" with an OAuth client's ID and secret, then **Sign in with Google** on the panel above the list (`ui/src/pages/GoogleDriveSignIn.jsx`, `api/routes/googleDrive.js`, permission "Sign in to Google Drive", `migrations-auth/0011`). Scope `drive.file`: the app makes its own folder in My Drive and sees nothing else. `migrations/0005` puts it in "Store recordings in". Everything Google is in xeplr: the connection type is the `@xeplr/connections` built-in `google_drive_personal` (off by default; switched on in `interviews/googleDrivePersonal.js` with this app's callback address and the folder "Hirix Recordings"), and signing in, the folder, the upload and playing are `@xeplr/actions` `builtins.drivePersonalUpload` (the action `drive-personal-upload`, registered in `functions/index.js`, plus `authUrl`, `exchangeCode`, `download`, `checkFolder`). The app keeps only its route, the panel (shown only until signed in) and that thin file (old code in `googleDrivePersonal.legacy.js`). Files stay private. Until released in xeplr, both come from `api/patches/` (`@xeplr+actions+2.18.1.patch`, `@xeplr+connections+0.3.0.patch`), put back after every install by `postinstall: patch-package`; a newer xeplr version needs the patches made again, or drops them once released |
| **A video played on a record's page** — a candidate's recording | there is no video control yet. Written by hand: `ui/src/pages/RecordingPlayer.jsx`, shown above the candidate's form by `EditCandidate.jsx`; the API answers a short-lived play address (`api/routes/recordings.js`, permission "Watch an interview recording", `migrations-auth/0010`) and streams the video from the local copy or the interview's S3 bucket, seeking included. Web only; a Google Drive recording links to Drive |
| **One interview sent to many candidates** — each gets their own link by email | the form **Interview rollouts** (`api/screens/interview_rollout/`, menu Hiring, `migrations-auth/0016`): pick the interview, the candidates, optional extra questions (one per line) and a message. `prepareRollout` (`beforeSave`) checks the interview has questions, no candidate is mid-interview and mail is set up; `sendRollout` (`afterSave`) gives each candidate the interview, a new link and the extra questions (`candidates.additionalQuestions`, added after the interview's own by `interviews.questionsOf`), and mails the link with the **Interview invitation** template (`@xeplr/email`'s store: the company's own copy, else the default in `api/migrations-email/`; `renderTemplate(..., { mtId1, strict: false })`); `rolloutRows` (`listRows`) counts sent / finished / still to do by `candidates.rolloutId`. A rollout's settings are not edited after it is sent, but it STAYS OPEN: the view's buttons `addToRollout` (ask: a `checklist` from `rolloutAddable` + `rows` of new people; sends only to people not in it, via the shared `sendTo()`; appends `candidateIds`, adds to `sentCount`) and `remindRollout` (ask.note; the invitation again with the same link to invites `invited` and not expired; event `reminded`). Its row opens READ ONLY (`interview-rollout-view.screen.json`, a `details` control fed by `rolloutDetails` (`recordDetails`), page `ViewInterviewRollout.jsx`, `migrations-auth/0017`) — the list's `editScreen` is that view and its `newScreen` the form. The view has two tabs (a stepper with `display: "tabs"`): Details, and Results — the rollout's candidates (`rolloutCandidates`, `listRows`) with an "Interview video" column; a row opens the `candidate_result` popup, which plays the video in place (ui-factory 1.37.2 details `kind: "video"`, from `candidateResultDetails` via `routes/recordings.js` `videoSection`: the signed play address and a mark per question), whose buttons (`setCandidateResult`, `button`) save `result` + `feedback` on the candidate, shown on the Candidates list too (`migrations-auth/0018`) |
| **What an email says** — the invitation's wording, per company | **Email templates** (`/email-templates`, menu Hiring): the screen `email_template_list` (no table; rows from `emailTemplateRows`, `api/screens/email_template/`), a row opens `ui/src/pages/EmailTemplate.jsx` = ui-factory's `EmailDesignerPage` over `ui/src/api/emails.js` (`createEmailApi`, base `/api/email`). Routes: `api/routes/emailTemplates.js` (`@xeplr/email` `templatesRouter` with `requireApi`, owner = the chosen company, none → 400). Permissions: `@xeplr/email/migrations-auth` (admins) + `migrations-auth/0020` (Recruiter). A new email: a row in a NEW `api/migrations-email/hirix_email_000N_*.sql`, its values in `EmailTemplate.jsx`'s `VALUES`, and the code that sends it calls `renderTemplate(name, values, { mtId1 })` |
| **Which email an interview sends** | the interview's `invitationEmail`: a dropdown with `data: { source: "function", function: "emailTemplateOptions" }` (ui-factory ≥ 1.39, factory ≥ 3.8: `fieldOptions`), in `api/screens/email_template/email-template.functions.js`. `interview-rollout.functions.js` `invitationOf()` (else "Interview invitation"); `prepareRollout` refuses when it is gone. New emails: the list's rowMenu `copyEmailTemplate` (asks a name); `removeEmailTemplate` (own only; kept while an interview sends it and no default of that name exists) |
| **A form before the video** — the candidate's details, from their link | `candidate_profile_edit` (`api/screens/candidate_profile/`), shown first by `ui/src/pages/InterviewSession.jsx` when the session's `details` is set (`routes/interviewSession.js` `detailsFor`: the interview's `askDetails`, not sent yet by this person). Saved through `@xeplr/factory`'s own router behind the link's gate (`routes/candidateForm.js`: that one form's save and upload only); `ownCandidateProfile` (`beforeSave`) ties it to the person, fills name and email from the link, once. Shown to recruiters on `candidate_edit` (list `profile`). Permissions `migrations-auth/0021` |
| **How long each question lasts** | `interviews/index.js` `questionsOf`: `thinkSeconds: 0`, `answerSeconds` = the question's `seconds`, else the interview's `secondsPerQuestion`, else 50 (`SECONDS_PER_QUESTION`). The recorder (`@xeplr/ui-factory` ≥ 1.38) draws one ring clock and moves on by itself. The old `thinkSeconds` / `answerSeconds` columns stay, hidden |
| **Interview rounds** — a candidate can be sent interviews again (next round, another attempt); every earlier round is kept | the form **Interview invites** (`api/screens/interview_invite/`, no menu, `migrations-auth/0019`): one row per interview sent to a candidate, with its own link (`token`), status, recording, `result` and `feedback`. `sendRollout` and the candidate's "New link" button make a new invite with `interviews.createInvite` (old rounds untouched); the link page, recording, upload and events (`interview_events.inviteId`, `migrations/0006`) work on the invite; `touchCandidate` copies the latest round onto the candidate for the Candidates list. The candidate page lists every round (`candidateRounds`, `listRows`); a round opens the `interview_invite_view` popup: video, result buttons, retry / new round, timeline. On boot `moveLinksToInvites` turns each candidate's old single link into round 1 (same id). It replaces the `candidate_result` popup |
| **Next round on Google Meet** — Next round asks the candidate for a time at once (no interview to make); the recruiter then sends the Meet link with a calendar invite | the form **Interview slots** (`api/screens/interview_slot/`, no menu, `migrations-auth/0022`): `setCandidateResult` (next_round) calls `askForSlot` — one slot row per invite with its own `token`, mail template "Choose interview slot" (`migrations-email/hirix_email_0005`), invite `slotStatus` asked. The link page (`routes/interviewSession.js` `slotSession`, saved through `routes/candidateForm.js`) shows `interview_slot_edit`; `ownInterviewSlot` (beforeSave) lets the person save their own slot once, at least an hour ahead; `interviewSlotChosen` sets `slotStatus` chosen. The round popup's "Send Google Meet invite" (`candidateAction` `send_meet_invite`, asks only the Meet link) mails template "Google Meet interview" (`hirix_email_0006`) with `invite.ics` from `api/interviews/calendarInvite.js` (custom: xeplr has no calendar-invite action; time read as India time, 30 minutes) and sets `slotStatus` sent. Test: `api/test/nextRoundSlot.test.js` |
| **The candidate's video straight from the browser to S3** — never through this server; no fallback (a video S3 refuses is lost, the user's choice) | xeplr only: the recorder's `uploadFrom: "interviewUploadLink"` (+ `maxHeight` 720, `videoBitsPerSecond` 700000) in `interview-session.screen.json` (ui-factory 1.41.2); the function is `@xeplr/factory` `uploadLinkFunction` (3.9.2), registered in `functions/index.js`: the bucket of the interview's "Store recordings in", the same key the server upload used (`<prefix>/<interview>/<name>-<invite>.webm`), signed by `@xeplr/actions` `s3-upload-link` (needs `@aws-sdk/s3-request-presigner`). The page passes `uploadLink` from the link's factory API (`InterviewSession.jsx`); the link's gate (`routes/candidateForm.js`) allows only `POST /factory/upload-link/interview_session`, only while the round is recording. Finish carries `uploaded` → `interviews.storedStraight` writes "stored" (`s3://bucket/key`, the player reads it) and removes the empty local file. ~~An interview stored in Google Drive keeps the old way (`sessionScreen` drops `uploadFrom`).~~ Since 2026-12-18 an interview stored in **Google Drive** (either connection) goes straight too: `@xeplr/factory` 3.9.3 `uploadLinkFunction` makes a Drive link (`@xeplr/actions` 2.19.3 `drive-upload-link`, opened with the page's `Origin`; file `<interview> — <name>`), and `storedStraight` asks Google for that file (`driveUploadLink.fileNamed`) and writes "Google Drive: …" with its link (and, for Sign in with Google, its id, so the page plays it). Which storages go straight: `interviews.STRAIGHT_STORAGE`; any other keeps sending pieces (`sessionScreen` drops `uploadFrom`). Drive needs no CORS setting. **The bucket's CORS must allow PUT with `content-type` from the app's address**, or every upload fails |
| **An interview whose page was closed before the end** — it must not stay "Giving it now" for ever | a **system job** of `@xeplr/jobs` (`interview-end-overdue`, every minute; kept in `api/workflow.js` like the workflow engine's `workflow-due`) runs the action `interviews.endOverdueAction`: a round still `started` once its questions' time plus 10 minutes has passed is ended through `finish()` (`ended_early`, `endedBy: page-closed`), and the video that arrived is compressed and stored (`sendRecording`); none arrived → storage `none`. It reads every company's open rounds (a system job has no company) and works on each inside its own (`runIn`); it answers in counts only |
| **Approvals** — another person's turn, with an assignee and a timeout | not in this app's flows |
| **An address of your own** in the API — a webhook, an export | `api/routes/index.js`, plus its `apis` row and role mappings in a migration under `api/migrations-auth/` |

A page written by hand is **web only**: list it in `ui/pages.json` under
`webOnly`, with the reason, so nobody is surprised that it is missing from a
phone app. The pre-commit hook warns about every one, and refuses a commit
with a route nobody listed or a web-only page with no reason. When Claude is
about to write one, it stops and asks you first (the guard, below).

If a screen *nearly* says what you need, ask for the control to be added to
`@xeplr/ui-factory` instead of writing a page around it.

---

## On a phone

`mobile/` is this app on a phone (Expo), drawn **natively**, with no screen
code of its own: the menu is whatever Configure UI → Menu shows this person,
each form's list and add / edit, its buttons and journeys. So everything in
steps 1–6 is on the phone as soon as it is published — no change there, no new
build. Designing stays on a computer. `mobile/README.md` says how to try it
(Expo Go) and build an APK.

## With Claude

Every step above can also be asked for. Open Claude in this folder:

> Create a new UI for **farming departments** … Follow "Create a new UI" in CLAUDE.md.

and, for what a form does, say it in the same message — *"a Mark active button
on each row"*, *"refuse an Area over 10,000"*, *"email the manager after a
save"*. Claude writes the function, registers it under the right event and
names it in the screen, exactly as step 6 does by hand.

Claude hands UI work to the app's **`ui-builder` agent**
(`.claude/agents/ui-builder.md`), which reads the rules before it starts and
builds only from screens. And the app has a **guard**
(`.claude/settings.json`): before Claude writes a page by hand, raw controls,
a new stylesheet or a new web-only page, Claude Code stops and asks **you**.
Say yes only if you agreed to a page written by hand; otherwise ask for the
missing control to be added to the factory.
