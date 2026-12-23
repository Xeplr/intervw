// Functions for interview rollout records — the code the "interview_rollout_edit" screen's events run.
//
// Each is registered with @xeplr/actions under the EVENT it is for, and runs
// once the screen NAMES it — in interview-rollout-edit.screen.json's "events", or in the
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
//
// THE INTERVIEW ROLLOUT (2026-12-15): one interview (the template) sent to
// many candidates at once. Saving a NEW rollout is "Send":
//   prepareRollout (beforeSave) — checks the interview, its questions, the
//     candidates and that mail is set up; refuses changing one already sent.
//   sendRollout (afterSave) — for each candidate: the interview, a new
//     private link (token), the extra questions, then the invitation mail
//     (the interview's "Invitation email", else the "Interview invitation" template, @xeplr/email's store: the company's
//     own copy from Email templates, else the one every company starts from,
//     migrations-email/; sent with @xeplr/actions' sendEmail through the
//     install's mail server). Counts what went out.

var { register, runAction, builtins } = require('@xeplr/actions');
var factory = require('@xeplr/factory');
var interviews = require('../../interviews');

// register({
//   name: 'interview_rolloutBeforeSave',
//   event: 'beforeSave',
//   description: 'What it checks or changes, in one sentence — the designer shows it.',
//   execute: function(ctx) {
//     // ctx.reject('Explain what is wrong', { field: 'someField' })
//     return ctx.values;
//   }
// });

var email = require('@xeplr/email');

// WHICH EMAIL: the interview's "Invitation email" (a template of the store,
// Email templates), else "Interview invitation" — the company's own copy
// first, else the default (migrations-email/hirix_email_0001_interview_invitation.sql).
var DEFAULT_INVITATION = 'Interview invitation';
function invitationOf(interview) { return (interview && interview.invitationEmail) || DEFAULT_INVITATION; }
// The "Remind" button's email (migrations-email/hirix_email_0003_reminder.sql);
// when a company has none, the reminder goes as the invitation, as before.
var REMINDER_EMAIL = 'Interview reminder';

/** The company's name, for the template's {{companyName}}. */
async function companyName(knex, mtId1) {
  var row = mtId1 ? await knex('companies').where({ id: mtId1 }).first('name') : null;
  return (row && row.name) || 'The hiring team';
}

function idsOf(v) {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  return String(v || '').split(',').map(function(s) { return s.trim(); }).filter(Boolean);
}

function day(d) {
  return d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'further notice';
}

function mailIsSetUp() {
  var provider = String(process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  return provider !== 'smtp' || Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
}

register({
  name: 'prepareRollout',
  event: 'beforeSave',
  description: 'Before an interview rollout is sent: the interview is open and has questions, the candidates exist and none is recording, and mail is set up. A rollout already sent cannot be changed.',
  execute: async function(ctx) {
    if (!ctx.isNew) ctx.reject('This rollout was already sent — make a new rollout to send again');
    var v = Object.assign({}, ctx.values);

    var interview = await factory.table('interviews').where({ id: v.interviewId, isActive: true }).first();
    if (!interview) ctx.reject('Pick an interview', { field: 'interviewId' });
    if (interview.status !== 'open') ctx.reject('"' + interview.name + '" is closed — open it first', { field: 'interviewId' });
    var asked = await factory.table('interview_questions').where({ interviewId: interview.id, isActive: true }).count({ n: '*' }).first();
    if (!asked || Number(asked.n) === 0) ctx.reject('"' + interview.name + '" has no questions yet — add them first', { field: 'interviewId' });

    var ids = idsOf(v.candidateIds);
    if (!ids.length) ctx.reject('Pick at least one candidate', { field: 'candidateIds' });
    var found = await factory.table('candidates').whereIn('id', ids).where({ isActive: true });
    if (found.length !== ids.length) ctx.reject('A candidate you picked no longer exists — pick again', { field: 'candidateIds' });
//     var busy = found.filter(function(c) { return c.status === 'started'; }).map(function(c) { return c.name; });
    // Rounds (interview_invites): a candidate recording any earlier round right now waits.
    var recording = await factory.table('interview_invites').whereIn('candidateId', ids).where({ status: 'started', isActive: true }).select('candidateId');
    var busy = found.filter(function(c) { return recording.some(function(x) { return x.candidateId === c.id; }); }).map(function(c) { return c.name; });
    if (busy.length) ctx.reject('Recording their interview right now: ' + busy.join(', ') + ' — wait until they finish', { field: 'candidateIds' });

    await refuseSend(interview, (ctx.tenant && ctx.tenant.mtId1) || null, function(m) { ctx.reject(m, { field: 'interviewId' }); });

    v.extraQuestions = String(v.extraQuestions || '').trim() || null;
    v.message = String(v.message || '').trim() || null;
    v.sentAt = new Date();
    v.sentCount = 0;
    v.notSent = null;
    return v;
  }
});

/**
 * Each candidate a new invite of this rollout — its own private link, the
 * extra questions — and the invitation mail. → { sent, notSent: [lines] }.
 * Used by the first send (sendRollout) and by "Add candidates" later.
 */
async function sendTo(r, interview, candidates, o) {
  var from = await companyName(o.knex, o.company);
  var sent = 0;
  var notSent = [];
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    // A new round: its own invite and link; the candidate's earlier rounds stay as they are.
    var change = await interviews.createInvite({
      candidateId: c.id, interviewId: interview.id, rolloutId: r.id, additionalQuestions: r.extraQuestions || null,
      expiresAt: interviews.addDays(interview.linkDays)
    });
    await interviews.addEvent(change.id, 'new-link', null, { by: o.by, note: 'Interview rollout' });
    var problem = await mailInvite(interview, c, change, r.message, from, o.company);
    if (problem) notSent.push(problem); else sent++;
  }
  return { sent: sent, notSent: notSent };
}

/** The invitation for one invite, sent. → null, or a line saying why it was not. */
// async function mailInvite(interview, c, invite, message, from, company) {
// The email is the interview's invitation, or `template` when given (the reminder).
async function mailInvite(interview, c, invite, message, from, company, template) {
  try {
    // strict: false — the message is optional (empty stays empty).
    // var mail = await email.renderTemplate(invitationOf(interview), {
    var mail = await email.renderTemplate(template || invitationOf(interview), {
      name: c.name, companyName: from, link: interviews.linkFor(invite), validUntil: day(invite.expiresAt), message: message || ''
    }, { mtId1: company, strict: false });
    // The system sender takes html only (no plain-text part).
    // await runAction(builtins.sendEmail, { to: [c.email], subject: mail.subject, html: mail.html });
    // runAction never throws: a mail that failed comes back as status 'failed' (2026-12-20).
    var res = await runAction(builtins.sendEmail, { to: [c.email], subject: mail.subject, html: mail.html });
    if (res.status !== 'success') throw new Error((res.error && res.error.message) || 'the mail server refused it');
    return null;
  } catch (err) {
    return c.name + ' <' + c.email + '>: ' + (err && err.message || 'could not be sent');
  }
}

/** What stops any send of this interview: mail not set up, its email gone. */
async function refuseSend(interview, company, reject) {
  if (!mailIsSetUp()) reject('Email is not set up yet — a Super Admin fills in the mail server in App settings');
  var store = await email.initTemplates();   // started at boot; this hands back the store
  if (!(await store.get(invitationOf(interview), company || null))) {
    reject('"' + interview.name + '" sends the email "' + invitationOf(interview) + '", which no longer exists — pick another on the interview');
  }
}

register({
  name: 'sendRollout',
  event: 'afterSave',
  description: 'Sends the rollout: each candidate gets the interview, a new private link, the extra questions and the invitation mail.',
  execute: async function(ctx) {
    if (!ctx.isNew) return;
    var r = Object.assign({}, ctx.result || {});
    r.id = r.id || ctx.id;
    var interview = await factory.table('interviews').where({ id: r.interviewId, isActive: true }).first();
    if (!interview) return;
    var company = (ctx.tenant && ctx.tenant.mtId1) || r.mtId1 || null;
    var candidates = await factory.table('candidates').whereIn('id', idsOf(r.candidateIds)).where({ isActive: true });
    var out = await sendTo(r, interview, candidates, { knex: ctx.knex, company: company, by: ctx.user && (ctx.user.name || ctx.user.email) || '' });
    await factory.table('interview_rollouts').where({ id: r.id }).update({ sentCount: out.sent, notSent: out.notSent.length ? out.notSent.join('\n') : null });
  }
});

