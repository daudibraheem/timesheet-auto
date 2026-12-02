/**
 * Timesheet receiver, bound to the team timesheet Google Sheet.
 *
 * - doPost: devs' /timesheet command sends one approved row per day. The
 *   developer's name comes from their personal key, never from the request,
 *   so nobody can write someone else's row.
 * - Rocket.Chat: one thread per day in the team channel, posted with the
 *   owner's personal access token.
 *     sendReminder (weekdays, REMINDER_HOUR)  starts or bumps the day's thread
 *                                             and names who is still missing
 *     each submission                          replies "✅ <name> submitted"
 *     checkMissing (weekdays, MISSING_CHECK_HOUR) replies in the previous
 *                                             working day's thread
 *
 * Setup and admin actions live in the "Timesheet" menu in the sheet.
 * Never log descriptions or tokens.
 */

const CONFIG = {
  // One tab per month, named like "December 2026" (created by addMonthSheet).
  MONTHS: ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'],
  // A-D already exist; E-G are added on first write to each month's tab.
  EXTRA_HEADERS: ['Status', 'Submitted at', 'Sources'],
  // Keep in step with the Category dropdown, if the sheet has one.
  CATEGORIES: ['Feature', 'Bug fix', 'Code review', 'Investigation', 'Deployment / Ops', 'Meetings', 'Leave', 'Other'],
  MAX_DESCRIPTION_CHARS: 5000,
  MAX_SOURCES: 30,
  MAX_BACKFILL_DAYS: 7,
  REMINDER_HOUR: 21, // local time, in the script project's time zone
  MISSING_CHECK_HOUR: 10,
  DEFAULT_CHANNEL: 'timesheets',
  THREADS_KEPT: 20,
};

const PROP_DEV_KEYS = 'DEV_KEYS'; // JSON: { "<key>": "<Developer name as in column B>" }
const PROP_RC = 'ROCKETCHAT'; // JSON: { url, userId, token, channel }
const PROP_THREADS = 'RC_THREADS'; // JSON: { "<yyyy-MM-dd>": { rid, id } }
const STATUS_APPROVED = 'Approved';

// ---------------------------------------------------------------------------
// Web app
// ---------------------------------------------------------------------------

function doGet() {
  return json_({ ok: true, service: 'timesheet' });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const developer = developerForKey_(body.key);
    if (!developer) return json_({ ok: false, error: 'unknown_key' });

    const row = validate_(body);
    return withLock_(() => {
      const result = upsert_(developer, row, body.overwrite === true);
      if (result.ok) {
        const verb = result.action === 'updated' ? 'updated' : 'submitted';
        const what = row.category === 'Leave' ? 'is on leave' : `${verb} the timesheet`;
        replyInDayThread_(row.date, `✅ ${developer} ${what} for ${row.date}`);
      }
      return json_(result);
    });
  } catch (err) {
    if (err && err.code) return json_({ ok: false, error: err.code, message: err.message });
    console.error('timesheet doPost failed: ' + (err && err.name));
    return json_({ ok: false, error: 'server_error' });
  }
}

// ---------------------------------------------------------------------------
// Validation and writing
// ---------------------------------------------------------------------------

