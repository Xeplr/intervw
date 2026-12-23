// A CALENDAR INVITE (.ics) FOR A LIVE INTERVIEW — 2026-12-23.
//
// CUSTOM CODE, approved by the person ("jo xeplr me nhi h uske liye custom
// code likh do"): @xeplr/actions sends mail with files attached (sendEmail,
// the system sender attaches BY PATH), but nothing in @xeplr makes a calendar
// invite. Its place is @xeplr/actions (a "calendar-invite" builtin taking the
// start, length, title, attendee and link, giving the file); until it is
// there, this file writes one (RFC 5545, METHOD:REQUEST) into the company's
// own data folder (XEPLR_DATA_DIR, @xeplr/db dataDir) and the Google Meet
// email (candidateAction 'send_meet_invite') attaches it — Gmail and Outlook
// show it as an invitation the candidate can add to their calendar.
//
// THE TIME. The candidate picks it in a datetime field, kept as typed
// ("2027-01-05 11:00:00", no timezone). It is read as India time (IST, UTC+5:30,
// no daylight saving) — the form's label says "India time, IST". The invite
// itself carries the moment in UTC, so every calendar shows it in its own zone.

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var { dataDir } = require('@xeplr/db');

var TIMEZONE = 'Asia/Kolkata';
var OFFSET_MINUTES = 330;          // IST = UTC+5:30, all year
var MEETING_MINUTES = 30;          // how long the invite blocks in the calendar

function pad(n) { return (n < 10 ? '0' : '') + n; }

/** "2027-01-05 11:00:00" / "2027-01-05T11:00" (IST, as typed) → the moment (a Date), or null. */
function instantOf(value) {
  // if (value instanceof Date) return isNaN(value) ? null : value;
  // A "timestamp without time zone" column comes back from Postgres as a Date
  // built in the SERVER's own time zone (UTC on the live server). Its local
  // parts are what the candidate typed (India time), so read those, never the
  // Date as a moment — that showed 1:30 PM as 7:00 PM on a UTC server.
  if (value instanceof Date) {
    if (isNaN(value)) return null;
    value = value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate()) + ' ' + pad(value.getHours()) + ':' + pad(value.getMinutes());
  }
  var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(value || '').trim());
  if (!m) return null;
  var utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - OFFSET_MINUTES * 60 * 1000;
  var d = new Date(utc);
  return isNaN(d) ? null : d;
}

/** The moment in words, in India time: { date: "Tuesday, 5 January 2027", time: "11:00 AM IST" }. */
function wordsOf(value) {
  var d = instantOf(value);
  if (!d) return { date: String(value || ''), time: '' };
  return {
    date: d.toLocaleDateString('en-GB', { timeZone: TIMEZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    time: d.toLocaleTimeString('en-US', { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit' }) + ' IST'
  };
}

/** One line: "Tuesday, 5 January 2027, 11:00 AM IST". */
function shownAt(value) {
  var w = wordsOf(value);
  return w.time ? w.date + ', ' + w.time : w.date;
}

function stamp(d) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Text as an iCalendar value: backslash, comma, semicolon and new lines escaped. */
function esc(s) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Lines longer than 75 octets folded (RFC 5545 3.1). */
function fold(line) {
  var out = [];
  var buf = Buffer.from(line, 'utf8');
  while (buf.length > 75) {
    var cut = 75;
    while (cut > 0 && (buf[cut] & 0xC0) === 0x80) cut--;   // never inside a UTF-8 character
    out.push(buf.slice(0, cut).toString('utf8'));
    buf = Buffer.concat([Buffer.from(' '), buf.slice(cut)]);
  }
  out.push(buf.toString('utf8'));
  return out.join('\r\n');
}

/** The address mail goes from (SMTP_FROM may be "Name <a@b>"), or ''. */
function fromAddress() {
  var from = String(process.env.SMTP_FROM || '');
  var m = /<([^>]+)>/.exec(from);
  return (m ? m[1] : from).trim();
}

/**
 * The invite's text. o: { uid, start (the typed value), title, description,
 * meetLink, attendee: { name, email }, organizer: { name } }.
 */
function icsText(o) {
  var start = instantOf(o.start);
  if (!start) throw new Error('The interview time is missing.');
  var end = new Date(start.getTime() + MEETING_MINUTES * 60 * 1000);
  var organizer = fromAddress();
  var lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Hirix//Interview//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:' + o.uid,
    'DTSTAMP:' + stamp(new Date()),
    'DTSTART:' + stamp(start),
    'DTEND:' + stamp(end),
    'SUMMARY:' + esc(o.title),
    'DESCRIPTION:' + esc(o.description),
    'LOCATION:' + esc(o.meetLink),
    'URL:' + esc(o.meetLink)
  ];
  if (organizer) lines.push('ORGANIZER;CN=' + esc((o.organizer && o.organizer.name) || 'Hiring Team') + ':mailto:' + organizer);
  if (o.attendee && o.attendee.email) {
    lines.push('ATTENDEE;CN=' + esc(o.attendee.name || o.attendee.email) + ';ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:' + o.attendee.email);
  }
  lines.push('SEQUENCE:' + (Number(o.sequence) || 0), 'STATUS:CONFIRMED', 'TRANSP:OPAQUE',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(o.title), 'TRIGGER:-PT15M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/**
 * The invite written to the company's data folder:
 * <XEPLR_DATA_DIR>/…/invites/<inviteId>/invite.ics (the system sender names
 * an attachment by its file's name). → the file's full path.
 */
function writeInvite(inviteId, o) {
  var rel = path.join('invites', String(inviteId), 'invite.ics');
  var file = dataDir.resolve(rel, 'The calendar invite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  var uid = crypto.createHash('sha1').update(String(inviteId)).digest('hex') + '@hirix';
  fs.writeFileSync(file, icsText(Object.assign({ uid: uid }, o)), 'utf8');
  return file;
}

module.exports = {
  TIMEZONE: TIMEZONE,
  MEETING_MINUTES: MEETING_MINUTES,
  instantOf: instantOf,
  wordsOf: wordsOf,
  shownAt: shownAt,
  icsText: icsText,
  writeInvite: writeInvite
};