// ── a rollout stays open: more candidates later, and a reminder ──────────
//
// One rollout per opening (the person's call, 2026-12-16): "Add candidates"
// on a sent rollout sends the same interview, message and extra questions to
// candidates not in it yet — ticked from the Candidates list, or typed in
// (name and email: a new candidate, or the one already on the list with that
// email). "Remind" sends the invitation again, with their same link, to those
// of this rollout who have not started and whose link still works.

var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

register({
  name: 'rolloutAddable',
  event: 'buttonOptions',
  description: 'The company\'s candidates not in this rollout yet — what "Add candidates" offers to tick.',
  execute: async function(ctx) {
    var r = ctx.record || {};
    var inIt = idsOf(r.candidateIds);
    var rows = await factory.table('candidates').select('id', 'name', 'email').orderBy('name');
    return rows.filter(function(c) { return inIt.indexOf(c.id) === -1; }).map(function(c) { return { id: c.id, label: c.name, sub: c.email || '' }; });
  }
});

register({
  name: 'addToRollout',
  event: 'button',
  description: 'Sends this rollout to more candidates: the ones ticked, and people typed in (a new candidate is made for an email not on the list). Only people not in it yet.',
  inputSchema: [{ name: 'candidateIds', type: 'array' }, { name: 'newPeople', type: 'array' }],
  execute: async function(o) {
    var system = o.system;
    var r = system.record;
    var interview = await factory.table('interviews').where({ id: r.interviewId, isActive: true }).first();
    if (!interview) system.reject('This rollout\'s interview no longer exists');
    if (interview.status !== 'open') system.reject('"' + interview.name + '" is closed — open it first');
    var company = (system.tenant && system.tenant.mtId1) || r.mtId1 || null;
    await refuseSend(interview, company, system.reject);

    var inIt = idsOf(r.candidateIds);
    var ids = idsOf(o.input.candidateIds);
    // People typed in: checked, then found by email or made.
    var typed = Array.isArray(o.input.newPeople) ? o.input.newPeople : [];
    for (var i = 0; i < typed.length; i++) {
      var name = String(typed[i].name || '').replace(/\s+/g, ' ').trim();
      var mail = String(typed[i].email || '').trim().toLowerCase();
      if (!name && !mail) continue;
      if (!name) system.reject('New candidate ' + (i + 1) + ': give their name', { field: 'newPeople' });
      if (!EMAIL_RE.test(mail)) system.reject('New candidate ' + (i + 1) + ': "' + mail + '" is not an email address', { field: 'newPeople' });
      var known = await factory.table('candidates').whereRaw('lower(email) = ?', [mail]).first('id');
      if (known) { ids.push(known.id); continue; }
      var made = await system.db('candidates').insert({ name: name, email: mail, status: 'invited', result: 'pending' }).returning('id');
      ids.push(made[0] && (made[0].id || made[0]));
    }
    ids = ids.filter(function(x, j) { return x && ids.indexOf(x) === j && inIt.indexOf(x) === -1; });
    if (!ids.length) system.reject('Tick a candidate or type one in — someone not in this rollout yet');

    var recording = await factory.table('interview_invites').whereIn('candidateId', ids).where({ status: 'started', isActive: true }).select('candidateId');
    var candidates = await factory.table('candidates').whereIn('id', ids).where({ isActive: true });
    var busy = candidates.filter(function(c) { return recording.some(function(x) { return x.candidateId === c.id; }); });
    if (busy.length) system.reject('Recording their interview right now: ' + busy.map(function(c) { return c.name; }).join(', ') + ' — wait until they finish');

    var out = await sendTo(r, interview, candidates, { knex: system.knex, company: company, by: system.user && (system.user.name || system.user.email) || '' });
    var notSent = [r.notSent].concat(out.notSent).filter(Boolean);
    await factory.table('interview_rollouts').where({ id: r.id }).update({
      candidateIds: inIt.concat(candidates.map(function(c) { return c.id; })).join(','),
      sentCount: (Number(r.sentCount) || 0) + out.sent,
      notSent: notSent.length ? notSent.join('\n') : null
    });
    var said = 'Sent to ' + out.sent + ' more' + (out.sent === 1 ? ' candidate' : ' candidates') + '.';
    if (out.notSent.length) said += ' Not sent: ' + out.notSent.join('; ');
    return { message: said };
  }
});

register({
  name: 'remindRollout',
  event: 'button',
  // description: 'Sends the invitation again, with their same link, to everyone in this rollout who has not started and whose link still works.',
  description: 'Sends the "Interview reminder" email (the invitation when there is none), with their same link, to everyone in this rollout who has not started and whose link still works.',
  // inputSchema: [{ name: 'note', type: 'string' }],
  // round (2026-12-22): "first" = the rollout page's Remind (Round 1 only); "later" = the
  // Other rounds page's (Round 2, 3… only). Left out: every round, as before.
  inputSchema: [{ name: 'note', type: 'string' }, { name: 'round', type: 'string', options: [
    { value: 'first', label: 'Round 1' }, { value: 'later', label: 'Other rounds' }] }],
  execute: async function(o) {
    var system = o.system;
    var r = system.record;
    var interview = await factory.table('interviews').where({ id: r.interviewId, isActive: true }).first();
    if (!interview) system.reject('This rollout\'s interview no longer exists');
    var round = String(o.input.round || '');
    var company = (system.tenant && system.tenant.mtId1) || r.mtId1 || null;
    await refuseSend(interview, company, system.reject);
    var now = Date.now();
    // var waiting = await factory.table('interview_invites').where({ rolloutId: r.id, status: 'invited', isActive: true });
    var waiting = (await factory.table('interview_invites').where({ rolloutId: r.id, status: 'invited', isActive: true }))
      .filter(function(i) {
        var first = !i.interviewId || i.interviewId === r.interviewId;
        return round === 'first' ? first : round === 'later' ? !first : true;
      });
    var live = waiting.filter(function(i) { return !i.expiresAt || new Date(i.expiresAt).getTime() > now; });
    var expired = waiting.length - live.length;
    if (!live.length) system.reject(expired ? 'Nobody to remind: the ' + expired + ' who have not started have links that expired — add them again for a new link' : 'Nobody to remind: everyone has started or finished');
    var people = {};
    (await factory.table('candidates').whereIn('id', live.map(function(i) { return i.candidateId; })).select('id', 'name', 'email')).forEach(function(c) { people[c.id] = c; });
    var from = await companyName(system.knex, company);
    var store = await email.initTemplates();
    var reminder = (await store.get(REMINDER_EMAIL, company || null)) ? REMINDER_EMAIL : null;
    var note = String(o.input.note || '').trim();
    var sent = 0;
    var notSent = [];
    // One press of Remind = one `run`, kept on each entry: the Details tab's Reminders shows a line per press (2026-12-20).
    var run = new Date(now).toISOString();
    var by = system.user && (system.user.name || system.user.email) || '';
    for (var i = 0; i < live.length; i++) {
      var c = people[live[i].candidateId];
      if (!c) continue;
      // var problem = await mailInvite(interview, c, live[i], note || r.message, from, company);
      // var problem = await mailInvite(interview, c, live[i], note || r.message, from, company, reminder);
      // A next round sent from this rollout is reminded with ITS interview (and no round 1 message) (2026-12-22).
      var own = live[i].interviewId && live[i].interviewId !== interview.id;
      var ofInvite = own ? (await factory.table('interviews').where({ id: live[i].interviewId }).first()) || interview : interview;
      var problem = await mailInvite(ofInvite, c, live[i], note || (own ? null : r.message), from, company, reminder);
      // if (problem) { notSent.push(problem); continue; }
      if (problem) {
        notSent.push(problem);
        // Why it was not sent, kept for the Reminders section: the reason without the "name <email>: " before it.
        await interviews.addEvent(live[i].id, 'remind-failed', null, { by: by, run: run, reason: problem.slice((c.name + ' <' + c.email + '>: ').length).slice(0, 200) });
        continue;
      }
      sent++;
      // await interviews.addEvent(live[i].id, 'reminded', null, { by: system.user && (system.user.name || system.user.email) || '' });
      await interviews.addEvent(live[i].id, 'reminded', null, { by: by, run: run });
    }
    var said = 'Reminded ' + sent + (sent === 1 ? ' candidate' : ' candidates') + '.';
    if (expired) said += ' ' + expired + ' with an expired link were left out — add them again for a new link.';
    if (notSent.length) said += ' Not sent: ' + notSent.join('; ');
    return { message: said };
  }
});