function validate_(body) {
  const tz = tz_();
  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const earliest = Utilities.formatDate(
    new Date(Date.now() - CONFIG.MAX_BACKFILL_DAYS * 24 * 3600 * 1000), tz, 'yyyy-MM-dd');

  const date = String(body.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail_('bad_date', 'date must be YYYY-MM-DD');
  if (date > today) fail_('future_date', 'date is in the future');
  if (date < earliest) fail_('too_old', `only the last ${CONFIG.MAX_BACKFILL_DAYS} days can be submitted`);

  if (body.leave === true) {
    return { date, description: 'On Leave', category: 'Leave', sources: '' };
  }

  const description = String(body.description || '').trim();
  if (!description) fail_('empty_description', 'description is empty');
  if (description.length > CONFIG.MAX_DESCRIPTION_CHARS) fail_('description_too_long', 'description is too long');

  const category = String(body.category || '').trim();
  if (category && CONFIG.CATEGORIES.indexOf(category) === -1) {
    fail_('bad_category', 'category must be one of: ' + CONFIG.CATEGORIES.join(', '));
  }

  const sources = Array.isArray(body.sources) ? body.sources : [];
  if (sources.length > CONFIG.MAX_SOURCES) fail_('too_many_sources', 'too many sources');
  const cleanSources = sources.map(s => String(s).trim().slice(0, 200)).filter(Boolean).join('\n');

  return { date, description, category, sources: cleanSources };
}

function upsert_(developer, row, overwrite) {
  const sheet = logSheet_(row.date);
  ensureHeaders_(sheet);

  const lastRow = sheet.getLastRow();
  const values = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 7).getValues() : [];

  let match = -1;
  let lastOnOrBefore = 1; // header row
  values.forEach((v, i) => {
    const d = cellDate_(v[0]);
    if (!d) return;
    if (d === row.date && String(v[1]).trim() === developer) match = i + 2;
    if (d <= row.date) lastOnOrBefore = i + 2;
  });

  const submittedAt = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm');
  // A real date at midnight in the sheet's zone, like the rows addMonthSheet creates.
  const dateCell = Utilities.parseDate(row.date, tz_(), 'yyyy-MM-dd');
  const out = [[dateCell, developer, row.description, row.category, STATUS_APPROVED, submittedAt, row.sources]];

  if (match > 0) {
    const existing = values[match - 2];
    const hasManualText = String(existing[2]).trim() !== '' && String(existing[4]).trim() === '';
    if (hasManualText && !overwrite) {
      return {
        ok: false,
        error: 'row_has_manual_entry',
        message: 'This day already has a hand-written entry. Send again with overwrite to replace it.',
        existing: String(existing[2]),
      };
    }
    sheet.getRange(match, 1, 1, 7).setValues(out);
    return { ok: true, action: 'updated', row: match };
  }

  sheet.insertRowAfter(lastOnOrBefore);
  const target = lastOnOrBefore + 1;
  sheet.getRange(target, 1, 1, 7).setValues(out);
  return { ok: true, action: 'created', row: target };
}

function ensureHeaders_(sheet) {
  const range = sheet.getRange(1, 5, 1, CONFIG.EXTRA_HEADERS.length);
  const current = range.getValues()[0].map(v => String(v).trim());
  if (current.every(v => v === '')) {
    range.setValues([CONFIG.EXTRA_HEADERS]);
    return;
  }
  if (current.join('|') !== CONFIG.EXTRA_HEADERS.join('|')) {
    fail_('sheet_layout_changed', 'Columns E-G are not Status / Submitted at / Sources; refusing to write.');
  }
}

// ---------------------------------------------------------------------------
// Scheduled jobs
// ---------------------------------------------------------------------------

function sendReminder() {
  const now = new Date();
  if (isWeekend_(now)) return;
  const day = Utilities.formatDate(now, tz_(), 'yyyy-MM-dd');
  withLock_(() => {
    const missing = missingFor_(day);
    const text = missing.length
      ? `⏰ **Daily Timesheet Reminder**: run \`/timesheet\` in Claude Code before you log off.\nStill missing: ${missing.join(', ')}`
      : '⏰ **Daily Timesheet Reminder**: everyone has already submitted today. Thanks!';
    replyInDayThread_(day, text, { alsoChannel: true });
  });
}

function checkMissing() {
  const now = new Date();
  if (isWeekend_(now)) return;
  const day = previousWorkingDay_(now);
  withLock_(() => {
    const missing = missingFor_(day);
    const text = missing.length
      ? `⚠️ Still no timesheet for ${day}: ${missing.join(', ')}. Run \`/timesheet ${day}\``
      : `✅ Everyone submitted their timesheet for ${day}.`;
    replyInDayThread_(day, text, { alsoChannel: missing.length > 0 });
  });
}

