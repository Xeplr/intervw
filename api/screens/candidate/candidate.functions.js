// Functions for candidate records — the code the "candidate_edit" screen runs:
// its beforeSave (candidate-edit.screen.json → "events"), its details panel
// (detailsFrom), its timeline (entriesFrom) and its buttons (action).
// Loaded by functions/index.js. The interview link itself, the recording and
// sending it to storage are api/interviews.

// var { register } = require('@xeplr/actions');
var { register, runAction, builtins } = require('@xeplr/actions');
// factory.table(name): another table, this company's rows only (ctx.db() in a
// screen event is this form's own table).
var factory = require('@xeplr/factory');
var interviews = require('../../interviews');
// THE REJECTION EMAIL (2026-12-19): the "Rejection" template of @xeplr/email's
// store (the company's own copy from Email templates, else the default,
// migrations-email/hirix_email_0002_rejection.sql), sent with @xeplr/actions'
// sendEmail — the same way a rollout sends its invitation.
var email = require('@xeplr/email');
var REJECTION_EMAIL = 'Rejection';
// A Selected candidate's in-person interview (2026-12-22): migrations-email/hirix_email_0004.
var OFFICE_EMAIL = 'Office interview';
// A live interview on Google Meet (2026-12-23): after the candidate chose a time, the Meet
// link + a calendar invite (migrations-email/hirix_email_0006, interviews/calendarInvite.js).
var MEET_EMAIL = 'Google Meet interview';
var calendarInvite = require('../../interviews/calendarInvite');

// Written by the server only — the recorder, the storage, these functions.
// The form loads them (hidden) and sends them back; a save never changes them.
// var SERVER_FIELDS = ['status', 'storageStatus', 'token', 'expiresAt', 'startedAt', 'finishedAt', 'endedBy', 'durationSeconds',
//   'flags', 'mimeType', 'chunks', 'bytes', 'recordingPath', 'storedAt', 'storageError'];
// 2026-12-15 (rollout): the Interview Rollout sets rolloutId and the extra
// questions (additionalQuestions); the candidate form never changes them.
var SERVER_FIELDS = ['status', 'storageStatus', 'token', 'expiresAt', 'startedAt', 'finishedAt', 'endedBy', 'durationSeconds',
  'flags', 'mimeType', 'chunks', 'bytes', 'recordingPath', 'storedAt', 'storageError', 'rolloutId', 'additionalQuestions'];

var STATUS = {
  invited: { text: 'Invited', tone: 'info' },
  started: { text: 'Recording now', tone: 'accent' },
  completed: { text: 'Completed', tone: 'success' },
  ended_early: { text: 'Ended early', tone: 'warning' },
  expired: { text: 'Link expired', tone: 'muted' }
};
var STORAGE = {
  none: null,
  pending: { text: 'Waiting to be sent', tone: 'info' },
  sending: { text: 'Sending to storage…', tone: 'accent' },
  stored: { text: 'Stored', tone: 'success' },
  failed: { text: 'Could not be stored', tone: 'danger' }
};
var ENDED = {
  completed: 'answered every question',
  'left-page': 'left the page',
  'second-screen': 'a second screen was connected',
  'camera-lost': 'the camera or microphone stopped',
  'time-up': 'the time ran out',
  // 2026-12-16: ended by the app's every-minute job (interviews endOverdue).
  'page-closed': 'the interview page was closed before the end',
  stopped: 'stopped'
};