register({
  name: 'rolloutRows',
  event: 'listRows',
  description: 'The interview rollouts with what happened: when sent, to how many, how many finished, started or are still to do.',
  execute: async function(ctx) {
    var q = String((ctx.query && ctx.query.q) || '').trim().toLowerCase();
    var rows = await factory.table('interview_rollouts').orderBy('recordCreatedDate', 'desc');
    var names = {};
    (await factory.table('interviews').select('id', 'name')).forEach(function(i) { names[i.id] = i.name; });
//     var people = await factory.table('candidates').whereIn('rolloutId', rows.map(function(r) { return r.id; }).concat(['-'])).select('rolloutId', 'status');
    // var people = await factory.table('interview_invites').whereIn('rolloutId', rows.map(function(r) { return r.id; }).concat(['-'])).select('rolloutId', 'status');
    // Each rollout's own round only, not a next round sent from it (2026-12-22).
    var ivOf = {};
    rows.forEach(function(r) { ivOf[r.id] = r.interviewId; });
    var people = (await factory.table('interview_invites').whereIn('rolloutId', rows.map(function(r) { return r.id; }).concat(['-'])).select('rolloutId', 'status', 'interviewId'))
      .filter(function(p) { return !p.interviewId || p.interviewId === ivOf[p.rolloutId]; });
    var out = rows.map(function(r) {
      var mine = people.filter(function(p) { return p.rolloutId === r.id; });
      var done = mine.filter(function(p) { return p.status === 'completed' || p.status === 'ended_early'; }).length;
      var started = mine.filter(function(p) { return p.status === 'started'; }).length;
      var total = idsOf(r.candidateIds).length;
      return {
        id: r.id,
        interviewId: r.interviewId, interviewText: names[r.interviewId] || '',
        sentAt: r.sentAt, sentAtText: r.sentAt ? new Date(r.sentAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '',
        sentCount: r.sentCount, sentText: (Number(r.sentCount) || 0) + ' of ' + total,
        sentTone: Number(r.sentCount) === total ? 'success' : 'warning',
        doneCount: done, doneText: done + ' finished',
        waitingText: Math.max(mine.length - done - started, 0) + ' not yet' + (started ? ' · ' + started + ' recording' : '')
      };
    });
    if (q) out = out.filter(function(r) { return r.interviewText.toLowerCase().indexOf(q) !== -1; });
    return { rows: out };
  }
});

// What a sent rollout shows when its row is opened (interview_rollout_view's
// details control) — read only: the interview, when, and each candidate's state.
// register({
//   name: 'rolloutDetails',
//   event: 'recordDetails',
//   description: 'A sent rollout: the interview, when it went out, and where each candidate is now.',
//   execute: async function(ctx) {
// The Details of ONE round of a rollout (2026-12-22): Round 1 is the rollout's
// own interview (rolloutDetails, the rollout page); Round 2, 3… are the Other
// rounds page's (roundDetails), each the same boxes as Round 1, its header
// saying which round of which rollout. ivId = that round's interview.
async function detailsOfRound(ctx, ivId, roundNo) {
  {
    var r = ctx.record || {};
    var interview = r.interviewId ? await factory.table('interviews').where({ id: r.interviewId }).first() : null;
    var isFirst = ivId === r.interviewId;
    var rolloutInterview = interview;
    if (!isFirst) interview = await factory.table('interviews').where({ id: ivId }).first();
    // An invite of this round: Round 1's are the rollout's interview (older rows have none).
    var mineOf = function(i) { return isFirst ? (!i.interviewId || i.interviewId === ivId) : i.interviewId === ivId; };
    // var ids = idsOf(r.candidateIds);
    // A later round's candidates are the people it was sent to.
    var roundSent = isFirst ? [] : await factory.table('interview_invites').where({ rolloutId: r.id, interviewId: ivId }).orderBy('recordCreatedDate').select('candidateId', 'recordCreatedDate');
    var ids = isFirst ? idsOf(r.candidateIds) : roundSent.map(function(i) { return i.candidateId; }).filter(function(id, at, all) { return all.indexOf(id) === at; });
    // A next round mail that failed is kept in notSent as "[<interview>] …" (sendNextRound).
    var tag = interview ? '[' + interview.name + '] ' : '';
    var failedLines = String(r.notSent || '').split('\n').filter(Boolean)
      .filter(function(l) { return isFirst ? l.charAt(0) !== '[' : (tag && l.indexOf(tag) === 0); });
//     var people = ids.length ? await factory.table('candidates').whereIn('id', ids).select('id', 'name', 'email', 'status', 'rolloutId') : [];
    // This rollout's own round of each candidate (interview_invites), so a later round does not change it.
    var people = ids.length ? await factory.table('candidates').whereIn('id', ids).select('id', 'name', 'email') : [];
    // var rounds = await factory.table('interview_invites').where({ rolloutId: r.id }).select('candidateId', 'status');
    var rounds = (await factory.table('interview_invites').where({ rolloutId: r.id }).select('candidateId', 'status', 'interviewId'))
      // .filter(function(i) { return !i.interviewId || i.interviewId === r.interviewId; });
      .filter(mineOf);
    people.forEach(function(p) { var x = rounds.find(function(i) { return i.candidateId === p.id; }); p.status = x ? x.status : 'invited'; p.rolloutId = r.id; });
    var STATE = {
      completed: { text: 'Finished', tone: 'success' },
      ended_early: { text: 'Ended early', tone: 'warning' },
      started: { text: 'Recording now', tone: 'accent' },
      invited: { text: 'Not started yet', tone: 'muted' }
    };
    var total = ids.length;
    // var sent = Number(r.sentCount) || 0;
    var sent = isFirst ? (Number(r.sentCount) || 0) : Math.max(total - failedLines.length, 0);
    var when = function(d) { return new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
    var sections = [{
      kind: 'header',
      // title: interview ? interview.name : 'Interview',
      // title: (isFirst ? '' : 'Round ' + roundNo + ' — ') + (interview ? interview.name : 'Interview'),
      // Round 1 says so too (2026-12-22).
      title: 'Round ' + roundNo + ' — ' + (interview ? interview.name : 'Interview'),
      badges: [{ text: 'Sent to ' + sent + ' of ' + total, tone: sent === total ? 'success' : 'warning' }],
      // sub: r.sentAt ? 'Sent on ' + new Date(r.sentAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
      sub: isFirst ? (r.sentAt ? 'Sent on ' + when(r.sentAt) : '')
        : 'Round ' + roundNo + ' of ' + (rolloutInterview ? rolloutInterview.name : 'this rollout') + (roundSent.length ? ' · First sent on ' + when(roundSent[0].recordCreatedDate) : '')
    // }, {
    //   title: 'Candidates',
    //   rows: people.map(function(p) {
    //     // A candidate sent again in a later rollout is no longer this one's.
    //     var s = p.rolloutId === r.id ? (STATE[p.status] || { text: p.status || '', tone: 'muted' }) : { text: 'Moved to a later rollout', tone: 'muted' };
    //     return { label: p.name + (p.email ? ' · ' + p.email : ''), text: s.text, tone: s.tone };
    //   })
    // }];
    // Details is about the rollout: how many candidates and where they are, as
    // counts. Each candidate (name, email, status, video, result) is the
    // Results tab's, so it is not listed twice (2026-12-19).
    // }, {
    //   title: 'Candidates',
    //   rows: (function() {
    //     var count = function(st) { return people.filter(function(p) { return p.status === st; }).length; };
    //     var rows = [{ label: 'In this rollout', text: String(people.length) }];
    //     rows.push({ label: 'Gave interview', text: String(count('completed')), tone: 'success' });
    //     if (count('ended_early')) rows.push({ label: 'Ended early', text: String(count('ended_early')), tone: 'warning' });
    //     if (count('started')) rows.push({ label: 'Recording now', text: String(count('started')), tone: 'accent' });
    //     rows.push({ label: 'Not started yet', text: String(count('invited')), tone: 'muted' });
    //     rows.push({ label: 'Each candidate', text: 'See the Results tab' });
    //     return rows;
    //   })()
    // }];
    // The rollout in counts (2026-12-19): Emails, Interview, Questions. Each
    // candidate's own row (video, result, feedback) is the Results tab's.
    }];
    // var invites = await factory.table('interview_invites').where({ rolloutId: r.id }).select('id', 'candidateId', 'status', 'expiresAt', 'recordCreatedDate');
    // startedAt / finishedAt too: each reminder's "Not reminded" says how things stood at that press (2026-12-22).
    // var invites = await factory.table('interview_invites').where({ rolloutId: r.id }).select('id', 'candidateId', 'status', 'expiresAt', 'startedAt', 'finishedAt', 'recordCreatedDate');
    // The counts are this rollout's own round; reminders cover every round sent from it (2026-12-22).
    var allInvites = await factory.table('interview_invites').where({ rolloutId: r.id }).select('id', 'candidateId', 'interviewId', 'status', 'expiresAt', 'startedAt', 'finishedAt', 'recordCreatedDate');
    // var invites = allInvites.filter(function(i) { return !i.interviewId || i.interviewId === r.interviewId; });
    var invites = allInvites.filter(mineOf);
    // A retake is another invite in the same rollout: a candidate counts by the newest.
    var latest = {};
    invites.forEach(function(i) { var x = latest[i.candidateId]; if (!x || new Date(i.recordCreatedDate) > new Date(x.recordCreatedDate)) latest[i.candidateId] = i; });
    var now = Object.keys(latest).map(function(id) { return latest[id]; });
    // interview_events has no isActive column, so it is read company-scoped like interviews.eventsOf.
    // var events = allInvites.length ? await interviews.scoped(ctx.knex('interview_events')).whereIn('inviteId', allInvites.map(function(i) { return i.id; }))
    // This round's own reminders: each round has its own Remind (2026-12-22).
    var events = invites.length ? await interviews.scoped(ctx.knex('interview_events')).whereIn('inviteId', invites.map(function(i) { return i.id; })).whereIn('kind', ['reminded', 'remind-failed', 'new-link']).orderBy('recordCreatedDate').select('inviteId', 'kind', 'detail', 'recordCreatedDate') : [];
    var whoOf = {};
    // invites.forEach(function(i) { whoOf[i.id] = i.candidateId; });
    allInvites.forEach(function(i) { whoOf[i.id] = i.candidateId; });
    var reminded = {}, retake = {}, remindFailed = {}, presses = [];
    events.forEach(function(e) {
      var d = e.detail;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { d = {}; } }
      if (e.kind === 'reminded') reminded[whoOf[e.inviteId]] = true;
      if (e.kind === 'remind-failed') remindFailed[whoOf[e.inviteId]] = (d && d.reason) || 'unknown reason';
      if (e.kind === 'reminded' || e.kind === 'remind-failed') {
        // Entries of one press share a `run`; older ones have none, so they belong
        // together when close in time, and the same invite again is a new press.
        var run = (d && d.run) || null;
        var at = new Date(e.recordCreatedDate);
        var p = presses[presses.length - 1];
        if (!p || p.run !== run || (!run && (at - p.last > 120000 || p.invites[e.inviteId]))) {
          p = { run: run, at: run ? new Date(run) : at, sent: 0, failed: 0, invites: {} };
          presses.push(p);
        }
        p.last = at;
        p.invites[e.inviteId] = true;
        if (e.kind === 'reminded') p.sent++; else p.failed++;
      }
      // The first link a rollout sends is noted 'Interview rollout'; any other new link is a retake.
      if (e.kind === 'new-link' && !(d && d.note === 'Interview rollout')) retake[whoOf[e.inviteId]] = true;
    });
    var n = function(st) { return now.filter(function(i) { return i.status === st; }).length; };
    var notSentCount = Math.max(total - sent, 0);
    if (!isFirst) notSentCount = failedLines.length;
    var remindedCount = Object.keys(reminded).length;
    // sections.push({ title: 'Emails', rows: [
    //   { label: 'To send', text: String(total), tone: 'info' },
    //   { label: 'Sent', text: String(sent), tone: 'success' },
    //   { label: 'Not sent', text: String(notSentCount), tone: notSentCount ? 'danger' : 'muted' },
    //   { label: 'Reminded', text: String(remindedCount), tone: remindedCount ? 'violet' : 'muted' }
    // ] });
    // var iv = [{ label: 'Gave interview', text: String(n('completed')), tone: 'success' }];
    // if (n('ended_early')) iv.push({ label: 'Ended early', text: String(n('ended_early')), tone: 'warning' });
    // if (n('started')) iv.push({ label: 'Recording now', text: String(n('started')), tone: 'accent' });
    // iv.push({ label: 'Not given yet', text: String(n('invited')), tone: n('invited') ? 'warning' : 'muted' });
    // iv.push({ label: 'Retake sent', text: String(Object.keys(retake).length), tone: Object.keys(retake).length ? 'info' : 'muted' });
    // sections.push({ title: 'Interview', rows: iv });
    // var asked = interview ? await factory.table('interview_questions').where({ interviewId: interview.id, isActive: true }).count('id as c').first() : null;
    // var extraCount = String(r.extraQuestions || '').split('\n').map(function(l) { return l.trim(); }).filter(Boolean).length;
    // sections.push({ title: 'Questions', rows: [
    //   { label: 'Interview questions', text: String(asked ? Number(asked.c) : 0) },
    //   { label: 'Extra questions', text: extraCount ? String(extraCount) : '—' }
    // ] });
    // Each line whole, with no label, so the words and the number take the
    // tone together (a details row colours its text, not its label) (2026-12-19).
    // var line = function(count, words, tone) { return { text: count + ' — ' + words, tone: tone }; };
    // The words first, then the number (2026-12-19).
    // var line = function(count, words, tone) { return { text: words + ': ' + count, tone: tone }; };
    // The words in the label column, the numbers in one line, coloured (2026-12-19).
    var line = function(count, words, tone) { return { label: words, text: String(count), tone: tone }; };
    sections.push({ title: 'Emails', rows: [
      line(total, 'Total candidates', 'info'),
      line(sent, 'Mail sent', 'success'),
      line(notSentCount, 'Mail not sent', 'danger'),
      line(remindedCount, 'Reminder sent', 'violet')
    ] });
    // Reminders (2026-12-20): each press of Remind, newest first - the day, the
    // time, how many it went to - then how many never got one, and why.
    var howMany = function(x) { return x + (x === 1 ? ' candidate' : ' candidates'); };
    // var remindRows = presses.slice().reverse().map(function(p) {
    //   return {
    //     label: p.at.toLocaleDateString('en-GB', { weekday: 'long' }) + ', ' + p.at.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    //     text: 'Sent to ' + howMany(p.sent) + (p.failed ? ' (' + p.failed + ' failed)' : ''),
    //     tone: p.failed ? 'warning' : 'violet'
    //   };
    // });
    // Each press of Remind gets its own "Not reminded" line under it (2026-12-22):
    // who was in the rollout at that moment and got no reminder in that press, and
    // why, as things stood then. A candidate added later is not counted in it.
    var remindRows = [];
    presses.slice().reverse().forEach(function(p) {
      remindRows.push({
        label: p.at.toLocaleDateString('en-GB', { weekday: 'long' }) + ', ' + p.at.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        text: 'Sent to ' + howMany(p.sent) + (p.failed ? ' (' + p.failed + ' failed)' : ''),
        tone: p.failed ? 'warning' : 'violet'
      });
      // The moment that press finished: its last mail.
      var t = Math.max(p.at.getTime(), p.last ? p.last.getTime() : 0);
      var thenWhy = {}, left = 0;
      ids.forEach(function(id) {
        // The candidate's newest link that already existed at that press.
        var i = null;
        invites.forEach(function(x) { if (x.candidateId === id && new Date(x.recordCreatedDate).getTime() <= t && (!i || new Date(x.recordCreatedDate) > new Date(i.recordCreatedDate))) i = x; });
        if (!i || p.invites[i.id]) return;
        var at = function(v) { return v && new Date(v).getTime() <= t; };
        // No time kept (older rows): the status as it is now.
        var done = i.status === 'completed' || i.status === 'ended_early';
        var reason = (at(i.finishedAt) || (done && !i.finishedAt)) ? (i.status === 'ended_early' ? 'ended the interview early' : 'already gave the interview')
          : (at(i.startedAt) || (i.status === 'started' && !i.startedAt)) ? 'was recording'
          : at(i.expiresAt) ? 'link expired'
          : 'not reminded';
        thenWhy[reason] = (thenWhy[reason] || 0) + 1;
        left++;
      });
      remindRows.push({
        label: 'Not reminded',
        text: howMany(left) + (left ? ' (' + Object.keys(thenWhy).map(function(k) { return thenWhy[k] + ' ' + k; }).join(', ') + ')' : ''),
        tone: left ? 'warning' : 'muted'
      });
    });
    if (!remindRows.length) remindRows.push({ label: 'Reminder', text: 'No reminder sent yet', tone: 'muted' });
    var why = {};
    var missed = ids.filter(function(id) { return !reminded[id]; });
    missed.forEach(function(id) {
      var i = latest[id];
      var reason = !i ? 'no interview link'
        : i.status === 'completed' ? 'already gave the interview'
        : i.status === 'ended_early' ? 'ended the interview early'
        : i.status === 'started' ? 'recording now'
        : remindFailed[id] ? 'mail failed: ' + remindFailed[id]
        : i.expiresAt && new Date(i.expiresAt).getTime() <= Date.now() ? 'link expired'
        : presses.length ? 'added after the last reminder'
        : 'Remind not pressed yet';
      why[reason] = (why[reason] || 0) + 1;
    });
    // One overall "Not reminded" line replaced by one under each reminder (2026-12-22).
    // remindRows.push({
    //   label: 'Not reminded',
    //   text: howMany(missed.length) + (missed.length ? ' (' + Object.keys(why).map(function(k) { return why[k] + ' ' + k; }).join(', ') + ')' : ''),
    //   tone: missed.some(function(id) { return remindFailed[id]; }) ? 'danger' : missed.length ? 'warning' : 'muted'
    // });
    sections.push({ title: 'Reminders', rows: remindRows });
    var iv = [line(n('completed'), 'Gave interview', 'success')];
    if (n('ended_early')) iv.push(line(n('ended_early'), 'Ended early', 'danger'));
    if (n('started')) iv.push(line(n('started'), 'Recording now', 'accent'));
    iv.push(line(n('invited'), 'Not given yet', 'warning'));
    iv.push(line(Object.keys(retake).length, 'Retake sent', 'info'));
    sections.push({ title: 'Interview', rows: iv });
    // The interview's own questions, in their order; the extra ones have their own section.
    var asked = interview ? await factory.table('interview_questions').where({ interviewId: interview.id, isActive: true }).orderBy([{ column: 'position' }, { column: 'recordCreatedDate' }]).select('question') : [];
    sections.push({ title: 'Questions', rows: [{ label: 'Interview questions', text: String(asked.length) }]
      .concat(asked.map(function(q, i) { return { label: 'Q' + (i + 1), text: String(q.question || '') }; })) });
    // var extra = String(r.extraQuestions || '').split('\n')
    // A later round is sent without the rollout's extra questions (sendNextRound).
    var extra = String(isFirst ? (r.extraQuestions || '') : '').split('\n').map(function(l) { return l.trim(); }).filter(Boolean);
    // if (extra.length) sections.push({ title: 'Extra questions', rows: extra.map(function(q, i) { return { label: 'Q' + (i + 1), text: q.replace(/^\d+[.)]\s*/, '') }; }) });
    // Both boxes always show; an empty one says so (2026-12-20).
    sections.push({ title: 'Extra questions', rows: extra.length
      ? extra.map(function(q, i) { return { label: 'Q' + (i + 1), text: q.replace(/^\d+[.)]\s*/, '') }; })
      : [{ text: 'No extra questions', tone: 'muted' }] });
    // if (r.message) sections.push({ title: 'Message in the mail', rows: [{ label: 'Message', text: r.message }] });
    // if (r.message) sections.push({ title: 'Message in the invitation email', rows: [{ label: 'Message', text: r.message }] });
    // sections.push({ title: 'Message in the invitation email', rows: [r.message ? { label: 'Message', text: r.message } : { text: 'No message', tone: 'muted' }] });
    // if (r.notSent) sections.push({ title: 'Mail not sent', rows: [{ label: 'Not sent', text: r.notSent, tone: 'danger' }] });
    // A later round's mail goes without the rollout's message (sendNextRound).
    var message = isFirst ? r.message : null;
    sections.push({ title: 'Message in the invitation email', rows: [message ? { label: 'Message', text: message } : { text: 'No message', tone: 'muted' }] });
    if (failedLines.length) sections.push({ title: 'Mail not sent', rows: [{ label: 'Not sent', text: failedLines.join('\n'), tone: 'danger' }] });
    // THE NEXT ROUNDS sent from this rollout (2026-12-22): Round 2, 3… in the
    // order the interviews name each other - how many got the mail, where they
    // are, and that round's questions. Each candidate's own rounds (video,
    // result) are on their page.
    // The later rounds moved to the "Other rounds" popup (roundDetails, 2026-12-22): this page is Round 1.
    // var later = allInvites.filter(function(i) { return i.interviewId && i.interviewId !== r.interviewId; });
    var later = [];
    if (later.length) {
      var order = [];
      var at = interview;
      while (at && at.nextInterviewId && order.indexOf(at.nextInterviewId) === -1 && at.nextInterviewId !== r.interviewId) {
        order.push(at.nextInterviewId);
        at = await factory.table('interviews').where({ id: at.nextInterviewId }).first();
      }
      // Rounds sent before a link was changed still show, after the chain.
      later.forEach(function(i) { if (order.indexOf(i.interviewId) === -1) order.push(i.interviewId); });
      for (var ri = 0; ri < order.length; ri++) {
        var mine = later.filter(function(i) { return i.interviewId === order[ri]; });
        if (!mine.length) continue;
        var riv = await factory.table('interviews').where({ id: order[ri] }).first('name');
        var count = function(st) { return mine.filter(function(i) { return st.indexOf(i.status) !== -1; }).length; };
        var qs = await factory.table('interview_questions').where({ interviewId: order[ri], isActive: true }).orderBy([{ column: 'position' }, { column: 'recordCreatedDate' }]).select('question');
        sections.push({ title: 'Round ' + (ri + 2) + ' — ' + (riv ? riv.name : 'Interview'), rows: [
          line(mine.length, 'Next round mail sent', 'violet'),
          line(count(['completed', 'ended_early']), 'Gave interview', 'success'),
          line(count(['invited']), 'Not given yet', 'warning'),
          { label: 'Questions', text: String(qs.length) }
        ].concat(qs.map(function(q, i) { return { label: 'Q' + (i + 1), text: String(q.question || '') }; })) });
      }
    }
    return { sections: sections };
  }
// });
}