function missingFor_(day) {
  const developers = uniq_(Object.values(devKeys_()));
  const sheet = logSheet_(day);
  const lastRow = sheet.getLastRow();
  const values = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 3).getValues() : [];
  const done = new Set(
    values
      .filter(v => cellDate_(v[0]) === day && String(v[2]).trim() !== '')
      .map(v => String(v[1]).trim()));
  return developers.filter(d => !done.has(d));
}

// ---------------------------------------------------------------------------
// Rocket.Chat (REST API with a personal access token)
// ---------------------------------------------------------------------------

/**
 * Posts into the day's thread, starting it if needed. Messages show as the
 * token's owner. Never throws: a chat failure must not fail a submission.
 */
function replyInDayThread_(day, text, opts) {
  const rc = rcConfig_();
  if (!rc) return;
  try {
    const threads = threads_();
    const thread = threads[day];
    if (!thread) {
      const header = `🗓️ **Timesheets for ${day}**: replies below as people submit.`;
      const root = rcCall_(rc, 'chat.postMessage', { channel: rc.channel, text: header }).message;
      threads[day] = { rid: root.rid, id: root._id };
      saveThreads_(threads);
    }
    const t = threads[day];
    rcCall_(rc, 'chat.sendMessage', {
      message: { rid: t.rid, tmid: t.id, msg: text, tshow: Boolean(opts && opts.alsoChannel) },
    });
  } catch (err) {
    console.error('Rocket.Chat post failed: ' + (err && err.message));
  }
}

function rcCall_(rc, method, payload) {
  const res = UrlFetchApp.fetch(`${rc.url}/api/v1/${method}`, {
    method: payload ? 'post' : 'get',
    contentType: 'application/json',
    headers: { 'X-User-Id': rc.userId, 'X-Auth-Token': rc.token },
    payload: payload ? JSON.stringify(payload) : undefined,
    muteHttpExceptions: true,
  });
  const status = res.getResponseCode();
  if (status < 200 || status >= 300) throw new Error(`${method} returned ${status}`);
  return JSON.parse(res.getContentText());
}

function rcConfig_() {
  const raw = PropertiesService.getScriptProperties().getProperty(PROP_RC);
  return raw ? JSON.parse(raw) : null;
}

function threads_() {
  const raw = PropertiesService.getScriptProperties().getProperty(PROP_THREADS);
  return raw ? JSON.parse(raw) : {};
}

function saveThreads_(threads) {
  const kept = {};
  Object.keys(threads).sort().slice(-CONFIG.THREADS_KEPT).forEach(k => { kept[k] = threads[k]; });
  PropertiesService.getScriptProperties().setProperty(PROP_THREADS, JSON.stringify(kept));
}

// ---------------------------------------------------------------------------
// Sheet menu (admin)
// ---------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Timesheet')
    .addItem('Add developer', 'menuAddDeveloper')
    .addItem('Remove developer', 'menuRemoveDeveloper')
    .addItem('List developers', 'menuListDevelopers')
    .addSeparator()
    .addItem('Connect Rocket.Chat', 'menuConnectRocketChat')
    .addItem('Install daily triggers', 'menuInstallTriggers')
    .addItem('Run missing check now', 'checkMissing')
    .addToUi();
}

function menuAddDeveloper() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Add developer', 'Name exactly as in column B (e.g. Jane Doe):', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const name = res.getResponseText().trim();
  if (!name) return;
  const keys = devKeys_();
  const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  keys[key] = name;
  saveDevKeys_(keys);
  ui.alert('Key for ' + name,
    'Send this key to ' + name + ' privately (not in a channel). It is shown only once.\n\n' + key,
    ui.ButtonSet.OK);
}

function menuRemoveDeveloper() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Remove developer', 'Name to remove (all their keys are revoked):', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const name = res.getResponseText().trim();
  const keys = devKeys_();
  let removed = 0;
  Object.keys(keys).forEach(k => {
    if (keys[k] === name) { delete keys[k]; removed++; }
  });
  saveDevKeys_(keys);
  ui.alert(`Removed ${removed} key(s) for ${name}.`);
}

