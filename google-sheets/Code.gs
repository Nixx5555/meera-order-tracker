/**
 * Order Tracker -> Google Sheets bridge.
 * Paste this whole file into a new Apps Script project (script.google.com), set the SECRET
 * script property, and deploy it as a Web app (Execute as: Me, Who has access: Anyone).
 * Full steps: google-sheets/SETUP.md
 *
 * For every worker it keeps ONE spreadsheet in your Google Drive and shares it with
 * ONLY that worker's email address, as view-only. Workers cannot edit, and cannot see each other's sheets.
 */

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'Bad request' }); }
  var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!secret) return out_({ ok: false, error: 'SECRET script property is not set in Apps Script' });
  if (body.secret !== secret) return out_({ ok: false, error: 'Wrong secret key' });

  if (body.action === 'ping') {
    return out_({ ok: true, account: Session.getEffectiveUser().getEmail() });
  }
  if (body.action === 'sync') {
    var lock = LockService.getScriptLock();
    lock.waitLock(60000);
    try {
      var folder = getFolder_(body.folder || 'Order Tracker - Worker Sheets');
      var results = (body.workers || []).map(function (w) {
        try { return syncWorker_(w, folder); } catch (err) { return { worker_id: w.worker_id, ok: false, error: String(err && err.message || err) }; }
      });
      return out_({ ok: true, results: results });
    } finally { lock.releaseLock(); }
  }
  return out_({ ok: false, error: 'Unknown action' });
}

function doGet() {
  return ContentService.createTextOutput('Order Tracker sheet sync is running.');
}

function syncWorker_(w, folder) {
  var ss = null;
  if (w.sheet_id) { try { ss = SpreadsheetApp.openById(w.sheet_id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create(w.name + ' - Stock & Work (' + w.store + ')');
    DriveApp.getFileById(ss.getId()).moveTo(folder);
  }
  var file = DriveApp.getFileById(ss.getId());
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); // never "anyone with link"
  file.setShareableByEditors(false);
  var email = String(w.email || '').toLowerCase();
  // remove anyone who is not this worker (e.g. the email was changed)
  file.getViewers().forEach(function (u) { if (u.getEmail().toLowerCase() !== email) file.removeViewer(u); });
  file.getEditors().forEach(function (u) {
    if (u.getEmail().toLowerCase() === email) file.removeEditor(u); // worker must be view-only
  });
  if (email) {
    var already = file.getViewers().some(function (u) { return u.getEmail().toLowerCase() === email; });
    if (!already) file.addViewer(email); // Google emails the worker a link
  }

  var updated = 'Last updated: ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm');
  writeTab_(ss, 'Stock balance', ['Material / item', 'Unit', 'Total given (IN)', 'Total returned (OUT)', 'Balance with worker'], w.balance, updated);
  writeTab_(ss, 'Stock ledger', ['Date', 'Type', 'Material / item', 'Design no', 'Quantity', 'Unit', 'Notes'], w.ledger, updated);
  writeTab_(ss, 'Current work', ['Design no', 'Type', 'Stage', 'Order no', 'Due date', 'Started'], w.work, updated);
  writeTab_(ss, 'My designs', ['Design no', 'Name', 'Type', 'Notes'], w.designs, updated);
  var def = ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);
  ss.setActiveSheet(ss.getSheetByName('Stock balance'));
  ss.moveActiveSheet(1);
  return { worker_id: w.worker_id, ok: true, sheet_id: ss.getId(), url: ss.getUrl() };
}

function writeTab_(ss, name, header, rows, updated) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clear();
  sh.getRange(1, 1).setValue(updated).setFontColor('#777777').setFontStyle('italic');
  sh.getRange(2, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#8a1c3b').setFontColor('#ffffff');
  if (rows && rows.length) sh.getRange(3, 1, rows.length, header.length).setValues(rows);
  else sh.getRange(3, 1).setValue('(nothing yet)').setFontColor('#999999');
  sh.setFrozenRows(2);
  sh.autoResizeColumns(1, header.length);
}

function getFolder_(name) {
  var it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