register({
  name: 'rolloutDetails',
  event: 'recordDetails',
  description: 'A sent rollout: the interview, when it went out, and where each candidate is now.',
  execute: async function(ctx) {
    var r = ctx.record || {};
    return detailsOfRound(ctx, r.interviewId, 1);
  }
});

// The rollout's Results tab (interview_rollout_view): its candidates, where
// each is, the result given, and a link to watch the video on the
// candidate's own page (a new tab). A row opens the candidate_result popup,
// whose buttons (setCandidateResult) save the result on the candidate.
var RESULT_SHOWN = {
  pending: { text: 'Pending', tone: 'muted' }, selected: { text: 'Selected', tone: 'success' },
  rejected: { text: 'Rejected', tone: 'danger' }, on_hold: { text: 'On hold', tone: 'warning' },
  next_round: { text: 'Next round', tone: 'accent' }
};
// register({
//   name: 'rolloutCandidates',
//   event: 'listRows',
//   description: 'The candidates of one rollout: their state, their result and a link to their video.',
//   execute: async function(ctx) {
// The Results rows of ONE round of a rollout (2026-12-22): Round 1 is the
// rollout's own interview (rolloutCandidates); a later round is the "Other
// rounds" popup's (roundCandidates). ivId = that round's interview; order =
// the rollout's rounds (roundOrder), for "Next round · sent".
async function roundRows(ctx, ivId, order) {
  {
    var r = ctx.record;
    if (!r) return { rows: [] };
    var q = String((ctx.query && ctx.query.q) || '').trim().toLowerCase();
//     var people = await factory.table('candidates').where({ rolloutId: r.id }).orderBy('name');
    // This rollout's rounds (interview_invites) with the candidate's name; a row is the invite.
    // var invites = await factory.table('interview_invites').where({ rolloutId: r.id });
    // A row is this rollout's own round; a next round (another interview, same rollout) shows on the candidate's page (2026-12-22).
    var allInvites = await factory.table('interview_invites').where({ rolloutId: r.id });
    // var invites = allInvites.filter(function(i) { return !i.interviewId || i.interviewId === r.interviewId; });
    var invites = allInvites.filter(function(i) { return ivId === r.interviewId ? (!i.interviewId || i.interviewId === ivId) : i.interviewId === ivId; });
    var names = {};
    (invites.length ? await factory.table('candidates').whereIn('id', invites.map(function(i) { return i.candidateId; })).select('id', 'name', 'email') : [])
      .forEach(function(p) { names[p.id] = p; });
    var people = invites.map(function(i) { var p = names[i.candidateId] || {}; return Object.assign({}, i, { name: p.name || '', email: p.email || '' }); })
      .sort(function(a, b) { return a.name.localeCompare(b.name); });
    // The details form each candidate filled before the video (candidate_profiles),
    // shown as columns of the Results tab (2026-12-22). One per person; the newest wins.
    var profileOf = {};
    (invites.length ? await factory.table('candidate_profiles').whereIn('candidateId', invites.map(function(i) { return i.candidateId; })).orderBy('recordCreatedDate').select('candidateId', 'contactNumber', 'collegeName', 'course', 'dateOfBirth', 'address', 'resume') : [])
      .forEach(function(f) { profileOf[f.candidateId] = f; });
    var dob = function(v) {
      if (!v) return '';
      var d = v instanceof Date ? v : new Date(String(v).slice(0, 10) + 'T00:00:00');
      return isNaN(d) ? String(v) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    };
    // A stored file is "<folder>/<id>__<name>": the name the candidate uploaded.
    var fileName = function(v) { var s = String(v || '').split('/').pop(); var at = s.indexOf('__'); return at === -1 ? s : s.slice(at + 2); };
    var origin = '';
    try { origin = new URL(String(process.env.INTERVIEW_LINK_URL)).origin; } catch (_) { origin = ''; }
    var STATE = { completed: 'Finished', ended_early: 'Ended early', started: 'Recording now', invited: 'Not started yet' };
    // Who was sent the next round from this rollout (sendNextRound): "Next round · mail sent" (2026-12-22).
    // var nextSent = {};
    // (await factory.table('interview_rollouts').where({ fromRolloutId: r.id }).select('candidateIds'))
    //   .forEach(function(x) { idsOf(x.candidateIds).forEach(function(id) { nextSent[id] = true; }); });
    // The next round is in this same rollout now: an invite for another interview.
    var nextSent = {};
    // allInvites.forEach(function(i) { if (i.interviewId && i.interviewId !== r.interviewId) nextSent[i.candidateId] = true; });
    // Sent a LATER round than this one (2026-12-22).
    var here = order.indexOf(ivId);
    allInvites.forEach(function(i) { if (i.interviewId && order.indexOf(i.interviewId) > here) nextSent[i.candidateId] = true; });
    var officeSent = {};
    (invites.length ? await interviews.scoped(ctx.knex('interview_events')).whereIn('inviteId', invites.map(function(i) { return i.id; })).where({ kind: 'office-interview-sent' }).select('inviteId') : [])
      .forEach(function(e) { officeSent[e.inviteId] = true; });
    var rows = people.map(function(p) {
      var res = RESULT_SHOWN[p.result || 'pending'] || { text: p.result, tone: 'muted' };
      if (p.result === 'next_round' && nextSent[p.candidateId]) res = { text: 'Next round · sent', tone: res.tone };
      // A Selected candidate sent the office interview email (candidateAction, 2026-12-22).
      if (p.result === 'selected' && officeSent[p.id]) res = { text: 'Selected · Office interview sent', tone: res.tone };
      // Next round = a live interview on Google Meet (2026-12-23): where its time stands.
      var NEXT_TIME = { asked: 'Next round · Choosing time', chosen: 'Next round · Time chosen', sent: 'Next round · Meet invite sent' };
      if (p.result === 'next_round' && NEXT_TIME[p.slotStatus]) res = { text: NEXT_TIME[p.slotStatus], tone: res.tone };
      var hasVideo = (p.status === 'completed' || p.status === 'ended_early') && origin;
      var f = profileOf[p.candidateId] || {};
      return {
        id: p.id,
        name: p.name, email: p.email,
        // The details form's answers ('' when the form is not filled yet).
        contactNumber: f.contactNumber || '', collegeName: f.collegeName || '', course: f.course || '',
        dateOfBirth: f.dateOfBirth || '', dateOfBirthText: dob(f.dateOfBirth),
        address: f.address || '', resume: f.resume ? fileName(f.resume) : '',
        // A long address made rows very tall: the table shows its start (2026-12-22); all of it is on the candidate's profile.
        addressText: (function(a) { a = String(a || '').replace(/\s+/g, ' ').trim(); return a.length > 40 ? a.slice(0, 38).trim() + '…' : a; })(f.address),
        // "Open resume" in the row's menu: a signed address the new tab opens (routes/recordings.js).
        resumeUrl: f.resume ? require('../../routes/recordings').resumeLink(f.resume, interviews.mtOf(p)) : '',
        // Only Open resume (2026-12-22): no separate Download in the menu; the browser's PDF viewer has its own.
        // resumeDownloadUrl: f.resume ? require('../../routes/recordings').resumeLink(f.resume, interviews.mtOf(p)) + '?download=1' : '',
        candidateId: p.candidateId,
        status: p.status, statusText: STATE[p.status] || p.status || '',
        result: p.result || 'pending', resultText: res.text, resultTone: res.tone,
        // The team's feedback, the small line under the result (2026-12-19).
        feedback: p.feedback || '',
        videoUrl: hasVideo ? origin + '/candidates/' + p.id : '',
        // The "Interview video" column: the row opens the result popup, which plays it.
        video: hasVideo ? 'ready' : 'none', videoText: hasVideo ? 'Watch video' : 'Not yet', videoTone: hasVideo ? 'accent' : 'muted'
      };
    });
    if (q) rows = rows.filter(function(x) { return (x.name + ' ' + x.email).toLowerCase().indexOf(q) !== -1; });
    // return { rows: rows };
    // The KPI cards over the Results list (2026-12-19): a count per card, and
    // a card clicked (ctx.query.kpi) shows only its candidates.
    var KPI = {
      // The result cards (2026-12-19).
      selected: function(x) { return x.result === 'selected'; },
      rejected: function(x) { return x.result === 'rejected'; },
      next_round: function(x) { return x.result === 'next_round'; },
      on_hold: function(x) { return x.result === 'on_hold'; },
      not_started: function(x) { return x.status === 'invited'; },
      // gave: function(x) { return x.status === 'completed'; },
      // Gave interview = finished or ended early: both gave it (2026-12-22).
      gave: function(x) { return x.status === 'completed' || x.status === 'ended_early'; },
      ended_early: function(x) { return x.status === 'ended_early'; },
      total: function() { return true; }
    };
    // "On hold / Retake" (2026-12-19): on hold, or a candidate sent a retake in
    // this rollout (a new link other than the rollout's own first one) - all their rounds.
    var retakeOf = {};
    var newLinks = invites.length ? await interviews.scoped(ctx.knex('interview_events')).whereIn('inviteId', invites.map(function(i) { return i.id; })).where({ kind: 'new-link' }).select('inviteId', 'detail') : [];
    newLinks.forEach(function(e) {
      var d = e.detail;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { d = {}; } }
      if (d && d.note === 'Interview rollout') return;
      var inv = invites.find(function(i) { return i.id === e.inviteId; });
      if (inv) retakeOf[inv.candidateId] = true;
    });
    KPI.hold_retake = function(x) { return x.result === 'on_hold' || Boolean(retakeOf[x.candidateId]); };
    // var kpis = {};
    // Object.keys(KPI).forEach(function(k) { kpis[k] = rows.filter(KPI[k]).length; });
    // var kpi = String((ctx.query && ctx.query.kpi) || '');
    // if (KPI[kpi]) rows = rows.filter(KPI[kpi]);
    // Each candidate counts ONCE (2026-12-22), by their newest link in this
    // rollout: a retake's older link is not counted again. A card clicked
    // shows those candidates (Total: all of them, once each).
    var newest = {};
    invites.forEach(function(i) { var x = newest[i.candidateId]; if (!x || new Date(i.recordCreatedDate) > new Date(x.recordCreatedDate)) newest[i.candidateId] = i; });
    var once = rows.filter(function(x) { return newest[x.candidateId] && newest[x.candidateId].id === x.id; });
    var kpis = {};
    Object.keys(KPI).forEach(function(k) { kpis[k] = once.filter(KPI[k]).length; });
    var kpi = String((ctx.query && ctx.query.kpi) || '');
    if (KPI[kpi]) rows = once.filter(KPI[kpi]);
    return { rows: rows, kpis: kpis };
  }