function when(d) {
  if (!d) return '';
  var t = new Date(d);
  if (isNaN(t)) return '';
  return t.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function clock(ms) {
  if (ms === null || ms === undefined) return '';
  var s = Math.round(Number(ms) / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function size(bytes) {
  var b = Number(bytes) || 0;
  return b ? (b / (1024 * 1024)).toFixed(1) + ' MB' : '';
}
function statusOf(c) {
  if (c.status === 'invited' && c.expiresAt && new Date(c.expiresAt).getTime() < Date.now()) return STATUS.expired;
  return STATUS[c.status] || STATUS.invited;
}

register({
  name: 'prepareCandidate',
  event: 'beforeSave',
  description: 'A new candidate gets a private interview link valid for the interview\'s days; a save never changes what the recording wrote.',
  execute: async function(ctx) {
    var v = Object.assign({}, ctx.values);
    v.email = String(v.email || '').trim().toLowerCase();
    // var interview = await factory.table('interviews').where({ id: v.interviewId, isActive: true }).first();
    // if (!interview) ctx.reject('Pick an interview', { field: 'interviewId' });
    // 2026-12-15 (rollout): a candidate is added WITHOUT an interview; the
    // Interview Rollout sets the interview and makes the link. One added with
    // no interview is saved as a person only: no link yet, no status.
    var interview = v.interviewId ? await factory.table('interviews').where({ id: v.interviewId, isActive: true }).first() : null;
    if (v.interviewId && !interview) ctx.reject('Pick an interview', { field: 'interviewId' });

    if (ctx.isNew && !interview) {
      SERVER_FIELDS.forEach(function(f) { v[f] = null; });
      v.interviewId = null;
      v.storageStatus = 'none';
      v.flags = 0;
      return v;
    }

    if (ctx.isNew) {
      if (interview.status !== 'open') ctx.reject('"' + interview.name + '" is closed — open it, or pick another interview', { field: 'interviewId' });
      SERVER_FIELDS.forEach(function(f) { v[f] = null; });
      v.token = interviews.newToken();
      v.status = 'invited';
      v.storageStatus = 'none';
      v.flags = 0;
      v.expiresAt = interviews.addDays(interview.linkDays);
      return v;
    }

    var before = ctx.previous || {};
    SERVER_FIELDS.forEach(function(f) { v[f] = before[f] === undefined ? null : before[f]; });
    if (before.interviewId && v.interviewId !== before.interviewId && before.status !== 'invited') {
      ctx.reject('This candidate has already started their interview — add them again for another one', { field: 'interviewId' });
    }
    return v;
  }
});

register({
  name: 'candidateInterview',
  event: 'recordDetails',
  description: 'The candidate\'s interview link, its status, and where the recording is.',
  execute: async function(ctx) {
    // var c = ctx.record;
    // ROUNDS: shown on an invite (interview_invite_view): the invite, with its candidate's name.
    var c = ctx.record && ctx.record.candidateId ? await interviews.inviteById(ctx.record.id) : ctx.record;
    if (!c || !c.token) return { sections: [] };
    var interview = await interviews.interviewById(c.interviewId);
    var st = statusOf(c);
    var storage = STORAGE[c.storageStatus] || null;
    var badges = [{ text: st.text, tone: st.tone }];
    if (Number(c.flags) > 0) badges.push({ text: c.flags + (Number(c.flags) === 1 ? ' flag' : ' flags'), tone: 'warning' });
    if (storage) badges.push(storage);

    var linkRows;
    var state = interviews.linkState(c, interview);
    if (state === 'open') {
      var link = interviews.linkFor(c);
      linkRows = [
        { label: 'Send them this link', text: link, href: link },
        { label: 'Works until', text: when(c.expiresAt) },
        { label: 'Before they start', text: 'A computer with a camera and microphone, in Google Chrome or Microsoft Edge, with one screen connected.' }
      ];
    } else {
      linkRows = [
        { label: 'The link', text: state === 'closed' ? 'Closed — the interview is closed' : state === 'expired' ? 'Expired on ' + when(c.expiresAt) : 'Used — one attempt per link', tone: state === 'done' ? undefined : 'muted' },
        { label: 'Started', text: when(c.startedAt) },
        { label: 'Finished', text: when(c.finishedAt) }
      ];
    }

    var where = interviews.storedWhere(c);
    var recordingRows = [
      { label: 'Length', text: c.durationSeconds ? clock(Number(c.durationSeconds) * 1000) : '' },
      { label: 'Ended because', text: c.endedBy ? ENDED[c.endedBy] || c.endedBy : '' },
      { label: 'Size', text: size(c.bytes) },
      { label: 'Stored at', text: where ? where.text : '', href: where && where.href ? where.href : undefined },
      { label: 'Why it could not be stored', text: c.storageStatus === 'failed' ? c.storageError || '' : '', tone: 'danger' }
    ];

    // return { sections: [
    //   { kind: 'header', title: c.name, sub: interview ? interview.name : '', badges: badges },
    //   { title: 'Interview link', rows: linkRows },
    //   { title: 'Recording', rows: recordingRows }
    // ] };
    var sections = [
      { kind: 'header', title: c.name, sub: interview ? interview.name : '', badges: badges },
      { title: 'Interview link', rows: linkRows },
      { title: 'Recording', rows: recordingRows }
    ];
    // The result, once the interview is given (set on the rollout's Results
    // tab — setCandidateResult). Not before: there is nothing to judge yet.
    if (c.status === 'completed' || c.status === 'ended_early') {
      var RES = { pending: ['Pending', 'muted'], selected: ['Selected', 'success'], rejected: ['Rejected', 'danger'], on_hold: ['On hold', 'warning'], next_round: ['Next round', 'accent'] };
      var res = RES[c.result || 'pending'] || [c.result, 'muted'];
      sections.push({ title: 'Result', rows: [
        { label: 'Result', text: res[0], tone: res[1] },
        { label: 'Feedback', text: c.feedback || '' }
      ] });
    }
    return { sections: sections };
  }
});

var EVENT_WORDS = {
  'session-start': function() { return 'Started the interview'; },
  question: function(d, q) { return 'Question ' + ((d && d.index) + 1) + (q ? ': “' + q + '”' : ''); },
  answering: function(d) { return d && d.skipped ? 'Started answering (before the thinking time ran out)' : 'Started answering'; },
  'left-page': function() { return '⚠ Left the interview page (another tab or window)'; },
  returned: function() { return 'Came back to the interview page'; },
  'left-full-screen': function() { return '⚠ Left full screen'; },
  'back-full-screen': function() { return 'Back in full screen'; },
  'second-screen': function() { return '⚠ A second screen was connected — the interview ended'; },
  'camera-lost': function() { return '⚠ The camera or microphone stopped — the interview ended'; },
  'time-up': function() { return 'The time ran out — the interview ended'; },
  'pieces-missing': function(d) { return '⚠ Parts of the video did not arrive (' + (d && d.received) + ' of ' + (d && d.sent) + ')'; },
  'session-end': function(d) { return d && d.endedBy && d.endedBy !== 'completed' ? 'Ended early: ' + (ENDED[d.endedBy] || d.endedBy) : 'Finished — answered every question'; },
  compressed: function(d) { return 'Video made smaller for storage: ' + size(d && d.before) + ' → ' + size(d && d.after); },
  'compress-failed': function(d) { return 'Could not make the video smaller — stored as recorded: ' + (d && d.reason); },
  stored: function(d) { return 'Recording stored — ' + (d && d.where); },
  'store-failed': function(d) { return 'Could not store the recording: ' + (d && d.reason); },
  'new-link': function(d) { return 'New link issued' + (d && d.by ? ' by ' + d.by : '') + (d && d.note ? ': ' + d.note : ''); },
  reminded: function(d) { return 'Reminded by email' + (d && d.by ? ' by ' + d.by : ''); },
  'remind-failed': function(d) { return '⚠ The reminder email was not sent' + (d && d.reason ? ': ' + d.reason : ''); },
  'rejection-sent': function(d) { return 'Rejection email sent' + (d && d.by ? ' (by ' + d.by + ')' : ''); },
  'office-interview-sent': function(d) { return 'Office interview email sent' + (d && d.date ? ' — ' + d.date + (d.time ? ', ' + d.time : '') : '') + (d && d.venue ? ' at ' + d.venue : '') + (d && d.by ? ' (by ' + d.by + ')' : ''); },
  // A live interview on Google Meet (2026-12-23).
  'slot-asked': function(d) { return 'Next round: email sent to choose the interview time' + (d && d.by ? ' (by ' + d.by + ')' : ''); },
  'slot-chosen': function(d) { return 'Chose the interview time: ' + (d && d.at || '') + (d && d.note ? ' — “' + d.note + '”' : ''); },
  'meet-invite-sent': function(d) { return 'Google Meet invite sent' + (d && d.at ? ' — ' + d.at : '') + (d && d.by ? ' (by ' + d.by + ')' : ''); },
  'send-again': function(d) { return 'Sending the recording again' + (d && d.by ? ' (' + d.by + ')' : ''); },
  result: function(d) { return 'Result: ' + (d && d.result) + (d && d.by ? ' (by ' + d.by + ')' : '') + (d && d.note ? ' — ' + d.note : ''); }
};
// Logged by the recorder too, already said by the server's own entry.
var QUIET = ['started', 'ended'];

register({
  name: 'candidateTimeline',
  event: 'feedEntries',
  description: 'Everything that happened in the candidate\'s interview, newest first, each with where it is in the video.',
  execute: async function(ctx) {
    var c = ctx.record;   // ROUNDS: an invite (interview_invite_view) — its own timeline
    if (!c) return [];
    var rows = await interviews.eventsOf(c.id);
    var questions = {};
    // (await interviews.questionsOf(c.interviewId)).forEach(function(q) { questions[q.id] = q.text; });
    (await interviews.questionsOf(c.interviewId, c)).forEach(function(q) { questions[q.id] = q.text; });   // + extra questions (rollout)
    return rows.filter(function(e) { return QUIET.indexOf(e.kind) === -1; }).map(function(e) {
      var d = typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail;
      var say = EVENT_WORDS[e.kind];
      var q = d && d.id ? questions[d.id] : null;
      return {
        id: e.id,
        kind: 'event',
        text: say ? say(d, q && q.length > 120 ? q.slice(0, 117) + '…' : q) : e.kind,
        at: when(e.recordCreatedDate),
        // sub: e.atMs !== null && e.atMs !== undefined && ['stored', 'store-failed', 'compressed', 'compress-failed'].indexOf(e.kind) === -1 ? clock(e.atMs) + ' into the video' : undefined
        // A live interview's entries are not in any video (2026-12-23).
        sub: e.atMs !== null && e.atMs !== undefined && ['stored', 'store-failed', 'compressed', 'compress-failed', 'slot-asked', 'slot-chosen', 'meet-invite-sent'].indexOf(e.kind) === -1 ? clock(e.atMs) + ' into the video' : undefined
      };
    });
  }
});

register({
  name: 'candidateAction',
  event: 'button',
  // description: 'Sends a recording that could not be stored again, or gives the candidate a new link for another attempt.',
  description: 'Sends a recording that could not be stored again, gives the candidate a new link for another attempt, or sends the rejection email to a candidate whose result is Rejected.',
  inputSchema: [
    { name: 'do', type: 'string', required: true, options: [
      { value: 'retry_upload', label: 'Send the recording again' },
      { value: 'new_link', label: 'New link — another attempt' },
      { value: 'send_rejection', label: 'Send the rejection email' },
      { value: 'send_office_interview', label: 'Invite to an office interview' },
      { value: 'send_meet_invite', label: 'Send the Google Meet invite' }
    ] },
    { name: 'note', type: 'string' },
    // The office interview's day, time and place, typed when the button is pressed (2026-12-22).
    { name: 'interviewDate', type: 'string' },
    { name: 'interviewTime', type: 'string' },
    { name: 'venue', type: 'string' },
    // The Google Meet link, pasted when the Meet invite is sent (2026-12-23).
    { name: 'meetLink', type: 'string' }
  ],
  execute: async function(o) {
    var input = o.input;
    var system = o.system;
    // var c = await interviews.candidateById(system.id);
    var c = await interviews.inviteById(system.id);   // ROUNDS: pressed on an invite
    if (!c) system.reject('This candidate no longer exists');
    var by = system.user && (system.user.name || system.user.email) || '';

    if (input.do === 'retry_upload') {
      if (c.storageStatus !== 'failed') system.reject('The recording is not waiting to be sent again');
      // await system.db('candidates').where({ id: c.id, storageStatus: 'failed' }).update({ storageStatus: 'pending' });
      await system.db('interview_invites').where({ id: c.id, storageStatus: 'failed' }).update({ storageStatus: 'pending' });
      await interviews.addEvent(c.id, 'send-again', null, { by: by });
      setImmediate(function() { interviews.sendRecording(c.id).catch(function() {}); });
      return { message: 'Sending the recording again — this page shows when it is stored.' };
    }

    if (input.do === 'new_link') {
      if (c.status === 'started') system.reject('They are recording right now — wait until they finish');
      if (c.storageStatus === 'pending' || c.storageStatus === 'sending') system.reject('Their recording is still being sent — wait until it is stored');
      var interview = await interviews.interviewById(c.interviewId);
      if (!interview || interview.status !== 'open') system.reject('The interview is closed — open it first');
      // await system.db('candidates').where({ id: c.id }).update({
      //   token: interviews.newToken(), status: 'invited', expiresAt: interviews.addDays(interview.linkDays),
      //   startedAt: null, finishedAt: null, endedBy: null, durationSeconds: null, flags: 0, chunks: 0, bytes: 0,
      //   mimeType: null, recordingPath: null, storageStatus: 'none', storedAt: null, storageError: null, recordModifiedDate: new Date()
      // });
      // await interviews.addEvent(c.id, 'new-link', null, { by: by, note: input.note ? String(input.note).slice(0, 500) : undefined });
      // ROUNDS: another attempt is a NEW invite — this one, its video and result, stay.
      var made = await interviews.createInvite({ candidateId: c.candidateId, interviewId: c.interviewId, rolloutId: c.rolloutId, additionalQuestions: c.additionalQuestions, expiresAt: interviews.addDays(interview.linkDays) });
      await interviews.addEvent(made.id, 'new-link', null, { by: by, note: input.note ? String(input.note).slice(0, 500) : undefined });
      return { message: 'A new attempt is ready — it is a new round on ' + c.name + '\'s page; copy its link there.' };
    }

    // THE REJECTION EMAIL (2026-12-19): only once the result is Rejected (set
    // first with the Rejected button); goes to this one candidate at once.
    if (input.do === 'send_rejection') {
      if (c.result !== 'rejected') system.reject('Set the result to Rejected first.');
      if (!c.email) system.reject('This candidate has no email address.');
      var provider = String(process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
      if (provider === 'smtp' && !(process.env.SMTP_HOST && process.env.SMTP_FROM)) system.reject('Email is not set up yet — a Super Admin fills in the mail server in App settings');
      var company = (system.tenant && system.tenant.mtId1) || c.mtId1 || null;
      var store = await email.initTemplates();   // started at boot; this hands back the store
      if (!(await store.get(REJECTION_EMAIL, company || null))) system.reject('The email "' + REJECTION_EMAIL + '" no longer exists — add it again in Email templates');
      var job = await interviews.interviewById(c.interviewId);
      var firm = company ? await system.knex('companies').where({ id: company }).first('name') : null;
      var mail = await email.renderTemplate(REJECTION_EMAIL, {
        name: c.name, companyName: (firm && firm.name) || 'The hiring team', interviewName: (job && job.name) || 'the role'
      }, { mtId1: company, strict: false });
      try {
        // await runAction(builtins.sendEmail, { to: [c.email], subject: mail.subject, html: mail.html });
        // runAction never throws: a mail that failed comes back as status 'failed' (2026-12-20).
        var res = await runAction(builtins.sendEmail, { to: [c.email], subject: mail.subject, html: mail.html });
        if (res.status !== 'success') throw new Error((res.error && res.error.message) || 'the mail server refused it');
      } catch (err) {
        system.reject('The rejection email could not be sent: ' + ((err && err.message) || 'unknown error'));
      }
      await interviews.addEvent(c.id, 'rejection-sent', null, { by: by, to: c.email });
      return { message: 'Rejection email sent to ' + c.name + ' (' + c.email + ').' };
    }
    // THE OFFICE INTERVIEW EMAIL (2026-12-22): only once the result is Selected;
    // an in-person interview, no link and no questions. The day, time and place
    // are typed in the button's form; the candidate's page keeps what was sent.
    if (input.do === 'send_office_interview') {
      if (c.result !== 'selected') system.reject('Set the result to Selected first.');
      if (!c.email) system.reject('This candidate has no email address.');
      var day = String(input.interviewDate || '').trim();
      var at = String(input.interviewTime || '').trim().slice(0, 40);
      var place = String(input.venue || '').trim().slice(0, 500);
      if (!day || !at || !place) system.reject('Fill in the date, time and venue.');
      var provider2 = String(process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
      if (provider2 === 'smtp' && !(process.env.SMTP_HOST && process.env.SMTP_FROM)) system.reject('Email is not set up yet — a Super Admin fills in the mail server in App settings');
      var company2 = (system.tenant && system.tenant.mtId1) || c.mtId1 || null;
      var store2 = await email.initTemplates();
      if (!(await store2.get(OFFICE_EMAIL, company2 || null))) system.reject('The email "' + OFFICE_EMAIL + '" no longer exists — add it again in Email templates');
      var job2 = await interviews.interviewById(c.interviewId);
      var firm2 = company2 ? await system.knex('companies').where({ id: company2 }).first('name') : null;
      // "2026-12-26" → "Saturday, 26 December 2026"
      var shown = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(day + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : day;
      var said2 = input.note ? String(input.note).slice(0, 2000) : '';
      var mail2 = await email.renderTemplate(OFFICE_EMAIL, {
        name: c.name, companyName: (firm2 && firm2.name) || 'The hiring team', interviewName: (job2 && job2.name) || 'the role',
        date: shown, time: at, venue: place, note: said2
      }, { mtId1: company2, strict: false });
      var res2 = await runAction(builtins.sendEmail, { to: [c.email], subject: mail2.subject, html: mail2.html });
      if (res2.status !== 'success') system.reject('The office interview email could not be sent: ' + ((res2.error && res2.error.message) || 'the mail server refused it'));
      await interviews.addEvent(c.id, 'office-interview-sent', null, { by: by, to: c.email, date: shown, time: at, venue: place, note: said2 || undefined });
      return { message: 'Office interview email sent to ' + c.name + ' (' + c.email + ') — ' + shown + ', ' + at + '.' };
    }
    // THE GOOGLE MEET INVITE (2026-12-23): a live interview's candidate chose a
    // time (interview_slots, from their link). The recruiter pastes the Meet
    // link; the "Google Meet interview" email goes with a calendar invite
    // (invite.ics, interviews/calendarInvite.js — custom code, xeplr has no
    // calendar invite) for exactly that time. Pressed again (a new link), it
    // goes again, as an update of the same calendar entry.
    if (input.do === 'send_meet_invite') {
      if (c.slotStatus !== 'chosen' && c.slotStatus !== 'sent') system.reject('The candidate has not chosen a time yet.');
      if (!c.email) system.reject('This candidate has no email address.');
      var meet = String(input.meetLink || '').trim();
      if (!/^https:\/\/\S+$/i.test(meet) || meet.length > 500) system.reject('Paste the Google Meet link — it starts with https://');
      var slot = await factory.table('interview_slots').where({ inviteId: c.id }).orderBy('recordCreatedDate', 'desc').first();
      if (!slot || !calendarInvite.instantOf(slot.preferredAt)) system.reject('The candidate has not chosen a time yet.');
      var provider3 = String(process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
      if (provider3 === 'smtp' && !(process.env.SMTP_HOST && process.env.SMTP_FROM)) system.reject('Email is not set up yet — a Super Admin fills in the mail server in App settings');
      var company3 = (system.tenant && system.tenant.mtId1) || c.mtId1 || null;
      var store3 = await email.initTemplates();
      if (!(await store3.get(MEET_EMAIL, company3 || null))) system.reject('The email "' + MEET_EMAIL + '" no longer exists — add it again in Email templates');
      var job3 = await interviews.interviewById(c.interviewId);
      var firm3 = company3 ? await system.knex('companies').where({ id: company3 }).first('name') : null;
      var from3 = (firm3 && firm3.name) || 'The hiring team';
      var words = calendarInvite.wordsOf(slot.preferredAt);
      var said3 = input.note ? String(input.note).slice(0, 2000) : '';
      var mail3 = await email.renderTemplate(MEET_EMAIL, {
        name: c.name, companyName: from3, interviewName: (job3 && job3.name) || 'the role',
        date: words.date, time: words.time, meetLink: meet, note: said3
      }, { mtId1: company3, strict: false });
      var sentBefore = await interviews.scoped(system.knex('interview_events')).where({ inviteId: c.id, kind: 'meet-invite-sent' }).count({ n: '*' }).first();
      var ics = calendarInvite.writeInvite(c.id, {
        start: slot.preferredAt,
        title: ((job3 && job3.name) || 'Interview') + ' — ' + from3,
        description: 'Live interview with ' + from3 + '.\nJoin Google Meet: ' + meet + (said3 ? '\n\n' + said3 : ''),
        meetLink: meet,
        attendee: { name: c.name, email: c.email },
        organizer: { name: from3 + ' Hiring Team' },
        sequence: Number(sentBefore && sentBefore.n) || 0
      });
      var res3 = await runAction(builtins.sendEmail, { to: [c.email], subject: mail3.subject, html: mail3.html, attachments: [{ filename: 'invite.ics', path: ics }] });
      if (res3.status !== 'success') system.reject('The Google Meet invite could not be sent: ' + ((res3.error && res3.error.message) || 'the mail server refused it'));
      await system.db('interview_invites').where({ id: c.id }).update({ slotStatus: 'sent', recordModifiedDate: new Date() });
      await interviews.addEvent(c.id, 'meet-invite-sent', null, { by: by, to: c.email, at: calendarInvite.shownAt(slot.preferredAt), meetLink: meet, note: said3 || undefined });
      await interviews.touchCandidate(c.candidateId);
      return { message: 'Google Meet invite sent to ' + c.name + ' (' + c.email + ') — ' + calendarInvite.shownAt(slot.preferredAt) + '.' };
    }
    system.reject('Unknown action');
  }
});

// THE RESULT of a candidate's interview (2026-12-15): given after watching the
// video — on the rollout's Results tab (the candidate_result popup) or
// anywhere the button is. Saved on the candidate, so the Candidates list and
// the rollout show the same. One function, the result is its parameter.
var RESULT_WORDS = { pending: 'Pending', selected: 'Selected', rejected: 'Rejected', on_hold: 'On hold', next_round: 'Next round' };
register({
  name: 'setCandidateResult',
  event: 'button',
  description: 'Gives the candidate a result (Selected, Rejected, On hold, Next round) with optional feedback.',
  inputSchema: [
    { name: 'result', type: 'string', required: true, options: [
      { value: 'selected', label: 'Selected' },
      { value: 'rejected', label: 'Rejected' },
      { value: 'on_hold', label: 'On hold' },
      { value: 'next_round', label: 'Next round' },
      { value: 'pending', label: 'Pending' }
    ] },
    { name: 'note', type: 'string' }
  ],
  execute: async function(o) {
    var input = o.input;
    var system = o.system;
    // var c = await interviews.candidateById(system.id);
    var c = await interviews.inviteById(system.id);   // ROUNDS: the result of ONE invite
    if (!c) system.reject('This candidate no longer exists');
    var by = system.user && (system.user.name || system.user.email) || '';
    var note = input.note ? String(input.note).slice(0, 4000) : '';
    var change = { result: input.result, recordModifiedDate: new Date() };
    if (note) change.feedback = note;
    // await system.db('candidates').where({ id: c.id }).update(change);
    await system.db('interview_invites').where({ id: c.id }).update(change);
    await interviews.addEvent(c.id, 'result', null, { result: RESULT_WORDS[input.result] || input.result, by: by, note: note || undefined });
    await interviews.touchCandidate(c.candidateId);
    // return { message: c.name + ': ' + (RESULT_WORDS[input.result] || input.result) };
    // "Next round" sends the interview's next round at once, when it names one (2026-12-22).
    var said = c.name + ': ' + (RESULT_WORDS[input.result] || input.result);
    // if (input.result === 'next_round') {
    //   var next = await require('../interview_rollout/interview-rollout.functions').sendNextRound(c, system);
    //   if (next.sent) {
    //     said += ' — "' + next.name + '" sent to them';
    //     await interviews.addEvent(c.id, 'next-round-sent', null, { by: by, interview: next.name });
    //   } else if (next.said) {
    //     said += ' — ' + next.said;
    //   }
    // }
    // NEXT ROUND = A LIVE INTERVIEW ON GOOGLE MEET (2026-12-23, the person): no next
    // interview to set — the candidate gets the "Choose interview slot" email at once.
    if (input.result === 'next_round') {
      var ask = await require('../interview_slot/interview-slot.functions').askForSlot(c, system);
      said += ask.sent ? ' — email sent to choose the interview time' : ' — ' + ask.said;
    }
    return { message: said };
  }
});

// The result popup's panel (candidate_result, from a rollout's Results tab):
// only what matters there — when the invitation went, whether the mail went
// out, where the interview is, and the result once it is given. No link.
register({
  name: 'candidateResultDetails',
  event: 'recordDetails',
  description: 'For the result popup: when the invitation was sent, whether the mail went out, the interview status and the result.',
  execute: async function(ctx) {
    // var c = ctx.record;
    var c = ctx.record && ctx.record.candidateId ? await interviews.inviteById(ctx.record.id) : ctx.record;   // ROUNDS: one invite, with its candidate's name
    if (!c) return { sections: [] };
    var interview = c.interviewId ? await interviews.interviewById(c.interviewId) : null;
    var rollout = c.rolloutId ? await factory.table('interview_rollouts').where({ id: c.rolloutId }).first() : null;
    var failed = rollout && rollout.notSent && String(rollout.notSent).indexOf('<' + c.email + '>') !== -1;
    // var STATUS = { invited: ['Pending — not given yet', 'muted'], started: ['Giving it now', 'accent'], completed: ['Finished', 'success'], ended_early: ['Ended early', 'warning'] };
    var STATUS = { invited: ['Pending — not given yet', 'muted'], started: ['Giving it now', 'accent'], completed: ['Finished', 'success'], ended_early: ['Ended early', 'warning'] };
    var st = STATUS[c.status] || [c.status || '', 'muted'];
    var rows = [
      // { label: 'Invitation sent on', text: rollout && rollout.sentAt ? when(rollout.sentAt) : '' },
      { label: 'Invitation sent on', text: rollout && rollout.sentAt ? when(rollout.sentAt) : when(c.recordCreatedDate) },
      { label: 'Mail', text: rollout ? (failed ? 'Could not be sent' : 'Sent to ' + c.email) : '', tone: failed ? 'danger' : 'success' },
      { label: 'Interview', text: st[0], tone: st[1] },
      { label: 'Finished on', text: when(c.finishedAt) }
    ];
    if (c.status === 'completed' || c.status === 'ended_early') {
      var RES = { pending: ['Pending', 'muted'], selected: ['Selected', 'success'], rejected: ['Rejected', 'danger'], on_hold: ['On hold', 'warning'], next_round: ['Next round', 'accent'] };
      var res = RES[c.result || 'pending'] || [c.result, 'muted'];
      rows.push({ label: 'Result', text: res[0], tone: res[1] });
      rows.push({ label: 'Feedback', text: c.feedback || '' });
    }
    // THE NEXT ROUND'S TIME (2026-12-23): after Next round, the time they chose
    // for the live interview on Google Meet, and what they wrote.
    if (c.slotStatus) {
      var slot = await factory.table('interview_slots').where({ inviteId: c.id }).orderBy('recordCreatedDate', 'desc').first();
      var NEXT = { asked: ['Email sent — waiting for them to choose a time', 'muted'], chosen: ['Time chosen — send the Google Meet invite', 'accent'], sent: ['Google Meet invite sent', 'success'] };
      var nx = NEXT[c.slotStatus] || [c.slotStatus, 'muted'];
      rows.push({ label: 'Next round', text: nx[0], tone: nx[1] });
      if (slot && slot.preferredAt) rows.push({ label: 'Time they chose', text: calendarInvite.shownAt(slot.preferredAt), tone: 'accent' });
      if (slot && slot.note) rows.push({ label: 'Their note', text: slot.note });
    }
    // return { sections: [
    //   { kind: 'header', title: c.name, sub: interview ? interview.name : '' },
    //   { title: '', rows: rows }
    // ] };
    // The interview video, played right here once it is given (ui-factory's
    // details kind "video": a signed, short-lived play address + a mark per question).
    var video = (c.status === 'completed' || c.status === 'ended_early') ? await require('../../routes/recordings').videoSection(c, 'Interview video') : null;
    return { sections: [
      { kind: 'header', title: c.name, sub: interview ? interview.name : '' },
      video,
      { title: '', rows: rows }
    ].filter(Boolean) };
  }
});

// ROUNDS (2026-12-15): the candidate's page lists every time they were sent an
// interview — newest first — each opening its own popup (interview_invite_view:
// its video, its result, its timeline).
var ROUND_STATE = { invited: ['Not started yet', 'muted'], started: ['Recording now', 'accent'], completed: ['Finished', 'success'], ended_early: ['Ended early', 'warning'] };
var ROUND_RESULT = { pending: ['Pending', 'muted'], selected: ['Selected', 'success'], rejected: ['Rejected', 'danger'], on_hold: ['On hold', 'warning'], next_round: ['Next round', 'accent'] };
register({
  name: 'candidateRounds',
  event: 'listRows',
  description: 'Every interview the candidate was sent, newest first: when, where it stands, the video and the result.',
  execute: async function(ctx) {
    var c = ctx.record;
    if (!c) return { rows: [] };
    var list = await interviews.invitesOf(c.id);
    var names = {};
    var ids = list.map(function(i) { return i.interviewId; }).filter(Boolean);
    if (ids.length) (await factory.table('interviews').whereIn('id', ids).select('id', 'name')).forEach(function(i) { names[i.id] = i.name; });
    var n = list.length;
    return { rows: list.map(function(i, x) {
      var st = ROUND_STATE[i.status] || [i.status || '', 'muted'];
      var res = ROUND_RESULT[i.result || 'pending'] || [i.result, 'muted'];
      var done = i.status === 'completed' || i.status === 'ended_early';
      return {
        id: i.id,
        round: n - x, roundText: 'Round ' + (n - x),
        interview: names[i.interviewId] || '',
        sentAt: i.recordCreatedDate, sentText: when(i.recordCreatedDate),
        status: i.status, statusText: st[0], statusTone: st[1],
        video: done ? 'ready' : 'none', videoText: done ? 'Watch video' : 'Not yet', videoTone: done ? 'accent' : 'muted',
        result: i.result || 'pending', resultText: res[0], resultTone: res[1]
      };
    }) };
  }
});