function menuListDevelopers() {
  const names = uniq_(Object.values(devKeys_()));
  SpreadsheetApp.getUi().alert(names.length ? names.join('\n') : 'No developers yet.');
}

function menuConnectRocketChat() {
  const ui = SpreadsheetApp.getUi();
  const ask = (title, prompt) => {
    const r = ui.prompt(title, prompt, ui.ButtonSet.OK_CANCEL);
    return r.getSelectedButton() === ui.Button.OK ? r.getResponseText().trim() : null;
  };
  const url = ask('Rocket.Chat 1/4', 'Server URL, e.g. https://chat.example.com (empty = disconnect):');
  if (url === null) return;
  if (!url) {
    PropertiesService.getScriptProperties().deleteProperty(PROP_RC);
    ui.alert('Rocket.Chat disconnected.');
    return;
  }
  if (!/^https:\/\//.test(url)) {
    ui.alert('The URL must start with https://');
    return;
  }
  const userId = ask('Rocket.Chat 2/4', 'Your user ID (Profile → Personal Access Tokens):');
  if (!userId) return;
  const token = ask('Rocket.Chat 3/4', 'Your personal access token:');
  if (!token) return;
  const channel = ask('Rocket.Chat 4/4', `Channel name (empty = ${CONFIG.DEFAULT_CHANNEL}):`);
  if (channel === null) return;

  const rc = { url: url.replace(/\/+$/, ''), userId, token, channel: (channel || CONFIG.DEFAULT_CHANNEL).replace(/^#/, '') };
  try {
    const me = rcCall_(rc, 'me');
    PropertiesService.getScriptProperties().setProperty(PROP_RC, JSON.stringify(rc));
    ui.alert(`Connected as ${me.username}. Messages go to #${rc.channel}.`);
  } catch (err) {
    ui.alert('Could not connect: ' + err.message + '. Nothing was saved.');
  }
}

function menuInstallTriggers() {
  const handlers = ['sendReminder', 'checkMissing'];
  ScriptApp.getProjectTriggers()
    .filter(t => handlers.indexOf(t.getHandlerFunction()) !== -1)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendReminder').timeBased().everyDays(1).atHour(CONFIG.REMINDER_HOUR).create();
  ScriptApp.newTrigger('checkMissing').timeBased().everyDays(1).atHour(CONFIG.MISSING_CHECK_HOUR).create();
  SpreadsheetApp.getUi().alert(
    `Installed: reminder around ${CONFIG.REMINDER_HOUR}:00 and missing check around ${CONFIG.MISSING_CHECK_HOUR}:00 (weekdays, ${tz_()}).`);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/** The month tab for a yyyy-MM-dd date, e.g. "2026-12-01" → "December 2026". */
function logSheet_(day) {
  const [y, m] = day.split('-').map(Number);
  const name = `${CONFIG.MONTHS[m - 1]} ${y}`;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) fail_('month_tab_missing', `No "${name}" tab yet. Ask the sheet owner to run addMonthSheet.`);
  return sheet;
}

function tz_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
}

function cellDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function isWeekend_(d) {
  const dow = Number(Utilities.formatDate(d, tz_(), 'u')); // 1 = Monday ... 7 = Sunday
  return dow >= 6;
}

function previousWorkingDay_(d) {
  const day = new Date(d.getTime());
  do {
    day.setTime(day.getTime() - 24 * 3600 * 1000);
  } while (isWeekend_(day));
  return Utilities.formatDate(day, tz_(), 'yyyy-MM-dd');
}

function devKeys_() {
  const raw = PropertiesService.getScriptProperties().getProperty(PROP_DEV_KEYS);
  return raw ? JSON.parse(raw) : {};
}

function saveDevKeys_(keys) {
  PropertiesService.getScriptProperties().setProperty(PROP_DEV_KEYS, JSON.stringify(keys));
}

function developerForKey_(key) {
  if (typeof key !== 'string' || key.length < 32) return null;
  return devKeys_()[key] || null;
}

function uniq_(list) {
  return list.filter((v, i) => list.indexOf(v) === i);
}

function fail_(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