// });
}

// A rollout's rounds, in order (2026-12-22): its own interview first, then
// each next round in the order the interviews name each other
// (nextInterviewId), then any round sent before a link was changed. Only
// rounds somebody was sent are listed after the first.
async function roundOrder(r) {
  var sentIds = (await factory.table('interview_invites').where({ rolloutId: r.id }).select('interviewId'))
    .map(function(i) { return i.interviewId; }).filter(Boolean);
  var order = [r.interviewId];
  var at = r.interviewId ? await factory.table('interviews').where({ id: r.interviewId }).first() : null;
  while (at && at.nextInterviewId && order.indexOf(at.nextInterviewId) === -1) {
    if (sentIds.indexOf(at.nextInterviewId) !== -1) order.push(at.nextInterviewId);
    at = await factory.table('interviews').where({ id: at.nextInterviewId }).first();
  }
  sentIds.forEach(function(id) { if (order.indexOf(id) === -1) order.push(id); });
  return order;
}

register({
  name: 'rolloutCandidates',
  event: 'listRows',
  description: 'The candidates of one rollout: their state, their result and a link to their video.',
  execute: async function(ctx) {
    if (!ctx.record) return { rows: [] };
    return roundRows(ctx, ctx.record.interviewId, await roundOrder(ctx.record));
  }
});

