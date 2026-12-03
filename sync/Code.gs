/**
 * CloudCore Academy – progress sheet (the single source of truth for trainee progress).
 *
 * Paste this whole file into the sheet's Apps Script editor (Extensions → Apps Script),
 * then Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).
 * The site saves each trainee's progress here and loads it back, so trainees can use any computer.
 * This script keeps:
 *   • "Trainees"      – one row per trainee (summary for trainers). This is the trainee list:
 *                       a trainee whose row is deleted here is removed from the site too.
 *   • "Test answers"  – one row per trainee per chapter test (their written answers)
 *   • "Progress data" – (hidden) each trainee's full saved progress. Don't edit it by hand.
 *   • "Hangman"       – Protocol Hangman leaderboards: each player's best run
 *     "Hangman (full name)"  (acronym mode / full-name mode). Players don't have to be trainees.
 *
 * SHARED_KEY must match the key in js/sync-config.js on the site.
 *
 * Trainer mode: the site's 🧑‍🏫 Trainer page reads these sheets back and can remove trainees,
 * but only with the trainer password. Set it in Apps Script → ⚙️ Project Settings → Script properties:
 *   Property: TRAINER_PASSWORD   Value: (your trainer password)
 * It lives only in this script's settings, never in the site's code.
 */
const SHARED_KEY = 'cca-2j9B52q-sF8hZSb38Asb0D0U';

const TRAINEES = 'Trainees';
const ANSWERS = 'Test answers';
const DATA = 'Progress data';
const HANGMAN = 'Hangman';
const HANGMAN_FULL = 'Hangman (full name)';
const hmSheetName = (mode) => (mode === 'full' ? HANGMAN_FULL : HANGMAN);
const H_HEAD = ['Trainee ID', 'Name', 'Avatar', 'Best rounds', 'Best on', 'Runs played'];
const T_HEAD = ['Trainee ID', 'Name', 'Avatar', 'Last update', 'Overall %', 'XP', 'Level', 'Terms learned',
  'Quizzes passed', 'Mini-games', 'Labs done', 'Tests submitted', 'Progress per chapter', 'Progress JSON'];
const A_HEAD = ['Trainee ID', 'Name', 'Chapter', 'Status', 'Answered', 'Last update', 'Questions & answers'];
const G_HEAD = ['Grade', 'Trainer comments', 'Graded on']; // columns 8–10 of "Test answers", written only by trainers
const GRADE_TXT = { yes: '✅ Yes', no: '❌ No', comments: '💬 Yes, with comments' };
const D_HEAD = ['Trainee ID', 'Name', 'Avatar', 'Created', 'Updated', 'Parts', 'Data (continues to the right)'];
const D_FIRST = 7;      // column where the progress data starts
const PART = 45000;     // characters per cell (cells hold up to 50,000)
const CELL_MAX = 49000;
const MAX_FAILS = 20;   // wrong trainer passwords allowed per 10 minutes (slows down guessing)

function doGet() {
  return json({ ok: true, msg: 'CloudCore Academy sync is running.' });
}

function doPost(e) {
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return json({ ok: false, error: 'bad request' }); }
  if (d.key !== SHARED_KEY) return json({ ok: false, error: 'bad key' });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  try {
    if (d.action === 'list') return trainerOnly(d) || json({ ok: true, trainees: summaries(ss), answers: rows(ss, ANSWERS), at: new Date() });
    if (d.action === 'roster') return json({ ok: true, trainees: roster(ss) });
    if (d.action === 'hm_board') return json({ ok: true, board: hangmanBoard(ss, d.mode), cleared: hmCleared(d.mode) });
    if (d.action === 'hm_score') return locked(() => hangmanScore(ss, d));
    if (d.action === 'hm_delete') return trainerOnly(d) || locked(() => hangmanDelete(ss, d));
    if (d.action === 'grade') return trainerOnly(d) || locked(() => gradeTest(ss, d));
    if (d.action === 'grades') return json({ ok: true, grades: gradesOf(ss, String(d.id || '')) });
    if (d.action === 'trainee') return trainerOnly(d) || json(load(ss, String(d.id || ''))); // full progress, for the trainer dashboard
    if (d.action === 'load') return json(load(ss, String(d.id || '')));
    if (d.action === 'delete') return trainerOnly(d) || locked(() => removeTrainee(ss, String(d.id || '')));
    if (d.action === 'profile') return locked(() => saveProfile(ss, d));
    return locked(() => save(ss, d));
  } catch (err) {
    return json({ ok: false, error: String(err) });
  }
}

