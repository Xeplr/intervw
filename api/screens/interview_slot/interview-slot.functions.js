// Functions for interview slot records — the code the "interview_slot_edit" screen's events run.
//
// Each is registered with @xeplr/actions under the EVENT it is for, and runs
// once the screen NAMES it — in interview-slot-edit.screen.json's "events", or in the
// designer (Configure UI → Flows → a step → Events). A screen naming a function
// nobody registered is refused when it is published, so register first.
//
// Load this file once at startup, before the screens: require it from the
// app's functions/index.js.
//
//   event          runs                                   return
//   beforeLoad     before records are read                nothing, or a narrower ctx.query
//   beforeSave     before a record is written             the values to save
//   afterSave      once it is saved                       (ignored)
//   beforeDelete   before a delete                        nothing
//   onError        when load / save / delete failed       (ignored)
//
// ctx: op, screenKey, screen, table, id, isNew (save), many (get), input (what the
//      UI sent, read-only), values (save), previous (save / delete: the row
//      before), result (afterSave), error (onError), query (beforeLoad), user,
//      tenant, knex, db() (this form's table, scoped), reject(message, { field })

var { register } = require('@xeplr/actions');

// register({
//   name: 'interview_slotBeforeSave',
//   event: 'beforeSave',
//   description: 'What it checks or changes, in one sentence — the designer shows it.',
//   execute: function(ctx) {
//     // ctx.reject('Explain what is wrong', { field: 'someField' })
//     return ctx.values;
//   }
// });


// FIRST VERSION (2026-12-23 morning), replaced the same day: it needed an interview
// with Round type "Live on Google Meet"; the person: no interview to make or set —
// "Next round" asks for the time directly. Kept as it was:
// THE CANDIDATE CHOOSES THE TIME OF A LIVE INTERVIEW (2026-12-23, approved by
// the person): a "Live on Google Meet" interview (the interview's Round type)
// has no questions and no video. Its link (/interview/<token>) shows this form
// instead of the recorder; it is saved through that link's own gate
// (routes/candidateForm.js, the candidate has no account). The recruiter then
// sends the Google Meet link and a calendar invite for the time chosen
// (candidateAction 'send_meet_invite').
//
// The time is a datetime field: the moment typed, kept as typed (no timezone),
// read as India time (IST) — the form says so (interviews/calendarInvite.js).
// 
// var factory = require('@xeplr/factory');
// var interviews = require('../../interviews');
// var calendarInvite = require('../../interviews/calendarInvite');
// 
// register({
//   name: 'ownInterviewSlot',
//   event: 'beforeSave',
//   description: 'From a live interview\'s link: ties the chosen time to that link\'s round and candidate, once, and only a time still to come.',
//   execute: async function(ctx) {
//     var user = ctx.user || {};
//     var values = Object.assign({}, ctx.values);
//     if (!user.candidateLink) ctx.reject('Only the candidate chooses the time, from their own link.');
//     if (!ctx.isNew) ctx.reject('You have already chosen a time.');
//     var invite = await factory.table('interview_invites').where({ id: user.inviteId, isActive: true }).first();
//     if (!invite || invite.status !== 'invited') ctx.reject('You have already chosen a time.');
//     var interview = await factory.table('interviews').where({ id: invite.interviewId }).first('roundType');
//     if (!interview || interview.roundType !== 'meet') ctx.reject('This interview is a video interview — there is no time to choose.');
//     var already = await ctx.db().where({ inviteId: invite.id }).first('id');
//     if (already) ctx.reject('You have already chosen a time.');
//     var at = calendarInvite.instantOf(values.preferredAt);
//     if (!at) ctx.reject('Choose a date and a time.', { field: 'preferredAt' });
//     if (at.getTime() < Date.now() + 60 * 60 * 1000) ctx.reject('Choose a time at least one hour from now.', { field: 'preferredAt' });
//     values.inviteId = invite.id;
//     values.candidateId = invite.candidateId;
//     values.note = String(values.note || '').trim().slice(0, 500) || null;
//     return values;
//   }
// });
// 
// register({
//   name: 'interviewSlotChosen',
//   event: 'afterSave',
//   description: 'Once the candidate chose a time: their round shows "Time chosen" and the time is on its timeline.',
//   execute: async function(ctx) {
//     var row = ctx.result || ctx.values || {};
//     var inviteId = row.inviteId || (ctx.values && ctx.values.inviteId);
//     if (!inviteId) return;
//     await factory.table('interview_invites').where({ id: inviteId, status: 'invited' }).update({ status: 'slot_chosen', recordModifiedDate: new Date() });
//     await interviews.addEvent(inviteId, 'slot-chosen', null, { at: calendarInvite.shownAt(row.preferredAt || ctx.values.preferredAt), note: (ctx.values && ctx.values.note) || undefined });
//     if (row.candidateId || ctx.values.candidateId) await interviews.touchCandidate(row.candidateId || ctx.values.candidateId);
//   }
// });

// THE NEXT ROUND'S TIME (2026-12-23, approved by the person): "Next round" on a
// candidate's round sends the "Choose interview slot" email at once — no
// interview to make or set. It makes an interview_slots row for that round with
// its own link (token, the interview link's address); the link shows this form,
// saved through that link's own gate (routes/candidateForm.js, the candidate has
// no account). The round's slotStatus follows: asked → chosen → sent, and the
// round's popup then offers "Send Google Meet invite" (candidateAction
// 'send_meet_invite': the Meet link + a calendar invite for that time).
//
// The time is a datetime field, kept as typed (no timezone), read as India time
// (IST) — the form says so (interviews/calendarInvite.js).