// THE "OTHER ROUNDS" POPUP (interview_rollout_rounds, 2026-12-22): the button
// on a rollout opens it on the same rollout. Results: one round at a time,
// picked in the Round dropdown (Round 2 first); Details: every later round.
register({
  name: 'roundCandidates',
  event: 'listRows',
  description: 'The candidates of one later round of a rollout (the Round dropdown): their state, result and video.',
  execute: async function(ctx) {
    var r = ctx.record;
    if (!r) return { rows: [] };
    var order = await roundOrder(r);
    var later = order.slice(1);
    if (!later.length) return { rows: [] };
    var named = {};
    (await factory.table('interviews').whereIn('id', later).select('id', 'name')).forEach(function(x) { named[x.id] = x.name; });
    // var asked = String((ctx.query && ctx.query.pick) || '');
    // var value = later.indexOf(asked) !== -1 ? asked : later[0];
    // The round chosen with "Choose round" at the top of the page (2026-12-22).
    var value = chosenRoundOf(ctx.user, r, later);
    var out = await roundRows(ctx, value, order);
    // out.pick = { options: later.map(function(id, i) { return { key: id, label: 'Round ' + (i + 2) + ' — ' + (named[id] || 'Interview') }; }), value: value };
    // The Round dropdown only when there is a choice: Round 2 and Round 3 or more (2026-12-22).
    // if (later.length > 1) out.pick =
    if (false) out.pick = { options: later.map(function(id, i) { return { key: id, label: 'Round ' + (i + 2) + ' — ' + (named[id] || 'Interview') }; }), value: value };
    return out;
  }
});

