// Functions for interview records — the code the "interview_edit" screen's
// events run (interview-edit.screen.json → "events"). Loaded by functions/index.js.

var { register } = require('@xeplr/actions');
// factory.table(name): another table, this company's rows only (ctx.db() in a
// screen event is this form's own table).
var factory = require('@xeplr/factory');

register({
  name: 'checkInterview',
  event: 'beforeSave',
  description: 'Tidies an interview\'s name and checks "Store recordings in" is an S3 bucket or a Google Drive folder that still exists.',
  execute: async function(ctx) {
    var name = String(ctx.values.name || '').replace(/\s+/g, ' ').trim();
    if (!name) ctx.reject('An interview needs a name', { field: 'name' });
    var storage = await factory.table('connection_info').where({ id: ctx.values.storageId, isActive: true }).first('connectionType', 'label');
    if (!storage) ctx.reject('Pick where recordings go — add an S3 bucket or a Google Drive folder in Settings → Connections first', { field: 'storageId' });
    // if (storage.connectionType !== 's3' && storage.connectionType !== 'google_drive') {
    // + 'google_drive_personal': Google Drive signed in as a person (interviews/googleDrivePersonal.js)
    if (['s3', 'google_drive', 'google_drive_personal'].indexOf(storage.connectionType) === -1) {
      ctx.reject('"' + storage.label + '" is not an S3 bucket or a Google Drive folder', { field: 'storageId' });
    }
    // "Next round interview" must be ANOTHER interview (2026-12-22).
    var next = ctx.values.nextInterviewId;
    if (next && !ctx.isNew && next === (ctx.id || ctx.values.id)) {
      ctx.reject('Pick a different interview for the next round — not this same one', { field: 'nextInterviewId' });
    }
    return Object.assign({}, ctx.values, { name: name });
  }
});