function locked(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return json(fn()); } finally { lock.releaseLock(); }
}

// ---------- save (called by the site after each change) ----------
function save(ss, d) {
  if (!d.profile || !d.profile.id) return { ok: false, error: 'no profile' };
  const now = new Date();
  const s = d.summary || {};
  const p = d.profile;
  const progress = JSON.stringify(d.progress || {});

  const t = sheet(ss, TRAINEES, T_HEAD);
  upsert(t, [1], [p.id], [
    p.id, safe(p.name), safe(p.avatar), now,
    s.overall != null ? s.overall / 100 : '', s.xp || 0, s.level || '', s.terms || '', s.quizzes || '',
    s.games || '', s.labs || '', s.tests || '', clip(s.chapters || ''), clip(progress)]);
  t.getRange(2, 5, Math.max(1, t.getLastRow() - 1), 1).setNumberFormat('0%');

  const a = answersSheet(ss);
  (d.written || []).forEach((w) => {
    upsert(a, [1, 3], [p.id, w.chapter], [p.id, safe(p.name), w.chapter, w.status || '', w.answered || '', now, clip(safe(w.text))]);
  });

  // Protocol Hangman leaderboard
  if (s.hangman) hangmanScore(ss, { player: p, best: s.hangman.best, runs: s.hangman.runs, at: s.hangman.at });
  if (s.hangmanFull) hangmanScore(ss, { mode: 'full', player: p, best: s.hangmanFull.best, runs: s.hangmanFull.runs, at: s.hangmanFull.at });

  // full progress, split over as many cells as needed ("~" prefix keeps every piece plain text)
  const parts = [];
  for (let i = 0; i < progress.length; i += PART) parts.push('~' + progress.slice(i, i + PART));
  const ds = dataSheet(ss);
  const r = findRow(ds, p.id);
  const row = [p.id, safe(p.name), safe(p.avatar), p.created ? new Date(p.created) : now, now, parts.length].concat(parts);
  if (r === -1) ds.appendRow(row);
  else {
    ds.getRange(r, 1, 1, ds.getLastColumn()).clearContent();
    ds.getRange(r, 1, 1, row.length).setValues([row]);
  }
  return { ok: true, updated: now };
}

// ---------- name / avatar change ----------
function saveProfile(ss, d) {
  const id = String(d.id || '');
  const set = (sh, nameCol, avCol) => {
    if (!sh || sh.getLastRow() < 2) return;
    const ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    ids.forEach((v, i) => {
      if (String(v[0]) !== id) return;
      if (d.name) sh.getRange(i + 2, nameCol).setValue(safe(d.name));
      if (avCol && d.avatar) sh.getRange(i + 2, avCol).setValue(safe(d.avatar));
    });
  };
  set(ss.getSheetByName(TRAINEES), 2, 3);
  set(ss.getSheetByName(DATA), 2, 3);
  set(ss.getSheetByName(ANSWERS), 2, 0);
  set(ss.getSheetByName(HANGMAN), 2, 3);
  set(ss.getSheetByName(HANGMAN_FULL), 2, 3);
  return { ok: true };
}

// ---------- trainee list for the "Who's learning?" page (no progress details) ----------
function roster(ss) {
  return rows(ss, TRAINEES).map((r) => ({
    id: String(r['Trainee ID']), name: r.Name, avatar: r.Avatar, updated: r['Last update'],
    xp: r.XP, overall: r['Overall %'] }));
}