// The "Other rounds" button (2026-12-22): a page of its own, not a popup. It
// saves and sends nothing; the rollout's page (ViewInterviewRollout.jsx,
// onButtonDone) then goes to /interview-rollouts/<id>/rounds. The rounds
// page's "Back to Round 1" is the same nothing (ViewInterviewRolloutRounds.jsx goes back).
register({
  name: 'openOtherRounds',
  event: 'button',
  description: 'Opens the page of the later rounds of this rollout (changes nothing).',
  execute: async function() { return { message: 'Opening other rounds…' }; }
});

// "CHOOSE ROUND" (2026-12-22): which later round the Other rounds page shows,
// Details and Results both. Kept per person and rollout in the API's memory:
// nothing to save, and after a restart it is Round 2 again.
var CHOSEN_ROUND = {};
function chosenRoundKey(user, r) { return String((user && (user.id || user.email)) || '') + ':' + r.id; }
function chosenRoundOf(user, r, later) {
  var v = CHOSEN_ROUND[chosenRoundKey(user, r)];
  return later.indexOf(v) !== -1 ? v : later[0];
}

register({
  name: 'roundChoices',
  event: 'buttonOptions',
  // description: 'The later rounds of this rollout — what "Choose round" offers.',
  // Every round, Round 1 too: the button is on the rollout page and the Other rounds page (2026-12-22).
  description: 'Every round of this rollout (Round 1, 2, 3…) — what "Choose round" offers.',
  execute: async function(ctx) {
    var r = ctx.record || {};
    var order = (await roundOrder(r)).filter(Boolean);
    var later = order.slice(1);
    var named = {};
    (order.length ? await interviews.scoped(ctx.knex('interviews')).whereIn('id', order).select('id', 'name') : []).forEach(function(x) { named[x.id] = x.name; });
    // The page asking: the rollout page shows Round 1; the Other rounds page the round chosen.
    var now = ctx.screenKey === 'interview_rollout_view' ? order[0] : chosenRoundOf(ctx.user, r, later);
    return order.map(function(id, i) { return { id: id, label: 'Round ' + (i + 1) + ' — ' + (named[id] || 'Interview'), sub: id === now ? 'Showing now' : '' }; });
  }
});

register({
  name: 'chooseRound',
  event: 'button',
  description: 'Shows one later round of this rollout on the Other rounds page (changes nothing saved).',
  inputSchema: [{ name: 'round', type: 'string', required: true }],
  execute: async function(o) {
    var system = o.system;
    var r = system.record;
    // var later = (await roundOrder(r)).slice(1);
    // var pick = String(o.input.round || '');
    // if (later.indexOf(pick) === -1) system.reject('That round is not part of this rollout');
    // CHOSEN_ROUND[chosenRoundKey(system.user, r)] = pick;
    // var iv = await factory.table('interviews').where({ id: pick }).first('name');
    // return { message: 'Showing Round ' + (later.indexOf(pick) + 2) + ' — ' + (iv ? iv.name : 'Interview') };
    // Round 1 too (2026-12-22): "go" tells the page where to be — "first" the
    // rollout page, "later" the Other rounds page (ViewInterviewRollout*.jsx).
    var order = await roundOrder(r);
    var pick = String(o.input.round || '');
    var at = order.indexOf(pick);
    if (at === -1) system.reject('That round is not part of this rollout');
    if (at > 0) CHOSEN_ROUND[chosenRoundKey(system.user, r)] = pick;
    var iv = await interviews.scoped(system.knex('interviews')).where({ id: pick }).first('name');
    return { message: 'Showing Round ' + (at + 1) + ' — ' + (iv ? iv.name : 'Interview'), go: at === 0 ? 'first' : 'later' };
  }
});