var email = require('@xeplr/email');
var { runAction, builtins } = require('@xeplr/actions');
var factory = require('@xeplr/factory');
var interviews = require('../../interviews');
var calendarInvite = require('../../interviews/calendarInvite');

var CHOOSE_SLOT_EMAIL = 'Choose interview slot';   // migrations-email/hirix_email_0005
// The fields the server keeps; a save from the link never changes them.
var KEPT = ['inviteId', 'candidateId', 'token', 'expiresAt'];

register({
  name: 'ownInterviewSlot',
  event: 'beforeSave',
  description: 'From the next round\'s link: the candidate chooses the time once, a time still to come; the link\'s round and candidate stay as they are.',
  execute: async function(ctx) {
    var user = ctx.user || {};
    if (!user.slotLink || !user.slotId) ctx.reject('Only the candidate chooses the time, from their own link.');
    if (ctx.isNew || String(ctx.id) !== String(user.slotId)) ctx.reject('This link chooses one time only.');
    var before = ctx.previous || await ctx.db().where({ id: user.slotId }).first();
    if (!before) ctx.reject('This link is not valid.');
    if (before.preferredAt) ctx.reject('You have already chosen a time.');
    var values = Object.assign({}, ctx.values);
    var at = calendarInvite.instantOf(values.preferredAt);
    if (!at) ctx.reject('Choose a date and a time.', { field: 'preferredAt' });
    if (at.getTime() < Date.now() + 60 * 60 * 1000) ctx.reject('Choose a time at least one hour from now.', { field: 'preferredAt' });
    KEPT.forEach(function(k) { values[k] = before[k]; });
    values.note = String(values.note || '').trim().slice(0, 500) || null;
    return values;
  }
});

register({
  name: 'interviewSlotChosen',
  event: 'afterSave',
  description: 'Once the candidate chose the time: their round shows "Time chosen" and the time is on its timeline.',
  execute: async function(ctx) {
    var slot = await ctx.db().where({ id: ctx.id || (ctx.result && ctx.result.id) }).first();
    if (!slot || !slot.preferredAt) return;
    await factory.table('interview_invites').where({ id: slot.inviteId }).update({ slotStatus: 'chosen' });
    await interviews.addEvent(slot.inviteId, 'slot-chosen', null, { at: calendarInvite.shownAt(slot.preferredAt), note: slot.note || undefined });
  }
});

/**
 * "Next round" pressed on a round (setCandidateResult): its time link and the
 * "Choose interview slot" email. Once per round: pressed again, nothing is sent
 * twice. → { sent: true } or { said: why not }.
 */
async function askForSlot(invite, system) {
  var company = (system.tenant && system.tenant.mtId1) || invite.mtId1 || null;
  var had = await factory.table('interview_slots').where({ inviteId: invite.id }).first();
  if (had) return { said: had.preferredAt ? 'they already chose ' + calendarInvite.shownAt(had.preferredAt) : 'the email to choose a time was already sent' };
  if (!invite.email) return { said: 'no email sent: this candidate has no email address' };
  var provider = String(process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  if (provider === 'smtp' && !(process.env.SMTP_HOST && process.env.SMTP_FROM)) return { said: 'no email sent: email is not set up yet — a Super Admin fills in the mail server in App settings' };
  var store = await email.initTemplates();
  if (!(await store.get(CHOOSE_SLOT_EMAIL, company || null))) return { said: 'no email sent: the email "' + CHOOSE_SLOT_EMAIL + '" no longer exists — add it again in Email templates' };
  var interview = await interviews.interviewById(invite.interviewId);
  var token = interviews.newToken();
  var expiresAt = interviews.addDays(interview && interview.linkDays);
  await factory.table('interview_slots').insert({ inviteId: invite.id, candidateId: invite.candidateId, token: token, expiresAt: expiresAt, preferredAt: null, note: null });
  var firm = company ? await system.knex('companies').where({ id: company }).first('name') : null;
  var mail = await email.renderTemplate(CHOOSE_SLOT_EMAIL, {
    name: invite.name, companyName: (firm && firm.name) || 'The hiring team', interviewName: (interview && interview.name) || '',
    link: interviews.linkFor({ token: token }),
    validUntil: expiresAt ? new Date(expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'further notice',
    message: ''
  }, { mtId1: company, strict: false });
  var res = await runAction(builtins.sendEmail, { to: [invite.email], subject: mail.subject, html: mail.html });
  if (res.status !== 'success') {
    // Not sent: the link is not kept, so Next round can be pressed again.
    await factory.table('interview_slots').where({ token: token }).update({ isActive: false });
    return { said: 'the email to choose a time could not be sent: ' + ((res.error && res.error.message) || 'the mail server refused it') };
  }
  await factory.table('interview_invites').where({ id: invite.id }).update({ slotStatus: 'asked' });
  await interviews.addEvent(invite.id, 'slot-asked', null, { by: system.user && (system.user.name || system.user.email) || '', to: invite.email });
  return { sent: true };
}

module.exports = { askForSlot: askForSlot, CHOOSE_SLOT_EMAIL: CHOOSE_SLOT_EMAIL };