// ---------- Protocol Hangman leaderboard (best first; on a tie, whoever got there first) ----------
function hangmanBoard(ss, mode) {
  return rows(ss, hmSheetName(mode))
    .map((r) => ({ id: String(r['Trainee ID']), name: r.Name, avatar: r.Avatar, best: Number(r['Best rounds']) || 0, at: r['Best on'] }))
    .filter((r) => r.best > 0)
    .sort((a, b) => b.best - a.best || new Date(a.at) - new Date(b.at))
    .slice(0, 50);
}

// Anyone can play Hangman (not only trainees). Keeps each player's highest score.
// A removed score must stay removed: remember when it was cleared, so the player's browser
// (or their saved progress) can't put the old score back, and so it resets its own copy.
const hmClearKey = (mode) => 'hmclear_' + (mode === 'full' ? 'full' : 'acr') + '_';
function hmCleared(mode) {
  const pre = hmClearKey(mode); const all = PropertiesService.getScriptProperties().getProperties(); const out = {};
  Object.keys(all).forEach((k) => { if (k.indexOf(pre) === 0) out[k.slice(pre.length)] = all[k]; });
  return out;
}
function hangmanDelete(ss, d) {
  const id = String(d.id || '');
  const res = removeRows(ss, [hmSheetName(d.mode)], id);
  if (id) PropertiesService.getScriptProperties().setProperty(hmClearKey(d.mode) + id.slice(0, 40), new Date().toISOString());
  return res;
}

function hangmanScore(ss, d) {
  const pl = d.player || {};
  const id = String(pl.id || '').slice(0, 40);
  const name = String(pl.name || '').trim().slice(0, 40);
  const best = Math.max(0, Math.min(Number(d.best) || 0, 999));
  if (!id || !name) return { ok: false, error: 'no player' };
  if (!best) return { ok: true };
  const cleared = PropertiesService.getScriptProperties().getProperty(hmClearKey(d.mode) + id);
  if (cleared && (!d.at || new Date(d.at) <= new Date(cleared))) return { ok: true, cleared: true }; // an old, removed score
  const h = sheet(ss, hmSheetName(d.mode), H_HEAD);
  const r = findRow(h, id);
  const runs = Number(d.runs) || 0;
  if (r > 0 && (Number(h.getRange(r, 4).getValue()) || 0) >= best) {
    h.getRange(r, 2, 1, 2).setValues([[safe(name), safe(pl.avatar)]]); // keep the record, update name and runs
    h.getRange(r, 6).setValue(runs);
    return { ok: true };
  }
  upsert(h, [1], [id], [id, safe(name), safe(pl.avatar), best, d.at ? new Date(d.at) : new Date(), runs]);
  return { ok: true };
}

// ---------- grading written tests (trainers) ----------
function answersSheet(ss) {
  const a = sheet(ss, ANSWERS, A_HEAD);
  if (String(a.getRange(1, 8).getValue()) !== G_HEAD[0]) {
    a.getRange(1, 8, 1, G_HEAD.length).setValues([G_HEAD]).setFontWeight('bold').setBackground('#FFF2CC');
    a.setColumnWidth(9, 320);
  }
  return a;
}

function gradeTest(ss, d) {
  const id = String(d.id || ''); const chapter = String(d.chapter || '');
  const grade = d.grade === 'clear' ? '' : GRADE_TXT[d.grade];
  if (!id || !chapter || grade === undefined) return { ok: false, error: 'bad grade' };
  const a = answersSheet(ss);
  const last = a.getLastRow();
  if (last < 2) return { ok: false, error: 'not found' };
  const v = a.getRange(2, 1, last - 1, 3).getValues();
  for (let i = 0; i < v.length; i++) {
    if (String(v[i][0]) === id && String(v[i][2]) === chapter) {
      const now = new Date();
      const comments = grade && d.grade === 'comments' ? clip(safe(String(d.comments || '').trim())) : '';
      a.getRange(i + 2, 8, 1, 3).setValues([[grade, comments, grade ? now : '']]);
      return { ok: true, at: now };
    }
  }
  return { ok: false, error: 'not found' };
}

// A trainee's own grades (shown on their test pages).
function gradesOf(ss, id) {
  return rows(ss, ANSWERS).filter((r) => String(r['Trainee ID']) === id && r.Grade)
    .map((r) => ({ chapter: r.Chapter, grade: r.Grade, comments: r['Trainer comments'] || '', at: r['Graded on'] }));
}