register({
  name: 'roundDetails',
  event: 'recordDetails',
  description: 'The later rounds of a rollout: each with the same boxes as Round 1 (emails, reminders, interview, questions, message).',
  execute: async function(ctx) {
    // Each later round exactly as Round 1's Details, its header saying which round (2026-12-22).
    var rr = ctx.record || {};
    var all = (await roundOrder(rr)).slice(1);
    var out = [];
    // for (var n = 0; n < all.length; n++) out = out.concat((await detailsOfRound(ctx, all[n], n + 2)).sections);
    // Only the round chosen with "Choose round" (2026-12-22); Round 2 until one is chosen.
    if (all.length) {
      var shown = chosenRoundOf(ctx.user, rr, all);
      out = (await detailsOfRound(ctx, shown, all.indexOf(shown) + 2)).sections;
    }
    return { sections: out };
  },
  // The first version: one short box per round (not run).
  executeShort: async function(ctx) {
    var r = ctx.record || {};
    var order = await roundOrder(r);
    var later = order.slice(1);
    var sections = [];
    var line = function(count, words, tone) { return { label: words, text: String(count), tone: tone }; };
    var allInvites = later.length ? await factory.table('interview_invites').where({ rolloutId: r.id }).whereIn('interviewId', later).select('candidateId', 'interviewId', 'status', 'recordCreatedDate') : [];
    for (var ri = 0; ri < later.length; ri++) {
      // A retake is another link: each candidate counts by their newest one.
      var newest = {};
      allInvites.filter(function(i) { return i.interviewId === later[ri]; })
        .forEach(function(i) { var x = newest[i.candidateId]; if (!x || new Date(i.recordCreatedDate) > new Date(x.recordCreatedDate)) newest[i.candidateId] = i; });
      var mine = Object.keys(newest).map(function(k) { return newest[k]; });
      var riv = await factory.table('interviews').where({ id: later[ri] }).first('name');
      var count = function(st) { return mine.filter(function(i) { return st.indexOf(i.status) !== -1; }).length; };
      var qs = await factory.table('interview_questions').where({ interviewId: later[ri], isActive: true }).orderBy([{ column: 'position' }, { column: 'recordCreatedDate' }]).select('question');
      sections.push({ title: 'Round ' + (ri + 2) + ' — ' + (riv ? riv.name : 'Interview'), rows: [
        line(mine.length, 'Next round mail sent', 'violet'),
        line(count(['completed', 'ended_early']), 'Gave interview', 'success')
      ].concat(count(['ended_early']) ? [line(count(['ended_early']), 'Ended early', 'danger')] : [])
       .concat(count(['started']) ? [line(count(['started']), 'Recording now', 'accent')] : [])
       .concat([line(count(['invited']), 'Not given yet', 'warning'), { label: 'Questions', text: String(qs.length) }])
       .concat(qs.map(function(q, i) { return { label: 'Q' + (i + 1), text: String(q.question || '') }; })) });
    }
    return { sections: sections };
  }
});

// ── THE NEXT ROUND (2026-12-22) ─────────────────────────────────────────────
// An interview may name its next round (interviews.nextInterviewId). When a
// candidate of a rollout is given "Next round" (setCandidateResult), they get
// that interview's invitation at once: in ONE next-round rollout per rollout
// (interview_rollouts.fromRolloutId, made the first time), through the one send
// path, sendTo. A person is sent the next round once only.
// → { sent: true } | { said: why nothing was sent } ('' when no next round is set).
async function sendNextRound(invite, system) {
  var first = await factory.table('interviews').where({ id: invite.interviewId }).first();
  var nextId = first && first.nextInterviewId;
  // if (!nextId || nextId === first.id) return { said: '' };
  // Said out loud (2026-12-22): why no next round mail went.
  if (!nextId) return { said: 'no mail sent: "' + (first ? first.name : 'this interview') + '" has no next round interview set' };
  if (nextId === first.id) return { said: 'no mail sent: "' + first.name + '" has itself as its next round — pick a different interview' };
  var next = await factory.table('interviews').where({ id: nextId, isActive: true }).first();
  if (!next) return { said: 'the next round interview no longer exists' };
  if (next.status !== 'open') return { said: '"' + next.name + '" is closed — open it to send the next round' };
  var company = (system.tenant && system.tenant.mtId1) || invite.mtId1 || null;
  try {
    await refuseSend(next, company, function(m) { var e = new Error(m); e.refused = true; throw e; });
  } catch (err) {
    if (err && err.refused) return { said: err.message };
    throw err;
  }
  // A separate next-round rollout per rollout (above) is replaced (2026-12-22):
  // the next round stays IN THIS SAME rollout - a new invite of it for the next
  // interview - so its Details and the candidate's page show every round.
  // var from = invite.rolloutId || 'none';
  // var r = await factory.table('interview_rollouts').where({ interviewId: next.id, fromRolloutId: from, isActive: true }).first();
  // if (!r) {
  //   var made = await system.db('interview_rollouts').insert({
  //     interviewId: next.id, candidateIds: '', fromRolloutId: from, sentAt: new Date(), sentCount: 0
  //   }).returning('id');
  //   var madeId = made[0] && (made[0].id || made[0]);
  //   r = await factory.table('interview_rollouts').where({ id: madeId }).first();
  // }
  // var inIt = idsOf(r.candidateIds);
  // if (inIt.indexOf(invite.candidateId) !== -1) return { said: 'the next round "' + next.name + '" was already sent to them' };
  // var person = await factory.table('candidates').where({ id: invite.candidateId, isActive: true }).first();
  // if (!person) return { said: 'this candidate no longer exists' };
  // var out = await sendTo(r, next, [person], { knex: system.knex, company: company, by: system.user && (system.user.name || system.user.email) || '' });
  // var notSent = [r.notSent].concat(out.notSent).filter(Boolean);
  // await factory.table('interview_rollouts').where({ id: r.id }).update({
  //   candidateIds: inIt.concat([person.id]).join(','),
  //   sentCount: (Number(r.sentCount) || 0) + out.sent,
  //   notSent: notSent.length ? notSent.join('\n') : null
  // });
  // if (!out.sent) return { said: 'the next round mail was not sent: ' + out.notSent.join('; ') };
  var r = invite.rolloutId ? await factory.table('interview_rollouts').where({ id: invite.rolloutId, isActive: true }).first() : null;
  if (!r) return { said: 'no mail sent: this result is not part of a rollout' };
  var had = await factory.table('interview_invites').where({ rolloutId: r.id, candidateId: invite.candidateId, interviewId: next.id }).first('id');
  if (had) return { said: 'the next round "' + next.name + '" was already sent to them' };
  var person = await factory.table('candidates').where({ id: invite.candidateId, isActive: true }).first();
  if (!person) return { said: 'this candidate no longer exists' };
  // The round 1 extra questions and message are not the next round's.
  var out = await sendTo(Object.assign({}, r, { extraQuestions: null, message: null }), next, [person], { knex: system.knex, company: company, by: system.user && (system.user.name || system.user.email) || '' });
  if (out.notSent.length) {
    // var notSent = [r.notSent].concat(out.notSent).filter(Boolean);
    // Marked with the round's interview, so each round's Details shows its own (2026-12-22).
    var notSent = [r.notSent].concat(out.notSent.map(function(l) { return '[' + next.name + '] ' + l; })).filter(Boolean);
    await factory.table('interview_rollouts').where({ id: r.id }).update({ notSent: notSent.join('\n') });
  }
  if (!out.sent) return { said: 'the next round mail was not sent: ' + out.notSent.join('; ') };
  return { sent: true, name: next.name };
}

module.exports = { sendNextRound: sendNextRound };