// ---------- one trainee's saved progress ----------
function load(ss, id) {
  const t = rows(ss, TRAINEES).find((r) => String(r['Trainee ID']) === id);
  if (!t) return { ok: true, found: false };
  let progress = null;
  let created = null;
  const ds = ss.getSheetByName(DATA);
  const r = ds ? findRow(ds, id) : -1;
  if (r > 0) {
    const v = ds.getRange(r, 1, 1, ds.getLastColumn()).getValues()[0];
    const n = Number(v[5]) || 0;
    created = v[3];
    try { progress = JSON.parse(v.slice(D_FIRST - 1, D_FIRST - 1 + n).map((x) => String(x).replace(/^~/, '')).join('')); } catch (e) { progress = null; }
  }
  if (!progress) { try { progress = JSON.parse(t['Progress JSON']); } catch (e) { progress = null; } } // rows saved before "Progress data" existed
  return { ok: true, found: true, profile: { id: id, name: t.Name, avatar: t.Avatar, created: created }, progress: progress, updated: t['Last update'] };
}

// ---------- trainer only ----------
function trainerOnly(d) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('trainer_fails') || 0);
  if (fails >= MAX_FAILS) return json({ ok: false, error: 'too many tries' });
  const pw = PropertiesService.getScriptProperties().getProperty('TRAINER_PASSWORD');
  if (!pw) return json({ ok: false, error: 'no trainer password' });
  if (String(d.password || '') !== pw) {
    cache.put('trainer_fails', String(fails + 1), 600);
    Utilities.sleep(800);
    return json({ ok: false, error: 'wrong password' });
  }
  return null; // allowed
}

function summaries(ss) {
  const list = rows(ss, TRAINEES);
  list.forEach((r) => { delete r['Progress JSON']; });
  return list;
}

function removeTrainee(ss, id) {
  return removeRows(ss, [TRAINEES, ANSWERS, DATA, HANGMAN, HANGMAN_FULL], id);
}

function removeRows(ss, names, id) {
  if (!id) return { ok: false, error: 'no id' };
  let n = 0;
  names.forEach((name) => {
    const sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    const ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0]) === id) { sh.deleteRow(i + 2); n++; }
    }
  });
  return { ok: true, removed: n };
}

// ---------- helpers ----------
// A sheet's rows as objects keyed by the header row (includes any columns trainers added).
function rows(ss, name) {
  const sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const v = sh.getDataRange().getValues();
  const head = v.shift().map(String);
  return v.filter((r) => r[0] !== '').map((r) => {
    const o = {};
    head.forEach((h, i) => { if (h) o[h] = r[i]; });
    return o;
  });
}

// Get or create a sheet with a bold, frozen header row.
function sheet(ss, name, head) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#E1ECFF');
    sh.setFrozenRows(1);
    sh.setColumnWidth(head.length, 420);
  }
  return sh;
}

function dataSheet(ss) {
  const existed = !!ss.getSheetByName(DATA);
  const sh = sheet(ss, DATA, D_HEAD);
  if (!existed) sh.hideSheet();
  return sh;
}

function findRow(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return -1;
}

// Update the row whose key columns match, or append a new row.
function upsert(sh, keyCols, keyVals, row) {
  const last = sh.getLastRow();
  let target = -1;
  if (last > 1) {
    const width = Math.max.apply(null, keyCols);
    const data = sh.getRange(2, 1, last - 1, width).getValues();
    for (let i = 0; i < data.length; i++) {
      if (keyCols.every((c, k) => String(data[i][c - 1]) === String(keyVals[k]))) { target = i + 2; break; }
    }
  }
  if (target === -1) sh.appendRow(row);
  else sh.getRange(target, 1, 1, row.length).setValues([row]);
}

// Text typed by trainees is stored as plain text, never as a formula.
function safe(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function clip(s) {
  s = String(s);
  return s.length > CELL_MAX ? s.slice(0, CELL_MAX) + '\n…(truncated)' : s;
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
