/* CloudCore Trainee Academy - app engine (no build step, no dependencies) */
(function () {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const app = $('#app');
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const store = {
    get(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } }
  };
  const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
  const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => a[k], o); t[last] = v; };
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- state ----------
  const KEY_EDITS = 'cca_course_edits';
  const KEY_PROFILES = 'cca_profiles';
  const progKey = (id) => 'cca_progress_' + id;
  let course = store.get(KEY_EDITS) || clone(window.COURSE);
  if (!course.testVault && window.COURSE.testVault) course.testVault = window.COURSE.testVault;
  let hasEdits = !!store.get(KEY_EDITS);
  const emptyProgress = () => ({ xp: 0, flip: {}, qa: {}, quiz: {}, quizFailed: {}, retryUsed: {}, act: {}, lab: {}, labxp: {}, checks: {}, test: {}, blitz: {}, wg: {}, written: {}, sound: false });
  // Trainee profiles: no auth, just a name per person, each with its own progress in this browser.
  const profiles = Object.assign({ current: null, list: [] }, store.get(KEY_PROFILES) || {});
  const saveProfiles = () => store.set(KEY_PROFILES, profiles);
  const me = () => profiles.list.find((p) => p.id === profiles.current) || null;
  const loadProgress = (id) => Object.assign(emptyProgress(), (id && store.get(progKey(id))) || {});
  let P = loadProgress(profiles.current);
  let editMode = false;
  let cur = null; // { ch, steps, stepIdx }
  let ui = { runs: {}, act: {}, meta: {}, flipped: {}, focusTerm: null };
  const resetUi = () => { ui = { runs: {}, act: {}, meta: {}, flipped: {}, focusTerm: null }; };


  // ---------- test vault ----------
  // The written tests are encrypted in content.js (AES-256-GCM, key from the password via PBKDF2-SHA256).
  // The password is never stored in the site; once entered it unlocks the tests for this browser tab session.
  const VAULT_ITER = 250000;
  const TESTS_OPEN = 'cca_tests_open';
  const u8ToB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const b64ToU8 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  async function vaultKey(pw, salt, iter) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function vaultOpen(vault, pw) {
    const key = await vaultKey(pw, b64ToU8(vault.salt), vault.iter || VAULT_ITER);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToU8(vault.iv) }, key, b64ToU8(vault.data));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  async function vaultSeal(obj, pw) {
    const salt = crypto.getRandomValues(new Uint8Array(16)); const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await vaultKey(pw, salt, VAULT_ITER);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj))));
    return { v: 1, kdf: 'PBKDF2-SHA256', iter: VAULT_ITER, salt: u8ToB64(salt), iv: u8ToB64(iv), data: u8ToB64(ct) };
  }
  let vaultPw = null; // kept in memory only, so edits can be re-encrypted
  const testsLocked = () => course.chapters.some((c) => c.test && c.test.locked && !(c.test.written || []).length);
  function applyUnlocked(map) {
    course.chapters.forEach((c) => { if (map[c.id]) { c.test = c.test || { url: '', questions: [] }; c.test.written = map[c.id]; } });
  }
  async function unlockTests(pw) {
    const map = await vaultOpen(course.testVault, pw); // throws on a wrong password
    vaultPw = pw; applyUnlocked(map);
    // tab-session only (cleared when the tab closes), so a reload doesn't re-lock and edits can be re-encrypted
    try { sessionStorage.setItem(TESTS_OPEN, JSON.stringify({ map, pw })); } catch (e) { /* storage unavailable */ }
  }
  // A copy of the course with the written tests encrypted again (for export and for saved edits).
  async function sealedCourse() {
    const out = clone(course); const map = {};
    out.chapters.forEach((c) => { if (c.test && (c.test.written || []).length) { map[c.id] = c.test.written; delete c.test.written; c.test.locked = true; } });
    if (Object.keys(map).length) {
      let pw = vaultPw;
      if (!pw) {
        pw = prompt('Enter the test password to re-encrypt the tests:'); if (!pw) throw new Error('cancelled');
        if (course.testVault) await vaultOpen(course.testVault, pw); // verify it's the right password
        vaultPw = pw;
      }
      out.testVault = await vaultSeal(map, pw);
    }
    return out;
  }

  // ---------- trainer progress sheet (Google Sheets, see sync/Code.gs) ----------
  // When a sheet is connected it is the source of truth: progress is saved there and loaded back from there.
  // The browser keeps a cache so the site stays fast and works offline; unsaved changes are flagged "dirty"
  // and pushed when the sheet is reachable again.
  const SYNC = window.CCA_SYNC || {};
  const KEY_SYNC = 'cca_sync_state';
  const syncState = store.get(KEY_SYNC) || {};
  const setSync = (id, v) => { syncState[id] = Object.assign(syncState[id] || {}, v); store.set(KEY_SYNC, syncState); };
  let LOADING = null; // trainee id whose progress is being loaded from the sheet
  const syncOn = () => !!(SYNC.url && me() && LOADING !== me().id);
  let syncTimer = null; let syncPending = false; let saveSeq = 0; let offlineWarned = false;
  async function api(body) {
    const r = await fetch(SYNC.url, { method: 'POST', body: JSON.stringify(Object.assign({ key: SYNC.key }, body)), headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
    const d = await r.json();
    if (!d.ok) throw new Error(d.error || 'failed');
    return d;
  }
  function progressSummary() {
    let terms = 0; let termsAll = 0; let qz = 0; let qzAll = 0; let games = 0; let gamesAll = 0; let labs = 0; let labsAll = 0;
    const per = []; const tests = [];
    course.chapters.forEach((ch) => {
      ch.sections.forEach((sec, si) => {
        termsAll += sec.terms.length; terms += sec.terms.filter((_, ti) => P.flip[`${ch.id}|${si}|${ti}`]).length;
        if ((sec.quiz || []).length) { qzAll++; if ((P.quiz[`${ch.id}|${si}`] || 0) >= 60) qz++; }
      });
      (ch.activities || []).forEach((_, ai) => { gamesAll++; if (P.act[`${ch.id}|act|${ai}`]) games++; });
      (ch.labs || []).forEach((_, li) => { labsAll++; if (P.lab[`${ch.id}|${li}`]) labs++; });
      if ((P.written[ch.id] || {}).submitted) tests.push(ch.title);
      per.push(`${ch.num}. ${ch.title}: ${chapterPct(ch)}%`);
    });
    const li = levelInfo();
    return { overall: overallPct(), xp: P.xp, level: `${li.lvl} · ${li.title}`, terms: `${terms}/${termsAll}`, quizzes: `${qz}/${qzAll}`,
      games: `${games}/${gamesAll}`, labs: `${labs}/${labsAll}`, tests: tests.join(', ') || '—', chapters: per.join('\n'),
      hangman: P.hm && P.hm.best ? { best: P.hm.best, runs: P.hm.runs || 0, at: P.hm.at || null } : null,
      hangmanFull: P.hmFull && P.hmFull.best ? { best: P.hmFull.best, runs: P.hmFull.runs || 0, at: P.hmFull.at || null } : null };
  }
  function syncPayload() {
    const p = me();
    // written answers go along with their questions, for chapters whose tests are unlocked in this session
    const written = course.chapters.filter((ch) => writtenOf(ch).length && P.written[ch.id]).map((ch) => ({ ch, c: wtCount(ch) }))
      .filter(({ c }) => c.done || c.submitted)
      .map(({ ch, c }) => ({ chapter: `${ch.num}. ${ch.title}`, status: c.submitted ? `Submitted ${new Date(c.submitted).toLocaleString()}` : 'In progress',
        answered: `${c.done}/${c.total}`, text: writtenText(ch) }));
    return JSON.stringify({ key: SYNC.key, profile: { id: p.id, name: p.name, avatar: avatar(p), created: p.created }, summary: progressSummary(), progress: P, written });
  }
  function syncNow(beacon) {
    clearTimeout(syncTimer); syncTimer = null;
    if (!syncOn()) return;
    syncPending = false;
    const id = me().id; const seq = saveSeq; const body = syncPayload();
    // the page is closing: fire and forget (stays "dirty", so it's pushed again next visit to be sure)
    if (beacon && navigator.sendBeacon) { navigator.sendBeacon(SYNC.url, new Blob([body], { type: 'text/plain;charset=utf-8' })); return; }
    // text/plain keeps this a "simple" request (no CORS preflight), which Apps Script web apps accept
    return fetch(SYNC.url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=utf-8' } })
      .then((r) => r.json()).then((d) => {
        if (!d.ok) throw new Error(d.error);
        if (seq === saveSeq) setSync(id, { dirty: false, synced: Date.now() });
        if (offlineWarned) { offlineWarned = false; toast('☁️ Back online: progress saved'); }
      })
      .catch(() => {
        syncPending = true; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 30000);
        if (!offlineWarned) { offlineWarned = true; toast("⚠️ Couldn't reach the progress sheet. Your progress is kept on this computer and will be saved when you're back online.", 4500); }
      });
  }
  function scheduleSync() {
    if (!syncOn()) return;
    syncPending = true; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 4000);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && syncPending) syncNow(true); });
  window.addEventListener('online', () => { const p = me(); if (p && (syncState[p.id] || {}).dirty) syncNow(); });

  // Load a trainee's progress from the sheet, unless this computer has newer unsaved changes (then push those).
  function pullOrPush(id) {
    if (!SYNC.url || !id) return;
    const st = syncState[id]; const hasLocal = !!store.get(progKey(id));
    if ((st && st.dirty) || (!st && hasLocal)) { syncNow(); return; }
    const blocking = !hasLocal; // nothing on this computer yet: show a loading screen
    if (blocking) { LOADING = id; rerender(); }
    const seq = saveSeq;
    api({ action: 'load', id }).then((d) => {
      if (LOADING === id) LOADING = null;
      if (!d.found) {
        // the trainee was removed by a trainer (or never reached the sheet)
        if (st || blocking) { forgetLocal(id); toast('This trainee is no longer on the trainee list.', 3000); location.hash = '#/who'; rerender(); }
        else syncNow();
        return;
      }
      if (!blocking && (saveSeq !== seq || (syncState[id] || {}).dirty)) return; // new progress made meanwhile wins
      applyServer(id, d, blocking);
    }).catch(() => {
      if (LOADING === id) { LOADING = null; toast("⚠️ Couldn't load your progress from the sheet. Check your connection and pick your name again.", 4000); location.hash = '#/who'; rerender(); }
    });
  }
  function applyServer(id, d, force) {
    const p = profiles.list.find((x) => x.id === id); if (!p) return;
    if (d.profile) { if (d.profile.name) p.name = String(d.profile.name); if (d.profile.avatar) p.avatar = String(d.profile.avatar); if (d.profile.created) p.created = new Date(d.profile.created).getTime() || p.created; }
    if (d.updated) p.last = new Date(d.updated).getTime() || p.last;
    const fresh = Object.assign(emptyProgress(), d.progress || {});
    const changed = JSON.stringify(fresh) !== JSON.stringify(store.get(progKey(id)));
    store.set(progKey(id), fresh); setSync(id, { dirty: false, synced: Date.now() }); saveProfiles();
    if (profiles.current === id) { P = fresh; renderTopbar(); if (changed || force) { resetUi(); rerender(); } }
  }
  function forgetLocal(id) {
    profiles.list = profiles.list.filter((x) => x.id !== id); store.del(progKey(id));
    delete syncState[id]; store.set(KEY_SYNC, syncState);
    if (profiles.current === id) { profiles.current = null; P = emptyProgress(); resetUi(); }
    saveProfiles(); renderTopbar();
  }
  // Name / avatar changes go straight to the sheet.
  function pushProfile(p) {
    if (!SYNC.url) return;
    api({ action: 'profile', id: p.id, name: p.name, avatar: avatar(p) }).catch(() => { if (p.id === profiles.current) scheduleSync(); });
    const r = ROSTER.list && ROSTER.list.find((x) => x.id === p.id); if (r) { r.name = p.name; r.avatar = avatar(p); }
  }
  // The trainee list from the sheet (for "Who's learning?")
  const ROSTER = { list: null, loading: false, err: '', at: 0 };
  function loadRoster(force) {
    if (!SYNC.url || ROSTER.loading || (!force && Date.now() - ROSTER.at < 15000)) return;
    ROSTER.loading = true; ROSTER.err = ''; ROSTER.at = Date.now();
    api({ action: 'roster' }).then((d) => {
      ROSTER.list = (d.trainees || []).map((r) => ({ id: String(r.id), name: String(r.name || '?'), avatar: r.avatar ? String(r.avatar) : '', updated: r.updated, xp: Number(r.xp) || 0, overall: Number(r.overall) || 0 }));
      // trainees removed from the sheet by a trainer disappear from this computer too
      const ids = new Set(ROSTER.list.map((r) => r.id));
      profiles.list.filter((p) => !ids.has(p.id) && syncState[p.id] && !syncState[p.id].dirty).forEach((p) => forgetLocal(p.id));
    }).catch(() => { ROSTER.err = "Couldn't load the trainee list from the progress sheet. Showing trainees on this computer."; })
      .finally(() => { ROSTER.loading = false; if (app.querySelector('.who')) rerender(); });
  }
  async function removeTrainee(id, name) {
    if (!confirm(`Remove trainee “${name}”?\n\nThis deletes their progress and test answers from the progress sheet and from the site, for everyone. It cannot be undone.`)) return false;
    try {
      if (SYNC.url) await api({ action: 'delete', password: trainerPw, id });
    } catch (e) { toast('❌ ' + (TR_ERR[e.message] || `Couldn't remove the trainee (${e.message}).`), 3500); return false; }
    forgetLocal(id);
    if (ROSTER.list) ROSTER.list = ROSTER.list.filter((r) => r.id !== id);
    if (TR.data) TR.data.trainees = (TR.data.trainees || []).filter((r) => String(r['Trainee ID']) !== id);
    toast(`🗑 ${name} removed`);
    return true;
  }

  // ---------- trainer mode ----------
  // The trainer password is checked by the Apps Script (Script property TRAINER_PASSWORD), never stored in the site.
  // Once accepted it's kept for this tab session only, so a reload doesn't log the trainer out.
  const TRAINER = 'cca_trainer';
  let trainerPw = null;
  try { trainerPw = (JSON.parse(sessionStorage.getItem(TRAINER) || 'null') || {}).pw || null; } catch (e) { /* storage unavailable */ }
  const isTrainer = () => !!trainerPw;
  const canEdit = () => isTrainer() || !SYNC.url; // without a sheet there's nothing to check the password against
  const TR = { data: null, loading: false, err: '', sort: 'last', dir: -1, prog: {}, draft: {}, saving: null, filter: 'all' }; // prog: id -> {loading, err, p}; draft: answer row -> {grade, comments}
  const TR_ERR = {
    'wrong password': '❌ Wrong trainer password.',
    'no trainer password': 'The sheet has no trainer password yet. In Apps Script: ⚙️ Project Settings → Script properties → add TRAINER_PASSWORD.',
    'too many tries': '⏳ Too many wrong tries. Wait 10 minutes and try again.',
    'no profile': 'The sheet is running an older script. Paste the new sync/Code.gs into Apps Script and redeploy (Manage deployments → Edit → New version).',
    'no id': 'The sheet is running an older script. Paste the new sync/Code.gs into Apps Script and redeploy (Manage deployments → Edit → New version).',
  };
  const trainerFetch = (pw) => api({ action: 'list', password: pw });
  // ---------- test grades (given by trainers in the dashboard, shown to trainees on their test) ----------
  const GRADES = { id: null, list: [], loading: false };
  const gradeKind = (g) => (/^✅/.test(g) ? 'yes' : /^❌/.test(g) ? 'no' : /^💬/.test(g) ? 'comments' : '');
  const GRADE_UI = { yes: ['✅', 'Yes', 'Passed'], no: ['❌', 'No', 'Not passed yet'], comments: ['💬', 'Yes, with comments', 'Passed, with comments'] };
  const chLabel = (ch) => `${ch.num}. ${ch.title}`; // how the sheet names a chapter test
  function loadGrades(force) {
    const p = me(); if (!SYNC.url || !p || GRADES.loading || (!force && GRADES.id === p.id)) return;
    GRADES.loading = true; const id = p.id;
    api({ action: 'grades', id }).then((d) => { GRADES.id = id; GRADES.list = d.grades || []; })
      .catch(() => { GRADES.id = id; GRADES.list = []; })
      .finally(() => { GRADES.loading = false; if (me() && me().id === id && app.querySelector('.wt, .lockbox, .progress-page')) rerender(); });
  }
  const gradeFor = (ch) => (GRADES.id === (me() || {}).id ? GRADES.list.find((g) => String(g.chapter) === chLabel(ch)) : null);
  function gradeBanner(ch) {
    const g = gradeFor(ch); if (!g) return '';
    const k = gradeKind(String(g.grade)); const ui = GRADE_UI[k]; if (!ui) return '';
    return `<div class="grade-banner g-${k}"><b>🧑‍🏫 Your trainer's verdict: ${ui[0]} ${ui[2]}</b>${g.at ? ` <span class="muted small">${fmtDate(g.at)}</span>` : ''}
      ${k === 'comments' && g.comments ? `<p class="grade-comments" dir="auto">${esc(String(g.comments))}</p>` : ''}</div>`;
  }
  const trErr = (e) => TR_ERR[e.message] || `Couldn't reach the progress sheet (${e.message}). Check your connection and try again.`;
  const onTrainerPage = () => /^#\/trainer/.test(location.hash);
  function trainerProgress(id) {
    const e = TR.prog[id] = { loading: true };
    api({ action: 'trainee', password: trainerPw, id }).then((d) => { e.p = d.found && d.progress ? Object.assign(emptyProgress(), d.progress) : null; e.missing = !d.found || !d.progress; })
      .catch((ex) => { e.err = TR_ERR[ex.message] || (ex.message === 'no profile' || ex.message === 'failed' ? 'The sheet is running an older script. Push sync/Code.gs (or redeploy it) to see the detailed progress.' : `Couldn't load the detailed progress (${ex.message}).`); })
      .finally(() => { e.loading = false; if (location.hash === '#/trainer/' + encodeURIComponent(id)) rerender(); });
  }
  function trainerLoad() {
    TR.prog = {}; TR.draft = {};
    TR.loading = true; TR.err = ''; if (onTrainerPage()) rerender();
    trainerFetch(trainerPw).then((d) => { TR.data = d; })
      .catch((e) => { TR.err = trErr(e); if (e.message === 'wrong password') trainerLogout(true); })
      .finally(() => { TR.loading = false; if (onTrainerPage()) rerender(); });
  }
  function trainerLogin(pw, d) {
    trainerPw = pw; TR.data = d; TR.err = '';
    try { sessionStorage.setItem(TRAINER, JSON.stringify({ pw })); } catch (e) { /* storage unavailable */ }
    renderTopbar();
  }
  function trainerLogout(quiet) {
    trainerPw = null; TR.data = null;
    try { sessionStorage.removeItem(TRAINER); } catch (e) { /* storage unavailable */ }
    if (editMode) toggleEdit();
    renderTopbar(); if (!quiet) toast('🔒 Trainer mode locked');
  }
  const saveP = () => {
    const p = me(); if (!p || LOADING === p.id) return;
    store.set(progKey(p.id), P); p.last = Date.now(); saveProfiles();
    if (SYNC.url) { saveSeq++; setSync(p.id, { dirty: true }); scheduleSync(); }
  };
  function selectProfile(id) {
    profiles.current = id; saveProfiles(); P = loadProgress(id); resetUi(); renderTopbar();
  }
  function createProfile(name) {
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    profiles.list.push({ id, name, created: Date.now(), last: Date.now() });
    selectProfile(id); saveP(); syncNow(); ROSTER.at = 0; return id;
  }
  const AVATARS = ['🦊', '🐼', '🐙', '🦉', '🐢', '🐧', '🦄', '🐝', '🐬', '🦁', '🐸', '🐨'];
  // the trainee's chosen avatar, or one derived from their name until they pick
  const avatar = (p) => (p && p.avatar) || AVATARS[[...String(p ? p.name : '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATARS.length];
  const AVATAR_CHOICES = ['🦊', '🐼', '🐙', '🦉', '🐢', '🐧', '🦄', '🐝', '🐬', '🦁', '🐸', '🐨', '🐯', '🐻', '🐰', '🐶', '🐱', '🐵', '🦖', '🐳', '🦋', '🐞', '🦜', '🦩', '🐲', '🦔', '🐿️', '🦦', '🐹', '🦭',
    '🤖', '👾', '🧙', '🦸', '🥷', '🧑‍💻', '👩‍🚀', '🕵️', '🧑‍🔧', '🧑‍🔬', '☁️', '⚡', '🔥', '🌈', '🚀', '🛸', '💾', '🖥️', '🔌', '🧠', '🎮', '🎯', '🏆', '💎', '🍕', '☕', '🌵', '🍀', '⭐', '🌙'];
  const fmtDate = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  let saveTimer;
  const saveCourseNow = () => {
    clearTimeout(saveTimer); hasEdits = true; updateEditBar();
    sealedCourse().then((c) => store.set(KEY_EDITS, c)).catch(() => toast('⚠️ Edits not saved: the test password is needed', 3000));
  };
  const saveCourse = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveCourseNow, 300); };
  const renumber = () => course.chapters.forEach((c, i) => { c.num = i + 1; });

  // ---------- XP & levels ----------
  const TITLES = ['Cloud Cadet', 'Cable Untangler', 'Packet Pusher', 'Shell Wrangler', 'LUN Tamer', 'Snapshot Sage', 'vMotion Master', 'Core Legend'];
  const XP_PER_LEVEL = 150;
  const levelInfo = () => { const lvl = Math.floor(P.xp / XP_PER_LEVEL) + 1; return { lvl, title: TITLES[Math.min(lvl - 1, TITLES.length - 1)], into: P.xp % XP_PER_LEVEL }; };
  function addXP(n) {
    const before = levelInfo().lvl;
    P.xp += n; saveP();
    toast(`+${n} XP ⭐`);
    const after = levelInfo();
    if (after.lvl > before) { setTimeout(() => { toast(`🎉 Level up! You're now a ${after.title}`, 3200); confetti(120); }, 400); }
    renderTopbar();
  }

  // ---------- feedback: toast, confetti, sound ----------
  let toastTimer;
  function toast(msg, ms = 1600) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
  function confetti(n = 80) {
    if (reducedMotion) return;
    const colors = ['#4C97FF', '#9966FF', '#FFAB19', '#59C059', '#FF6680', '#FFBF00', '#5CB1D6'];
    const box = document.createElement('div'); box.className = 'confetti';
    for (let i = 0; i < n; i++) {
      const s = document.createElement('i');
      s.style.left = Math.random() * 100 + 'vw';
      s.style.background = colors[i % colors.length];
      s.style.animationDelay = Math.random() * 0.35 + 's';
      s.style.animationDuration = 1.6 + Math.random() * 1.4 + 's';
      box.appendChild(s);
    }
    document.body.appendChild(box); setTimeout(() => box.remove(), 3600);
  }
  let actx;
  function beep(ok) {
    if (!P.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(); const g = actx.createGain(); const t = actx.currentTime;
      const fs = ok ? [523, 659, 784] : [233, 185];
      o.type = 'triangle'; fs.forEach((f, i) => o.frequency.setValueAtTime(f, t + i * 0.09));
      g.gain.setValueAtTime(0.07, t); g.gain.exponentialRampToValueAtTime(0.0001, t + fs.length * 0.09 + 0.15);
      o.connect(g).connect(actx.destination); o.start(t); o.stop(t + fs.length * 0.09 + 0.2);
    } catch (e) { /* audio unavailable */ }
  }

  const MASCOT = `<svg class="mascot" viewBox="0 0 130 100" aria-hidden="true">
    <g fill="#2B5BB8"><circle cx="38" cy="58" r="25"/><circle cx="66" cy="42" r="31"/><circle cx="95" cy="57" r="24"/><rect x="36" y="56" width="62" height="29" rx="14"/></g>
    <g fill="#fff"><circle cx="38" cy="58" r="21"/><circle cx="66" cy="42" r="27"/><circle cx="95" cy="57" r="20"/><rect x="38" y="58" width="58" height="23" rx="11"/></g>
    <circle cx="55" cy="54" r="5" fill="#2B2D42"/><circle cx="79" cy="54" r="5" fill="#2B2D42"/>
    <circle cx="56.5" cy="52.5" r="1.6" fill="#fff"/><circle cx="80.5" cy="52.5" r="1.6" fill="#fff"/>
    <circle cx="47" cy="64" r="4.5" fill="#FF9DB5" opacity=".75"/><circle cx="88" cy="64" r="4.5" fill="#FF9DB5" opacity=".75"/>
    <path d="M60 64 q7 7 14 0" stroke="#2B2D42" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`;
  const GREETINGS = [
    'Ready to learn something cool today? ☁️',
    'Every expert was once a trainee. Let\'s go! 🚀',
    'Tip: flip ALL the cards in a section to unlock its quiz.',
    'Packets, LUNs, vMotion… you\'ve got this! 💪',
    'Stuck in a lab? Try alone first, then ask your mentor.',
    'Fun fact: WAFL never overwrites a block in place. 🤓',
    'Flipped a card? Now find out what really happens behind it. 🔎'
  ];

  // ---------- course structure ----------
  function stepsOf(ch) {
    const s = [];
    (ch.sections || []).forEach((sec, i) => {
      s.push({ type: 'learn', i });
      if (editMode || (sec.quiz && sec.quiz.length)) s.push({ type: 'quiz', i });
    });
    (ch.activities || []).forEach((a, i) => s.push({ type: 'act', i }));
    (ch.labs || []).forEach((l, i) => s.push({ type: 'lab', i }));
    if (ch.test || editMode) s.push({ type: 'test' });
    return s;
  }
  function stepMeta(ch, st) {
    switch (st.type) {
      case 'learn': return { icon: '📖', label: ch.sections[st.i].title };
      case 'quiz': return { icon: '❓', label: 'Quiz: ' + ch.sections[st.i].title };
      case 'act': { const a = ch.activities[st.i]; return { icon: (GAME_TYPES[a.type] || ['🎮'])[0], label: a.title }; }
      case 'lab': { const l = ch.labs[st.i]; return { icon: { external: '🔗', checklist: '✅', interactive: '🕹️' }[l.kind] || '🧪', label: l.title }; }
      default: return { icon: '🏆', label: 'Chapter test' };
    }
  }
  const hasTestQs = (ch) => !!(ch.test && ch.test.questions && ch.test.questions.length);
  function countable(ch, st) {
    if (st.type === 'quiz') return !!(ch.sections[st.i].quiz || []).length;
    if (st.type === 'test') return hasTestQs(ch) || writtenOf(ch).length > 0 || !!(ch.test && ch.test.locked);
    return true;
  }
  function stepDone(ch, st) {
    switch (st.type) {
      case 'learn': return ch.sections[st.i].terms.every((_, j) => P.flip[`${ch.id}|${st.i}|${j}`]);
      case 'quiz': return (P.quiz[`${ch.id}|${st.i}`] || 0) >= 60;
      case 'act': return !!P.act[`${ch.id}|act|${st.i}`];
      case 'lab': return !!P.lab[`${ch.id}|${st.i}`];
      default: return (!hasTestQs(ch) || (P.test[ch.id] || 0) >= 70) && (!(writtenOf(ch).length || (ch.test && ch.test.locked)) || !!wtCount(ch).submitted);
    }
  }
  function realSteps(ch) { const m = editMode; editMode = false; const s = stepsOf(ch); editMode = m; return s; }
  function chapterPct(ch, prog) {
    const saved = P; if (prog) P = prog;
    const s = realSteps(ch).filter((st) => countable(ch, st));
    const pct = s.length ? Math.round((s.filter((st) => stepDone(ch, st)).length / s.length) * 100) : 0;
    P = saved; return pct;
  }
  function overallPct(prog) {
    const saved = P; if (prog) P = prog;
    let all = 0; let done = 0;
    course.chapters.forEach((ch) => realSteps(ch).forEach((st) => { if (countable(ch, st)) { all++; if (stepDone(ch, st)) done++; } }));
    P = saved; return all ? Math.round((done / all) * 100) : 0;
  }
  function findContinue() {
    for (const ch of course.chapters) {
      const s = realSteps(ch);
      const idx = s.findIndex((st) => countable(ch, st) && !stepDone(ch, st));
      if (idx >= 0) return { ch, step: idx };
    }
    const last = course.chapters[course.chapters.length - 1];
    return { ch: last, step: 0 };
  }
  function learnStepIndex(ch, secIdx) { return realSteps(ch).findIndex((st) => st.type === 'learn' && st.i === secIdx); }

  // ---------- topbar / editbar ----------
  function renderTopbar() {
    const p = me();
    $('#whoBtn').innerHTML = p ? `<span class="av">${avatar(p)}</span> ${esc(p.name)}` : '👤 Who are you?';
    $('#xpPill').hidden = !p;
    const li = levelInfo();
    $('#xpPill').innerHTML = `<b>Lv ${li.lvl}</b> ${esc(li.title)} · ⭐ ${P.xp} XP<span class="xp-mini"><i style="width:${(li.into / XP_PER_LEVEL) * 100}%"></i></span>`;
    $('#soundBtn').textContent = P.sound ? '🔊' : '🔇';
    $('#soundBtn').title = P.sound ? 'Sound on' : 'Sound off';
    $('#editBtn').classList.toggle('on', editMode);
    $('#editBtn').textContent = editMode ? '✅ Done editing' : '✏️ Edit';
    $('#editBtn').hidden = !canEdit() && !editMode;
    $('#trainerBtn').hidden = !SYNC.url;
    $('#trainerBtn').classList.toggle('on', isTrainer());
    $('#trainerBtn').innerHTML = isTrainer() ? '🧑‍🏫 <span>Trainer</span>' : '🧑‍🏫';
    $('#trainerBtn').title = isTrainer() ? 'Trainer dashboard' : 'Trainer login';
  }
  function updateEditBar() {
    $('#editbar').hidden = !editMode;
    $('#editState').textContent = hasEdits ? 'You have unpublished edits saved in this browser.' : 'No edits yet.';
    $('#localBanner').hidden = !hasEdits || editMode;
  }

  // ---------- router ----------
  function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    const page = ['glossary', 'progress', 'arcade', 'who', 'hangman'].includes(parts[0]) ? parts[0] : '';
    document.querySelectorAll('.topnav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#/' + page));
    if (parts[0] === 'trainer') return renderTrainer(parts[1] ? decodeURIComponent(parts[1]) : null);
    if (LOADING && me() && LOADING === me().id && parts[0] !== 'who') {
      cur = null; app.innerHTML = `<div class="placeholder"><div class="trophy spin-slow">☁️</div><h2>Loading ${esc(me().name)}'s progress…</h2><p class="muted">Fetching it from the progress sheet.</p></div>`; return;
    }
    if (parts[0] === 'hangman') return renderHangman(); // open to everyone, no trainee needed
    if (!me() || parts[0] === 'who') return renderWho();
    if (parts[0] === 'c') {
      const ch = course.chapters.find((c) => c.id === parts[1]);
      if (ch && parts[2] === 'all') return renderAllTerms(ch);
      if (ch) return renderChapter(ch, parseInt(parts[2] || '0', 10) || 0);
    }
    if (parts[0] === 'glossary') return renderGlossary();
    if (parts[0] === 'progress') return renderProgress();
    if (parts[0] === 'arcade') return renderArcade();
    if (parts[0] === 'hangman') return renderHangman();
    renderHome();
  }
  function rerender() { const y = window.scrollY; app.classList.add('no-anim'); route(); window.scrollTo(0, y); }
  window.addEventListener('hashchange', () => { stopBlitz(); ui.focusTerm = null; app.classList.remove('no-anim'); route(); window.scrollTo(0, 0); });

  // ---------- HOME / MAP ----------
  function renderHome() {
    cur = null;
    const li = levelInfo();
    const allTerms = course.chapters.reduce((n, c) => n + (c.sections || []).reduce((m, s) => m + s.terms.length, 0), 0);
    const learned = Object.keys(P.flip).length;
    const doneCh = course.chapters.filter((c) => chapterPct(c) === 100).length;
    const next = findContinue();
    const started = P.xp > 0;
    const nodes = course.chapters.map((c, i) => {
      const pct = chapterPct(c);
      return `<a class="node pos-${i % 4} ${pct === 100 ? 'complete' : ''}" href="#/c/${esc(c.id)}/0" style="--c:${esc(c.color)}">
        <span class="node-bubble" style="--p:${pct}"><span class="node-face"><span class="node-icon">${esc(c.icon)}</span></span><span class="node-num">${c.num}</span>${pct === 100 ? '<span class="node-star">⭐</span>' : ''}</span>
        <span class="node-label"><b>${esc(c.title)}</b>${c.he && c.he !== c.title ? `<small dir="rtl">${esc(c.he)}</small>` : ''}
          <span class="chips">${c.duration ? `<span class="chip">⏱ ${esc(c.duration)}</span>` : ''}${c.mode ? `<span class="chip">${esc(c.mode)}</span>` : ''}</span>
          <span class="mini-bar"><i style="width:${pct}%"></i></span></span></a>`;
    }).join('');
    app.innerHTML = `
      <section class="hero">
        <div class="hero-mascot">${MASCOT}<div class="bubble"><b>Hi ${esc(me().name)}!</b> ${esc(GREETINGS[Math.floor(Math.random() * GREETINGS.length)])}</div></div>
        <div class="hero-text">
          <h1>${esc(course.title)}</h1>
          <p class="lead">Your road from day one to production, one chapter at a time. Flip cards, crush quizzes, play mini-games and conquer the labs.</p>
          <div class="stats">
            <div class="stat" style="--c:#9966FF"><b>Lv ${li.lvl}</b><span>${esc(li.title)}</span></div>
            <div class="stat" style="--c:#FFAB19"><b>${P.xp}</b><span>XP</span></div>
            <div class="stat" style="--c:#59C059"><b>${learned}/${allTerms}</b><span>terms learned</span></div>
            <div class="stat" style="--c:#4C97FF"><b>${doneCh}/${course.chapters.length}</b><span>chapters done</span></div>
          </div>
          <a class="btn big" style="--c:#59C059" href="#/c/${esc(next.ch.id)}/${next.step}">▶ ${started ? 'Continue' : 'Start'}: ${esc(next.ch.title)}</a>
        </div>
      </section>
      <section class="map-wrap">
        <h2 class="map-title">🗺️ The road to Core Legend</h2>
        <div class="map" id="map"><svg class="map-path" aria-hidden="true"></svg>${nodes}
          ${editMode ? '<button class="btn" style="--c:#9966FF" data-act="chAdd">+ Add chapter</button>' : ''}
        </div>
      </section>`;
    requestAnimationFrame(drawPath);
  }
  function drawPath() {
    const map = $('#map'); if (!map) return;
    const svg = map.querySelector('.map-path');
    const r0 = map.getBoundingClientRect();
    const pts = [...map.querySelectorAll('.node-bubble')].map((b) => { const r = b.getBoundingClientRect(); return [r.left - r0.left + r.width / 2, r.top - r0.top + r.height / 2]; });
    svg.setAttribute('width', r0.width); svg.setAttribute('height', r0.height);
    let d = pts.length ? `M${pts[0][0]} ${pts[0][1]}` : '';
    for (let i = 1; i < pts.length; i++) { const [x0, y0] = pts[i - 1]; const [x1, y1] = pts[i]; const my = (y0 + y1) / 2; d += ` C${x0} ${my} ${x1} ${my} ${x1} ${y1}`; }
    svg.innerHTML = `<path d="${d}" />`;
  }
  window.addEventListener('resize', () => requestAnimationFrame(drawPath));

  // ---------- CHAPTER ----------
  function renderChapter(ch, stepIdx) {
    const steps = stepsOf(ch);
    stepIdx = Math.max(0, Math.min(stepIdx, steps.length - 1));
    cur = { ch, steps, stepIdx };
    const st = steps[stepIdx];
    app.innerHTML = `<div class="chapter" style="--c:${esc(ch.color)}">
      ${chapterHead(ch)}
      ${steps.length ? stepsNav(ch, steps, stepIdx) : ''}
      <div class="stage">${st ? renderStep(ch, st) : '<div class="empty">This chapter is empty. Turn on Edit mode to add sections.</div>'}</div>
      ${st ? stageNav(ch, steps, stepIdx) : ''}
    </div>`;
    if (ui.focusTerm) { const inp = app.querySelector(`.term-in[data-k="${ui.focusTerm}"], .focusable[data-k="${ui.focusTerm}"]`); if (inp) inp.focus({ preventScroll: true }); }
  }
  function chapterHead(ch) {
    const pct = chapterPct(ch);
    const view = `
      <div class="ch-head">
        <a href="#/" class="back">← Map</a>
        <div class="ch-title"><span class="ch-icon">${esc(ch.icon)}</span>
          <div><div class="ch-kicker">Chapter ${ch.num}${ch.duration ? ' · ⏱ ' + esc(ch.duration) : ''}${ch.mode ? ' · ' + esc(ch.mode) : ''}</div>
          <h1>${esc(ch.title)} ${ch.he && ch.he !== ch.title ? `<span class="he" dir="rtl">${esc(ch.he)}</span>` : ''}</h1></div></div>
        <div class="ch-progress"><div class="bar"><i style="width:${pct}%"></i></div><b>${pct}%</b></div>
        ${(ch.sections || []).length ? `<a class="btn sm" style="--c:#5CB1D6" href="#/c/${esc(ch.id)}/all">📋 All terms</a>` : ''}
      </div>`;
    if (!editMode) return view;
    return view + `
      <div class="edit-panel">
        <div class="edit-grid">
          <label>Title<input data-bind="title" value="${esc(ch.title)}"></label>
          <label>Hebrew name<input data-bind="he" dir="rtl" value="${esc(ch.he)}"></label>
          <label>Duration<input data-bind="duration" value="${esc(ch.duration)}"></label>
          <label>Mode<input data-bind="mode" value="${esc(ch.mode)}"></label>
          <label>Icon (emoji)<input data-bind="icon" value="${esc(ch.icon)}"></label>
          <label>Color<input type="color" data-bind="color" value="${esc(ch.color)}"></label>
        </div>
        <label>Intro<textarea data-bind="intro" rows="3">${esc(ch.intro)}</textarea></label>
        <div class="row">
          <button class="btn sm" data-act="secAdd" data-i="${(ch.sections || []).length - 1}">+ Section</button>
          <button class="btn sm" data-act="labAdd">+ Lab</button>
          <button class="btn sm" data-act="testToggle">${ch.test ? '− Remove chapter test' : '+ Chapter test'}</button>
          <button class="btn sm" style="--c:#5CB1D6" data-act="chJson">{ } Edit chapter JSON</button>
          <button class="btn sm ghost" data-act="chMove" data-d="-1">◀ Move earlier</button>
          <button class="btn sm ghost" data-act="chMove" data-d="1">Move later ▶</button>
          <button class="btn sm danger" data-act="chDel">Delete chapter</button>
        </div>
      </div>`;
  }
  function stepsNav(ch, steps, idx) {
    const items = steps.map((st, i) => {
      const m = stepMeta(ch, st); const done = !editMode && countable(ch, st) && stepDone(ch, st);
      return `<a class="step-dot t-${st.type} ${done ? 'done' : ''} ${i === idx ? 'cur' : ''}" href="#/c/${esc(ch.id)}/${i}" title="${esc(m.label)}"><span>${done ? '✔' : m.icon}</span></a>`;
    }).join('');
    const m = stepMeta(ch, steps[idx]);
    return `<nav class="steps" aria-label="Chapter steps">${items}</nav><div class="step-caption">Step ${idx + 1} of ${steps.length} · <b>${m.icon} ${esc(m.label)}</b></div>`;
  }
  function stageNav(ch, steps, idx) {
    const ci = course.chapters.indexOf(ch);
    const prev = idx > 0 ? `<a class="btn ghost" href="#/c/${esc(ch.id)}/${idx - 1}">← Back</a>` : '<a class="btn ghost" href="#/">← Map</a>';
    let next;
    if (idx < steps.length - 1) next = `<a class="btn" href="#/c/${esc(ch.id)}/${idx + 1}">Next →</a>`;
    else if (ci < course.chapters.length - 1) next = `<a class="btn" style="--c:#59C059" href="#/c/${esc(course.chapters[ci + 1].id)}/0">Next chapter: ${esc(course.chapters[ci + 1].title)} →</a>`;
    else next = '<a class="btn" style="--c:#59C059" href="#/">🏁 Back to map</a>';
    return `<div class="stage-nav">${prev}${next}</div>`;
  }
  function renderStep(ch, st) {
    switch (st.type) {
      case 'learn': return editMode ? learnEdit(ch, st.i) : learnStep(ch, st.i);
      case 'quiz': return editMode
        ? quizEdit(ch, `sections.${st.i}.quiz`, 'Mini quiz') + '<hr class="edit-sep">' + quizEdit(ch, `sections.${st.i}.retry`, 'Extra questions', 'Used only after a trainee fails this quiz, so a retry shows new questions. Add at least as many as the quiz has.')
        : quizRun(ch, `${ch.id}|${st.i}`, ch.sections[st.i].quiz, 'quiz', st.i);
      case 'act': return actStep(ch, st.i);
      case 'lab': return labStep(ch, st.i);
      default: return testStep(ch);
    }
  }

  // ----- learn -----
  function introBubble(ch) {
    return ch.intro ? `<div class="intro">${MASCOT}<div class="bubble" dir="auto">${fmt(ch.intro)}</div></div>` : '';
  }
  function learnStep(ch, i) {
    const sec = ch.sections[i]; const base = `${ch.id}|${i}`;
    const seen = sec.terms.filter((_, j) => P.flip[`${base}|${j}`]).length;
    const all = seen === sec.terms.length;
    const flipped = ui.flipped[base] || (ui.flipped[base] = {});
    const cards = sec.terms.map((t, j) => `
      <button class="card ${flipped[j] ? 'flipped' : ''} ${P.flip[`${base}|${j}`] ? 'seen' : ''}" data-act="flip" data-j="${j}" style="--d:${j * 40}ms">
        <span class="card-inner">
          <span class="card-front"><span class="card-term" dir="auto">${esc(t.t)}</span><span class="card-tap">${P.flip[`${base}|${j}`] ? '✔ learned' : 'tap to flip ↻'}</span></span>
          <span class="card-back"><b dir="auto">${esc(t.t)}</b><span dir="auto">${fmt(t.d)}</span></span>
        </span></button>`).join('');
    const quizIdx = cur.steps.findIndex((s) => s.type === 'quiz' && s.i === i);
    return `${i === 0 ? introBubble(ch) : ''}
      <div class="stage-head"><h2 dir="auto">${esc(sec.title)}${sec.he ? ` <span class="he" dir="rtl">${esc(sec.he)}</span>` : ''}</h2>
        <div class="row"><span class="pill" id="flipCount">${seen}/${sec.terms.length} learned</span><button class="btn sm ghost" data-act="flipAll">Flip all ↻</button></div></div>
      <p class="hint">${all ? '🎉 All cards learned! ' + (quizIdx >= 0 ? `<a href="#/c/${esc(ch.id)}/${quizIdx}">Take the mini quiz →</a>` : '') : 'Tap a card to flip it. Learn them all to complete this section ✨'}</p>
      <div class="cards">${cards || '<div class="empty">No terms yet.</div>'}</div>
      ${researchNote(ch)}`;
  }
  function researchNote(ch) {
    return `<div class="research">🔎 <div><b>Cards are just the headline.</b> For each term, research online what really happens behind the scenes: the process, step by step, and why it exists. Could you explain it on a whiteboard?
      <a href="#/c/${esc(ch.id)}/all">Open 📋 All terms</a> for research shortcuts.</div></div>`;
  }
  function learnEdit(ch, i) {
    const sec = ch.sections[i]; const p = `sections.${i}`;
    const terms = sec.terms.map((t, j) => `
      <div class="edit-term">
        <input data-bind="${p}.terms.${j}.t" value="${esc(t.t)}" placeholder="Term" dir="auto">
        <textarea data-bind="${p}.terms.${j}.d" rows="2" placeholder="Explanation" dir="auto">${esc(t.d)}</textarea>
        <div class="col"><button class="icon-btn" title="Move up" data-act="termUp" data-i="${i}" data-j="${j}">↑</button><button class="icon-btn danger" title="Delete term" data-act="termDel" data-i="${i}" data-j="${j}">🗑</button></div>
      </div>`).join('');
    return `${i === 0 ? introBubble(ch) : ''}
      <div class="edit-panel">
        <div class="edit-grid"><label>Section title<input data-bind="${p}.title" value="${esc(sec.title)}"></label>
        <label>Hebrew subtitle (optional)<input data-bind="${p}.he" dir="rtl" value="${esc(sec.he || '')}"></label></div>
        <div class="row"><button class="btn sm" data-act="secAdd" data-i="${i}">+ Add section after</button>
          <button class="btn sm ghost" data-act="secUp" data-i="${i}">↑ Move section up</button>
          <button class="btn sm danger" data-act="secDel" data-i="${i}">Delete section</button></div>
      </div>
      <h3>Terms (${sec.terms.length})</h3>
      <div class="edit-terms">${terms}</div>
      <button class="btn" style="--c:#59C059" data-act="termAdd" data-i="${i}">+ Add term</button>`;
  }

  // ----- quiz engine (mini quizzes + chapter tests) -----
  // Builds one attempt. After a failed mini quiz, the next attempt uses fresh questions from the
  // subsection's retry pool (unseen ones first), so a trainee who fails doesn't see the same questions again.
  function newRun(ch, key, qs, kind, secIdx) {
    let list = qs.map((q, i) => ({ q, id: String(i) })); let bonus = false;
    const pool = kind === 'quiz' ? (ch.sections[secIdx].retry || []) : [];
    if (pool.length && P.quizFailed[key]) {
      const used = P.retryUsed[key] || [];
      const all = pool.map((_, i) => i);
      const fresh = shuffle(all.filter((i) => !used.includes(i)));
      if (fresh.length) {
        // unseen extra questions first, topped up with older extras if the pool is smaller than the quiz
        const pick = fresh.concat(shuffle(all.filter((i) => used.includes(i)))).slice(0, qs.length);
        P.retryUsed[key] = [...new Set(used.concat(pick))];
        list = pick.map((i) => ({ q: pool[i], id: 'r' + i })); bonus = true;
      } else {
        P.retryUsed[key] = []; // extras used up: this attempt uses the original questions, the next failure starts the extras again
      }
      saveP();
    }
    return { idx: 0, ans: [], n: qs.length, qs: list.map((x) => x.q), ids: list.map((x) => x.id), bonus, finished: false, gained: 0,
      perm: list.map((x) => shuffle(x.q.o.map((_, i) => i))) }; // options in a fresh random order every attempt
  }
  function quizRun(ch, key, baseQs, kind, secIdx) {
    if (!baseQs || !baseQs.length) return '<div class="empty">No questions yet.</div>';
    let r = ui.runs[key];
    if (!r || r.n !== baseQs.length) r = ui.runs[key] = newRun(ch, key, baseQs, kind, secIdx);
    const qs = r.qs;
    const pass = kind === 'test' ? 70 : 60;
    const dots = qs.map((_, k) => `<i class="${r.ans[k] == null ? '' : (r.ans[k] === qs[k].a ? 'ok' : 'bad')} ${k === r.idx && !r.finished ? 'cur' : ''}"></i>`).join('');
    const title = kind === 'test' ? '🏆 Chapter test' : '❓ Mini quiz: ' + esc(ch.sections[secIdx].title);
    const bonusTag = r.bonus ? '<div class="bonus-tag">🔁 Second chance: new questions on the same topic</div>' : '';
    if (r.finished) {
      const right = r.ans.filter((a, k) => a === qs[k].a).length; const pct = Math.round((right / qs.length) * 100);
      const stars = pct === 100 ? 3 : pct >= pass ? 2 : pct > 0 ? 1 : 0;
      const best = kind === 'test' ? P.test[ch.id] : P.quiz[key];
      const freshNext = kind === 'quiz' && pct < pass && (ch.sections[secIdx].retry || []).length;
      return `<div class="quiz"><h2>${title}</h2>${bonusTag}<div class="q-dots">${dots}</div>
        <div class="q-card result">
          <div class="stars">${[0, 1, 2].map((s) => `<span class="${s < stars ? 'on' : ''}" style="--d:${s * 150}ms">★</span>`).join('')}</div>
          <h3>${right} / ${qs.length} correct · ${pct}%</h3>
          <p>${pct === 100 ? 'Perfect score! You\'re on fire 🔥' : pct >= pass ? 'Passed! Nice work 👏' : `You need ${pass}% to pass. Review the cards, research what you missed, and try again 💪`}</p>
          <p class="muted">Best: ${best || 0}%${r.gained ? ` · +${r.gained} XP this round` : ''}</p>
          <div class="row center"><button class="btn ${freshNext ? '' : 'ghost'}" data-act="qRetry" data-k="${esc(key)}">${freshNext ? '🔁 Try again with new questions' : '↻ Try again'}</button>
          ${cur.stepIdx < cur.steps.length - 1 ? `<a class="btn" style="--c:#59C059" href="#/c/${esc(ch.id)}/${cur.stepIdx + 1}">Continue →</a>` : ''}</div>
        </div></div>`;
    }
    const q = qs[r.idx]; const a = r.ans[r.idx]; const answered = a != null;
    const perm = (r.perm && r.perm[r.idx] && r.perm[r.idx].length === q.o.length) ? r.perm[r.idx] : q.o.map((_, i) => i);
    const opts = perm.map((k, pos) => {
      let cls = '';
      if (answered) cls = k === q.a ? 'correct' : (k === a ? 'wrong' : 'dim');
      return `<button class="opt ${cls}" data-act="answer" data-k="${esc(key)}" data-o="${k}" ${answered ? 'disabled' : ''}><span class="opt-key">${String.fromCharCode(65 + pos)}</span><span dir="auto">${fmt(q.o[k])}</span></button>`;
    }).join('');
    const ok = a === q.a;
    return `<div class="quiz" data-quiz="${esc(key)}"><h2>${title}</h2>${bonusTag}<div class="q-dots">${dots}</div>
      <div class="q-card ${answered ? (ok ? 'is-ok' : 'is-bad') : ''}">
        <div class="q-num">Question ${r.idx + 1} of ${qs.length}</div>
        <h3 dir="auto">${fmt(q.q)}</h3>
        <div class="opts">${opts}</div>
        ${answered ? `<div class="explain ${ok ? 'ok' : 'bad'}"><b>${ok ? '🎉 Correct!' : '🙈 Not quite.'}</b> <span dir="auto">${fmt(q.e || '')}</span></div>
          <div class="row end"><button class="btn" data-act="qNext" data-k="${esc(key)}">${r.idx < qs.length - 1 ? 'Next question →' : 'See results 🏁'}</button></div>` : '<p class="muted small">Tip: press 1–4 on your keyboard to answer.</p>'}
      </div></div>`;
  }
  function quizKind() {
    const ch = cur.ch; const st = cur.steps[cur.stepIdx];
    return { kind: st.type === 'test' ? 'test' : 'quiz', ch };
  }
  function answer(key, o) {
    const r = ui.runs[key];
    if (!r || r.ans[r.idx] != null) return;
    r.ans[r.idx] = o;
    const ok = o === r.qs[r.idx].a; beep(ok);
    const qaKey = `${key}|${r.ids[r.idx]}`;
    if (ok && !P.qa[qaKey]) { P.qa[qaKey] = 1; r.gained += 10; addXP(10); }
    if (ok) confetti(18);
    rerender();
  }
  function quizNext(key) {
    const r = ui.runs[key]; const { kind, ch } = quizKind(); const qs = r.qs;
    if (r.idx < qs.length - 1) { r.idx++; rerender(); return; }
    r.finished = true;
    const right = r.ans.filter((a, k) => a === qs[k].a).length; const pct = Math.round((right / qs.length) * 100);
    if (kind === 'test') {
      const firstPass = (P.test[ch.id] || 0) < 70 && pct >= 70;
      P.test[ch.id] = Math.max(P.test[ch.id] || 0, pct); saveP();
      if (firstPass) { r.gained += 100; addXP(100); confetti(150); toast('🏆 Chapter test passed!', 2500); }
    } else {
      const prev = P.quiz[key] || 0;
      P.quiz[key] = Math.max(prev, pct);
      if (pct < 60) P.quizFailed[key] = 1; else delete P.quizFailed[key];
      saveP();
      if (pct === 100 && prev < 100) { r.gained += 15; addXP(15); confetti(90); }
    }
    rerender();
  }
  function quizEdit(ch, path, label, note) {
    const qs = getPath(ch, path) || [];
    const items = qs.map((q, k) => `
      <div class="edit-q">
        <div class="row between"><b>Question ${k + 1}</b><button class="icon-btn danger" data-act="qDel" data-p="${path}" data-k="${k}" title="Delete question">🗑</button></div>
        <textarea data-bind="${path}.${k}.q" rows="2" placeholder="Question" dir="auto">${esc(q.q)}</textarea>
        <div class="edit-opts">${q.o.map((o, n) => `
          <label class="edit-opt ${q.a === n ? 'is-correct' : ''}"><input type="radio" name="a-${path}-${k}" data-bindnum="${path}.${k}.a" value="${n}" ${q.a === n ? 'checked' : ''} title="Mark as correct">
          <input data-bind="${path}.${k}.o.${n}" value="${esc(o)}" placeholder="Option ${n + 1}" dir="auto">
          <button class="icon-btn" data-act="optDel" data-p="${path}" data-k="${k}" data-n="${n}" title="Remove option">✕</button></label>`).join('')}
          <button class="btn sm ghost" data-act="optAdd" data-p="${path}" data-k="${k}">+ option</button>
        </div>
        <input data-bind="${path}.${k}.e" value="${esc(q.e || '')}" placeholder="Explanation shown after answering" dir="auto">
      </div>`).join('');
    return `<h2>✏️ ${esc(label)} – edit questions</h2><p class="hint">${note ? esc(note) + ' ' : ''}Select the radio button next to the correct answer.</p>
      <div class="edit-qs">${items || '<div class="empty">No questions yet.</div>'}</div>
      <button class="btn" style="--c:#59C059" data-act="qAdd" data-p="${path}">+ Add question</button>`;
  }

  // ----- test -----
  // ----- chapter tests: multiple choice (auto-graded) and/or written (open answers, reviewed by a trainer) -----
  const writtenOf = (ch) => (ch.test && ch.test.written) || [];
  const slotsOf = (item) => (item.parts && item.parts.length ? item.parts.length : 1);
  const wtState = (ch) => P.written[ch.id] || (P.written[ch.id] = { answers: {}, submitted: null });
  function wtCount(ch, prog) {
    const W = (prog || P).written[ch.id] || { answers: {} }; let total = 0; let done = 0;
    writtenOf(ch).forEach((it, i) => { for (let k = 0; k < slotsOf(it); k++) { total++; if ((W.answers[`${i}|${k}`] || '').trim()) done++; } });
    if (!total) done = Object.values(W.answers).filter((v) => (v || '').trim()).length;
    return { total, done, submitted: W.submitted || null };
  }
  function writtenRun(ch) {
    loadGrades();
    const W = wtState(ch); const c = wtCount(ch); const cid = esc(ch.id);
    let n = 0;
    const items = writtenOf(ch).map((it, i) => {
      n++;
      const box = (k, label) => `<label class="wt-ans">${label ? `<span class="wt-part" dir="auto">${label}</span>` : ''}
        <textarea data-wt="${cid}|${i}|${k}" rows="${label ? 2 : 4}" placeholder="Your answer…" dir="auto">${esc(W.answers[`${i}|${k}`] || '')}</textarea></label>`;
      const body = it.parts && it.parts.length
        ? it.parts.map((pt, k) => box(k, `<b>${String.fromCharCode(97 + k)}.</b> ${fmt(pt)}`)).join('')
        : box(0, '');
      return `${it.section ? `<h3 class="wt-section" dir="auto">${fmt(it.section)}</h3>` : ''}
        <div class="wt-q"><div class="wt-head"><span class="wt-num">${n}</span><h4 dir="auto">${fmt(it.q)}</h4>${it.bonus ? '<span class="bonus-tag">⭐ Bonus</span>' : ''}</div>
        ${it.pre ? `<pre class="wt-pre">${esc(it.pre)}</pre>` : ''}${body}</div>`;
    }).join('');
    return `<div class="wt">
      <div class="wt-intro"><h2>📝 Written test: ${esc(ch.title)}</h2>
        <p>Answer in your own words, and explain the process behind each answer, not just the definition. Your answers are <b>saved automatically</b> for your trainee profile in this browser.</p>
        <div class="row between"><span class="pill" id="wtCount">✍️ ${c.done}/${c.total} answered</span>
          ${c.submitted ? `<span class="done-badge">✔ Submitted ${fmtDate(c.submitted)}</span>` : ''}</div>${gradeBanner(ch)}</div>
      ${items}
      <div class="wt-foot">
        <p class="hint">When you're done, submit the test and send your answers to your trainer (download them, or export your progress from 📈 My progress).</p>
        <div class="row end"><button class="btn ghost" data-act="wtDownload" data-k="${cid}">⬇ Download my answers</button>
          <button class="btn" style="--c:#59C059" data-act="wtSubmit" data-k="${cid}">${c.submitted ? '✅ Submit again (updated answers)' : '✅ Submit for review'}</button></div>
      </div></div>`;
  }
  function writtenText(ch) {
    const W = wtState(ch); const p = me(); let n = 0;
    const lines = [`CloudCore Academy · Written test: ${ch.title}`, `Trainee: ${p ? p.name : ''} · ${new Date().toLocaleString()}`, ''];
    writtenOf(ch).forEach((it, i) => {
      n++; if (it.section) lines.push(`== ${it.section} ==`, '');
      lines.push(`${n}. ${it.q}${it.bonus ? ' (bonus)' : ''}`);
      if (it.pre) lines.push(...it.pre.split('\n').map((l) => '     ' + l));
      if (it.parts && it.parts.length) it.parts.forEach((pt, k) => { lines.push(`   ${String.fromCharCode(97 + k)}. ${pt}`, `      Answer: ${(W.answers[`${i}|${k}`] || '').trim() || '(no answer)'}`); });
      else lines.push(`   Answer: ${(W.answers[`${i}|0`] || '').trim() || '(no answer)'}`);
      lines.push('');
    });
    return lines.join('\n');
  }
  function writtenEdit(ch) {
    const items = writtenOf(ch).map((it, i) => `
      <div class="edit-q">
        <div class="row between"><b>Written question ${i + 1}</b><span class="row">
          <button class="icon-btn" data-act="wqUp" data-i="${i}" title="Move up">↑</button><button class="icon-btn danger" data-act="wqDel" data-i="${i}" title="Delete question">🗑</button></span></div>
        <input data-bind="test.written.${i}.section" value="${esc(it.section || '')}" placeholder="Optional heading shown above this question (e.g. CLI practice)" dir="auto">
        <textarea data-bind="test.written.${i}.q" rows="2" placeholder="Question" dir="auto">${esc(it.q)}</textarea>
        <textarea data-bindlines="test.written.${i}.parts" rows="${Math.max(2, (it.parts || []).length)}" placeholder="Sub-questions a, b, c… (one per line, optional)" dir="auto">${esc((it.parts || []).join('\n'))}</textarea>
        <textarea data-bind="test.written.${i}.pre" rows="2" class="mono" placeholder="Optional fixed-width block (tables, routing output…)">${esc(it.pre || '')}</textarea>
        <label class="edit-opt"><input type="checkbox" data-bindbool="test.written.${i}.bonus" ${it.bonus ? 'checked' : ''}> Bonus question</label>
      </div>`).join('');
    return `<h2>✏️ Written test – edit questions</h2><p class="hint">Open questions the trainee answers in writing; a trainer reviews the answers.</p>
      <div class="edit-qs">${items || '<div class="empty">No written questions yet.</div>'}</div>
      <button class="btn" style="--c:#59C059" data-act="wqAdd">+ Add written question</button>`;
  }
  function lockScreen(ch) {
    loadGrades();
    return `<div class="placeholder lockbox"><div class="trophy">🔒</div><h2>The ${esc(ch.title)} test is locked</h2>${gradeBanner(ch)}
      <p>Ask your trainer for the password to start the test.${editMode ? '<br>Trainers: unlock to view and edit the test questions.' : ''}</p>
      <form class="lock-form" id="unlockForm" autocomplete="off"><input type="password" id="testPw" class="search" placeholder="Test password" aria-label="Test password" autocomplete="off">
      <button class="btn" style="--c:#59C059" type="submit">🔓 Unlock</button></form><p class="err" id="pwErr"></p>
      ${wtCount(ch).done ? `<p class="muted small">Your saved answers (${wtCount(ch).done}) will be right there when you unlock.</p>` : ''}</div>`;
  }
  function testStep(ch) {
    if (ch.test && ch.test.locked && !writtenOf(ch).length) return lockScreen(ch);
    if (editMode) {
      if (!ch.test) return '<div class="empty">This chapter has no test. Use “+ Chapter test” above to add one.</div>';
      return `<div class="edit-panel"><label>Link to an outside test (optional, e.g. an online form)<input data-bind="test.url" value="${esc(ch.test.url || '')}" placeholder="https://…"></label></div>`
        + writtenEdit(ch) + '<hr class="edit-sep">' + quizEdit(ch, 'test.questions', 'Multiple-choice test', 'Optional, auto-graded with a 70% pass mark.');
    }
    const parts = [];
    if (writtenOf(ch).length) parts.push(writtenRun(ch));
    if (hasTestQs(ch)) parts.push(`<p class="hint">Multiple-choice part. Pass mark: 70%. Good luck! 🍀</p>` + quizRun(ch, `${ch.id}|test`, ch.test.questions, 'test'));
    if (ch.test && ch.test.url) parts.push(`<div class="row center"><a class="btn big" target="_blank" rel="noopener" href="${esc(ch.test.url)}">Open the outside test ↗</a></div>`);
    if (parts.length) return parts.join('<hr class="edit-sep">');
    return `<div class="placeholder">
        <div class="trophy">🏆</div>
        <h2>Chapter test: coming soon</h2>
        <p>Your trainer will upload the <b>${esc(ch.title)}</b> test here.<br>In the meantime, get all the mini quizzes to ⭐⭐⭐!</p>
      </div>`;
  }

  // ----- labs -----
  function labStep(ch, li) {
    const lab = ch.labs[li]; const key = `${ch.id}|${li}`;
    if (editMode) return labEdit(ch, li);
    const done = !!P.lab[key];
    const badge = { external: '🔗 Outside lab', checklist: '✅ Checklist', interactive: '🕹️ Interactive lab' }[lab.kind] || '🧪 Team lab';
    let body = '';
    if (lab.kind === 'external') {
      body = `<a class="btn big" target="_blank" rel="noopener" href="${esc(lab.url)}">Open lab ↗</a>`;
    } else if (lab.kind === 'interactive') {
      body = (lab.activities || []).map((a, ai) => renderActivity(a, `${ch.id}|lab${li}|${ai}`, { labKey: key, lab })).join('');
    } else {
      const steps = lab.steps || [];
      const nChecked = steps.filter((_, s) => P.checks[`${key}|${s}`]).length;
      body = steps.length ? `
        <div class="row between"><span class="pill">${nChecked}/${steps.length} steps</span>${lab.url ? `<a class="btn sm" style="--c:#5CB1D6" target="_blank" rel="noopener" href="${esc(lab.url)}">Open tool ↗</a>` : ''}</div>
        <ol class="checklist">${steps.map((s, k) => `<li><button class="check ${P.checks[`${key}|${k}`] ? 'on' : ''}" data-act="check" data-k="${esc(key)}" data-s="${k}" aria-pressed="${!!P.checks[`${key}|${k}`]}"><span class="box">${P.checks[`${key}|${k}`] ? '✔' : ''}</span><span class="txt" dir="auto">${fmt(s)}</span></button></li>`).join('')}</ol>`
        : '<div class="placeholder small"><div class="trophy">🚧</div><p>Lab tasks coming soon. Your trainer will add them here.</p></div>';
    }
    const markBtn = lab.kind === 'interactive' ? '' : `<div class="row end"><button class="btn ${done ? 'ghost' : ''}" style="--c:#59C059" data-act="labDone" data-k="${esc(key)}">${done ? '✔ Completed (undo)' : '🏁 Mark lab as complete'}</button></div>`;
    return `<div class="lab k-${esc(lab.kind)} ${done ? 'is-done' : ''}">
      <div class="lab-head"><span class="lab-badge">${badge}</span>${done ? '<span class="done-badge">✔ Done</span>' : ''}</div>
      <h2 dir="auto">${esc(lab.title)}</h2>${lab.he ? `<div class="he" dir="rtl">${esc(lab.he)}</div>` : ''}
      ${lab.desc ? `<p class="lab-desc" dir="auto">${fmt(lab.desc)}</p>` : ''}
      ${body}${markBtn}</div>`;
  }
  function labEdit(ch, li) {
    const lab = ch.labs[li]; const p = `labs.${li}`;
    return `<div class="edit-panel">
      <div class="edit-grid">
        <label>Title<input data-bind="${p}.title" value="${esc(lab.title)}"></label>
        <label>Hebrew title (optional)<input data-bind="${p}.he" dir="rtl" value="${esc(lab.he || '')}"></label>
        <label>Kind<select data-bind="${p}.kind" data-rerender="1">${['internal', 'external', 'checklist', 'interactive'].map((k) => `<option ${lab.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        <label>Link (URL)<input data-bind="${p}.url" value="${esc(lab.url || '')}" placeholder="https://…"></label>
      </div>
      <label>Description<textarea data-bind="${p}.desc" rows="3" dir="auto">${esc(lab.desc || '')}</textarea></label>
      ${lab.kind === 'interactive' ? '<p class="hint">This lab contains mini-games. Edit them with “{ } Edit chapter JSON” above.</p>'
        : lab.kind === 'external' ? '' : `<label>Steps (one per line; wrap commands in \`backticks\`)<textarea data-bindlines="${p}.steps" rows="10" dir="auto">${esc((lab.steps || []).join('\n'))}</textarea></label>`}
      <div class="row"><button class="btn sm danger" data-act="labDel" data-i="${li}">Delete lab</button></div>
    </div>` + (lab.kind === 'interactive' ? (lab.activities || []).map((a, ai) => renderActivity(a, `${ch.id}|lab${li}|${ai}`, {})).join('') : '');
  }

  // ----- activities (mini-games) -----
  function actStep(ch, i) {
    const a = ch.activities[i];
    const edit = editMode ? `<div class="edit-panel"><p class="hint">Mini-games are edited through “{ } Edit chapter JSON” (the <code>activities</code> list).</p>
      <button class="btn sm danger" data-act="actDel" data-i="${i}">Delete this mini-game</button></div>` : '';
    return edit + renderActivity(a, `${ch.id}|act|${i}`, {});
  }
  const GAME_TYPES = {
    sort: ['🧺', 'Sort it', sortAct], pick: ['☑️', 'Pick all', pickAct], terminal: ['⌨️', 'Terminal', termAct], raid: ['💽', 'RAID builder', raidAct],
    order: ['🔢', 'Put in order', orderAct], match: ['🔗', 'Match-up', matchAct], memory: ['🧠', 'Memory', memoryAct], truefalse: ['⚖️', 'True or false', tfAct],
    fill: ['✍️', 'Fill the gap', fillAct], subnet: ['🧮', 'Subnetting', subnetAct], chmod: ['🔐', 'Permissions', chmodAct], blitz: ['⚡', 'Speed round', blitzAct],
    connections: ['🟪', 'Connections', connAct], wordguess: ['🟩', 'Word Guess', wordGuessAct], pinpoint: ['📍', 'Pinpoint', ppAct]
  };
  function renderActivity(a, key, meta) {
    ui.meta[key] = Object.assign({ a, ch: cur && cur.ch }, meta);
    const done = !!P.act[key]; const T = GAME_TYPES[a.type];
    const inner = T ? T[2](a, key) : `<div class="empty">Unknown mini-game type “${esc(a.type)}”.</div>`;
    return `<div class="activity g-${esc(a.type)} ${done ? 'is-done' : ''}">
      <div class="act-head"><span class="act-badge">${T ? T[0] + ' ' + T[1] : '🎮 Mini-game'}</span>${done ? '<span class="done-badge">✔ Completed</span>' : ''}</div>
      <h2 dir="auto">${esc(a.title)}</h2>${a.desc ? `<p class="act-desc" dir="auto">${fmt(a.desc)}</p>` : ''}${inner}</div>`;
  }
  function completeAct(key) {
    if (!P.act[key]) { P.act[key] = 1; saveP(); addXP(30); confetti(100); beep(true); }
    const m = ui.meta[key];
    if (m && m.labKey && m.lab) {
      const [chId, labPart] = key.split('|');
      const allDone = (m.lab.activities || []).every((_, ai) => P.act[`${chId}|${labPart}|${ai}`]);
      if (allDone && !P.lab[m.labKey]) {
        P.lab[m.labKey] = 1; if (!P.labxp[m.labKey]) { P.labxp[m.labKey] = 1; setTimeout(() => addXP(50), 700); }
        saveP(); setTimeout(() => { toast('🏁 Lab complete! Amazing work', 2600); confetti(150); }, 600);
      }
    }
    rerender();
  }

  // sort
  function sortState(a, key) {
    return ui.act[key] || (ui.act[key] = { order: shuffle(a.items.map((_, i) => i)), placed: {}, sel: null, checked: false });
  }
  function sortAct(a, key) {
    const s = sortState(a, key);
    const k = esc(key);
    const pool = s.order.filter((i) => s.placed[i] == null).map((i) => `<button class="chipbtn ${s.sel === i ? 'sel' : ''}" draggable="true" data-act="sortSel" data-k="${k}" data-i="${i}" dir="auto">${esc(a.items[i].text)}</button>`).join('');
    const allPlaced = a.items.every((_, i) => s.placed[i] != null);
    const buckets = a.buckets.map((b, bi) => `
      <div class="bucket ${s.sel != null ? 'armed' : ''}" data-act="sortDrop" data-k="${k}" data-b="${bi}" data-drop="1">
        <div class="bucket-title" dir="auto">${esc(b)}</div>
        <div class="bucket-items">${s.order.filter((i) => s.placed[i] === bi).map((i) => `<button class="chipbtn placed ${s.checked ? (a.items[i].b === bi ? 'ok' : 'bad') : ''}" draggable="true" data-act="sortBack" data-k="${k}" data-i="${i}" title="Click to take back" dir="auto">${esc(a.items[i].text)}</button>`).join('')}</div>
      </div>`).join('');
    return `<div class="pool">${pool || '<span class="muted">All placed! Hit Check ✔</span>'}</div>
      <div class="buckets" style="--n:${a.buckets.length}">${buckets}</div>
      <div class="row end"><button class="btn ghost" data-act="actReset" data-k="${k}">↺ Reset</button><button class="btn" style="--c:#59C059" data-act="sortCheck" data-k="${k}" ${allPlaced ? '' : 'disabled'}>Check ✔</button></div>`;
  }
  function sortPlace(key, i, b) {
    const s = ui.act[key]; if (!s) return;
    s.placed[i] = b; s.sel = null; s.checked = false; rerender();
  }

  // order: steps are stored in the correct order; the player rebuilds the sequence
  function orderAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { pool: shuffle(a.steps.map((_, i) => i)), seq: [], checked: false });
    const k = esc(key);
    const seq = s.seq.map((i, pos) => `<li><button class="ord-step ${s.checked ? (i === pos ? 'ok' : 'bad') : ''}" data-act="ordBack" data-k="${k}" data-p="${pos}" title="Click to take back">
      <span class="ord-n">${pos + 1}</span><span dir="auto">${fmt(a.steps[i])}</span></button></li>`).join('');
    const pool = s.pool.filter((i) => !s.seq.includes(i)).map((i) => `<button class="ord-opt" data-act="ordAdd" data-k="${k}" data-i="${i}" dir="auto">${fmt(a.steps[i])}</button>`).join('');
    const full = s.seq.length === a.steps.length;
    return `<div class="order">
      <ol class="ord-seq">${seq || '<li class="muted ord-empty">Click the steps below, in order 👇</li>'}</ol>
      <div class="ord-pool">${pool || '<span class="muted">All steps placed! Hit Check ✔</span>'}</div></div>
      <div class="row end"><button class="btn ghost" data-act="actReset" data-k="${k}">↺ Reset</button><button class="btn" style="--c:#59C059" data-act="ordCheck" data-k="${k}" ${full ? '' : 'disabled'}>Check ✔</button></div>`;
  }

  const rnd = (n) => Math.floor(Math.random() * n);

  // match: connect left items to right items
  function matchAct(a, key) {
    const idx = a.pairs.map((_, i) => i);
    const s = ui.act[key] || (ui.act[key] = { left: shuffle(idx), right: shuffle(idx), sel: null, done: {}, miss: 0, bad: null });
    const k = esc(key); const n = Object.keys(s.done).length;
    const L = s.left.map((i) => `<button class="m-item ${s.done[i] ? 'done' : ''} ${s.sel === i ? 'sel' : ''}" data-act="mL" data-k="${k}" data-i="${i}" ${s.done[i] ? 'disabled' : ''} dir="auto">${esc(a.pairs[i][0])}</button>`).join('');
    const R = s.right.map((i) => `<button class="m-item r ${s.done[i] ? 'done' : ''} ${s.bad === i ? 'bad' : ''}" data-act="mR" data-k="${k}" data-i="${i}" ${s.done[i] ? 'disabled' : ''} dir="auto">${esc(a.pairs[i][1])}</button>`).join('');
    return `<div class="row between"><span class="pill">${n}/${a.pairs.length} matched</span><span class="muted small">Mistakes: ${s.miss}</span></div>
      <div class="match-grid"><div class="m-col">${L}</div><div class="m-col">${R}</div></div>
      <div class="row end"><button class="btn ghost" data-act="actReset" data-k="${k}">↺ Reset</button></div>`;
  }

  // memory: classic pairs
  function memoryAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { cards: shuffle(a.pairs.flatMap((_, p) => [{ p, x: 0 }, { p, x: 1 }])), open: [], got: {}, moves: 0, lock: false });
    const k = esc(key);
    const cards = s.cards.map((c, ci) => {
      const up = s.open.includes(ci) || s.got[c.p];
      return `<button class="mem ${up ? 'up' : ''} ${s.got[c.p] ? 'got' : ''}" data-act="memFlip" data-k="${k}" data-c="${ci}" aria-label="${up ? esc(a.pairs[c.p][c.x]) : 'Hidden card'}">
        <span class="mem-in"><span class="mem-back">?</span><span class="mem-face x${c.x}" dir="auto">${esc(a.pairs[c.p][c.x])}</span></span></button>`;
    }).join('');
    return `<div class="row between"><span class="pill">${Object.keys(s.got).length}/${a.pairs.length} pairs</span><span class="muted small">Moves: ${s.moves}</span></div>
      <div class="mem-grid">${cards}</div><div class="row end"><button class="btn ghost" data-act="actReset" data-k="${k}">↺ Shuffle & restart</button></div>`;
  }

  // true / false with lives
  function tfAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { order: shuffle(a.items.map((_, i) => i)), i: 0, lives: 3, score: 0, fb: null, over: false, won: false });
    const k = esc(key); const n = a.items.length;
    const hearts = '❤️'.repeat(s.lives) + '🤍'.repeat(3 - s.lives);
    const head = `<div class="row between"><span class="hearts" aria-label="${s.lives} lives">${hearts}</span><span class="pill">${Math.min(s.i + 1, n)}/${n} · ✔ ${s.score}</span></div>`;
    if (s.over) return head + `<div class="tf-card end"><div class="big-emoji">💔</div><h3>Out of lives!</h3><p>You got ${s.score} right. Read the explanations and try again.</p><button class="btn" data-act="actReset" data-k="${k}">↻ Try again</button></div>`;
    if (s.won) return head + `<div class="tf-card end"><div class="big-emoji">🏆</div><h3>You survived with ${s.lives} ${s.lives === 1 ? 'life' : 'lives'}!</h3><p>${s.score}/${n} correct.</p><button class="btn ghost" data-act="actReset" data-k="${k}">↻ Play again</button></div>`;
    const it = a.items[s.order[s.i]];
    return head + `<div class="tf-card ${s.fb ? (s.fb.ok ? 'is-ok' : 'is-bad') : ''}"><p class="tf-s" dir="auto">${fmt(it.s)}</p>
      ${s.fb ? `<div class="explain ${s.fb.ok ? 'ok' : 'bad'}"><b>${s.fb.ok ? '🎉 Correct!' : `🙈 Nope, it's ${it.ok ? 'TRUE' : 'FALSE'}.`}</b> <span dir="auto">${fmt(it.e || '')}</span></div>
        <div class="row end"><button class="btn" data-act="tfNext" data-k="${k}">Next →</button></div>`
        : `<div class="tf-btns"><button class="btn big" style="--c:#59C059" data-act="tfAns" data-k="${k}" data-v="1">✅ True</button><button class="btn big" style="--c:#FF5C6C" data-act="tfAns" data-k="${k}" data-v="0">❌ False</button></div>`}</div>`;
  }

  // fill the gap
  function fillAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { i: 0, fails: 0, order: shuffle(a.items.map((_, i) => i)) });
    const k = esc(key); const n = a.items.length; const items = s.order.map((i) => a.items[i]);
    const fill = (q, w) => esc(q).replace('___', `<b class="fill-word">${esc(w)}</b>`);
    const done = items.slice(0, s.i).map((it) => `<div class="fill-row ok" dir="auto">✔ ${fill(it.q, it.a[0])}</div>`).join('');
    let live = `<div class="fill-row win">🏆 All gaps filled. Nice!</div>`;
    if (s.i < n) {
      const it = items[s.i]; const [before, after] = it.q.split('___');
      live = `<div class="fill-row cur ${s.fails ? 'is-bad' : ''}" dir="auto">${esc(before)}<input class="fill-in focusable" data-k="${k}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Missing word" size="${Math.max(6, it.a[0].length + 2)}">${esc(after || '')}</div>
        <div class="row end">${s.fails >= 2 ? `<span class="muted small">💡 Answer: <code>${esc(it.a[0])}</code></span>` : s.fails ? '<span class="muted small">Not quite. Try again!</span>' : ''}
        <button class="btn" style="--c:#59C059" data-act="fillCheck" data-k="${k}">Check ✔</button></div>`;
    }
    return `<div class="row between"><span class="pill">${s.i}/${n} filled</span><button class="btn sm ghost" data-act="actReset" data-k="${k}">↺ Restart</button></div><div class="fill">${done}${live}</div>`;
  }
  function fillSubmit(key, val) {
    const s = ui.act[key]; const a = ui.meta[key].a; if (!s || s.i >= a.items.length || !val.trim()) return;
    if (a.items[s.order[s.i]].a.some((x) => norm(x) === norm(val))) {
      s.i++; s.fails = 0; beep(true);
      if (s.i >= a.items.length) { ui.focusTerm = null; completeAct(key); return; }
    } else { s.fails++; beep(false); }
    ui.focusTerm = key; rerender();
  }

  // subnetting
  const ipStr = (n) => [24, 16, 8, 0].map((b) => (n >>> b) & 255).join('.');
  function genSubnet() {
    const pre = 20 + rnd(11); const r = Math.random(); let ip;
    if (r < 0.34) ip = ((10 << 24) | (rnd(256) << 16) | (rnd(256) << 8) | rnd(256)) >>> 0;
    else if (r < 0.67) ip = ((172 << 24) | ((16 + rnd(16)) << 16) | (rnd(256) << 8) | rnd(256)) >>> 0;
    else ip = ((192 << 24) | (168 << 16) | (rnd(256) << 8) | rnd(256)) >>> 0;
    const mask = (0xFFFFFFFF << (32 - pre)) >>> 0; const net = (ip & mask) >>> 0; const bc = (net | (~mask >>> 0)) >>> 0;
    return { ip: ipStr(ip), pre, mask: ipStr(mask), net: ipStr(net), bc: ipStr(bc), hosts: String(2 ** (32 - pre) - 2) };
  }
  const SN_FIELDS = [['mask', 'Subnet mask'], ['net', 'Network address'], ['bc', 'Broadcast address'], ['hosts', 'Usable hosts']];
  function subnetAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { r: genSubnet(), vals: {}, res: null, tries: 0, solved: 0, revealed: false });
    const k = esc(key); const rounds = a.rounds || 5; const allOk = s.res && SN_FIELDS.every(([f]) => s.res[f]);
    const fields = SN_FIELDS.map(([f, label]) => `<label class="sn-f ${s.res ? (s.res[f] ? 'ok' : 'bad') : ''}">${label}
      <input class="sn-in" data-k="${k}" data-sv="${f}" value="${esc(s.vals[f] || '')}" autocomplete="off" spellcheck="false" inputmode="${f === 'hosts' ? 'numeric' : 'decimal'}" placeholder="${f === 'hosts' ? 'e.g. 62' : 'e.g. 10.0.0.0'}"></label>`).join('');
    const done = s.solved >= rounds;
    return `<div class="row between"><span class="pill">Solved ${Math.min(s.solved, rounds)}/${rounds}</span><span class="muted small">Tip: block size = 256 − the "interesting" mask octet</span></div>
      <div class="sn-q"><span class="muted">Your target:</span> <b>${s.r.ip} /${s.r.pre}</b></div>
      <div class="sn-grid">${fields}</div>
      ${s.revealed ? '<p class="hint">Answers revealed. Study them, then go to the next subnet (it doesn\'t count).</p>' : ''}
      <div class="row end">${!allOk && s.tries >= 2 && !s.revealed ? `<button class="btn ghost" data-act="snReveal" data-k="${k}">👀 Reveal</button>` : ''}
        ${allOk || s.revealed ? `<button class="btn" data-act="snNext" data-k="${k}">${done ? 'Keep practicing →' : 'Next subnet →'}</button>` : `<button class="btn" style="--c:#59C059" data-act="snCheck" data-k="${k}">Check ✔</button>`}</div>`;
  }
  function snCheck(key) {
    const s = ui.act[key]; const a = ui.meta[key].a; if (!s || s.revealed) return;
    s.res = {}; SN_FIELDS.forEach(([f]) => { s.res[f] = norm(s.vals[f] || '') === s.r[f]; }); s.tries++;
    if (SN_FIELDS.every(([f]) => s.res[f])) {
      s.solved++; beep(true); confetti(30); toast('🎯 Bullseye!');
      if (s.solved === (a.rounds || 5)) { completeAct(key); return; }
    } else beep(false);
    rerender();
  }

  // chmod permissions
  const symPerm = (p) => 'rwxrwxrwx'.split('').map((c, i) => ((p >> (8 - i)) & 1 ? c : '-')).join('');
  const numPerm = (p) => `${(p >> 6) & 7}${(p >> 3) & 7}${p & 7}`;
  function genChmod() { const o = [7, 6, 5, 4, 0]; return { perm: [7, 6, 5][rnd(3)] * 64 + o[rnd(5)] * 8 + o[rnd(5)], mode: Math.random() < 0.5 ? 'num' : 'grid' }; }
  function chmodAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { r: genChmod(), bits: 0, vals: {}, solved: 0, bad: false });
    const k = esc(key); const rounds = a.rounds || 6; const p = s.r.perm;
    const grid = (bits, live) => `<div class="perm-grid">${['Owner', 'Group', 'Others'].map((who, row) => `<span class="perm-who">${who}</span>${['r', 'w', 'x'].map((c, col) => {
      const b = 8 - (row * 3 + col); const on = (bits >> b) & 1;
      return live ? `<button class="perm-bit ${on ? 'on' : ''}" data-act="chBit" data-k="${k}" data-b="${b}" aria-pressed="${!!on}">${c}</button>` : `<span class="perm-bit ${on ? 'on' : ''}">${on ? c : '-'}</span>`;
    }).join('')}`).join('')}</div>`;
    const body = s.r.mode === 'num'
      ? `<p>This file shows <code>-${symPerm(p)}</code>. What's the chmod number?</p>${grid(p, false)}
         <label class="sn-f ${s.bad ? 'bad' : ''}">Number<input class="sn-in ch-in" data-k="${k}" data-sv="num" value="${esc(s.vals.num || '')}" inputmode="numeric" maxlength="3" placeholder="e.g. 640" autocomplete="off"></label>`
      : `<p>Paint the permissions for <code>chmod ${numPerm(p)} file</code>:</p>${grid(s.bits, true)}<p class="muted small">Preview: <code>-${symPerm(s.bits)}</code> = ${numPerm(s.bits)}</p>`;
    return `<div class="row between"><span class="pill">Won ${Math.min(s.solved, rounds)}/${rounds}</span><span class="muted small">r = 4 · w = 2 · x = 1</span></div>
      <div class="chmod ${s.bad ? 'is-bad' : ''}">${body}</div>
      <div class="row end"><button class="btn" style="--c:#59C059" data-act="chCheck" data-k="${k}">Check ✔</button></div>`;
  }
  function chCheck(key) {
    const s = ui.act[key]; const a = ui.meta[key].a;
    const ok = s.r.mode === 'num' ? norm(s.vals.num || '') === numPerm(s.r.perm) : s.bits === s.r.perm;
    if (ok) {
      s.solved++; beep(true); toast(s.r.mode === 'num' ? '✔ Right number!' : '✔ Perfectly painted!');
      s.r = genChmod(); s.bits = 0; s.vals = {}; s.bad = false;
      if (s.solved === (a.rounds || 6)) { completeAct(key); return; }
    } else { s.bad = true; beep(false); toast('Not quite. Remember r=4, w=2, x=1 and add them per group.', 2400); }
    rerender();
  }

  // term blitz: 60s speed round built from the chapter's own terms
  const baseTerm = (t) => t.replace(/\(.*?\)/g, ' ').trim();
  const reEsc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function maskDef(t) {
    let d = t.d;
    baseTerm(t.t).split(/\s*[/,&]\s*|\s+vs\s+/i).map((w) => w.trim()).filter((w) => w.length > 2).forEach((w) => { d = d.replace(new RegExp(reEsc(w), 'gi'), '▢▢▢'); });
    return d;
  }
  const blitzPool = (ch) => (ch.sections || []).flatMap((s) => s.terms).filter((t) => t.t && t.d);
  function blitzQ(pool) { const ai = rnd(pool.length); return { ai, opts: shuffle([ai, ...shuffle(pool.map((_, i) => i).filter((i) => i !== ai)).slice(0, 3)]) }; }
  function blitzAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { phase: 'ready', score: 0, wrong: 0, end: 0, q: null, flash: null });
    const k = esc(key); const target = a.target || 10; const best = (P.blitz || {})[key] || 0;
    const pool = blitzPool(ui.meta[key].ch || {});
    if (pool.length < 4) return '<div class="empty">This chapter needs at least 4 terms for a blitz.</div>';
    if (s.phase === 'ready' || s.phase === 'over') {
      const over = s.phase === 'over';
      return `<div class="blitz-start">${over ? `<div class="big-emoji">${s.score >= target ? '🏆' : '⏰'}</div><h3>Time! You scored ${s.score}</h3><p>${s.score >= target ? 'Target smashed!' : `Target is ${target}. So close, go again!`} · ✘ ${s.wrong} wrong</p>` : `<div class="big-emoji">⚡</div><h3>60 seconds. How many can you get?</h3><p>Target: <b>${target}</b> correct.</p>`}
        <p class="muted">Your best: ${best}</p><button class="btn big" style="--c:#FFAB19" data-act="blitzStart" data-k="${k}">${over ? '↻ Play again' : '▶ Start!'}</button></div>`;
    }
    const left = Math.max(0, Math.ceil((s.end - Date.now()) / 1000));
    return `<div class="blitz ${s.flash ? 'f-' + s.flash : ''}"><div class="row between"><span class="pill">⏱ <b data-blitz-time="${k}">${left}</b>s</span><span class="pill">✔ ${s.score} · ✘ ${s.wrong}</span></div>
      <div class="blitz-def" dir="auto">${fmt(maskDef(pool[s.q.ai]))}</div>
      <div class="blitz-opts">${s.q.opts.map((o) => `<button class="opt" data-act="blitzAns" data-k="${k}" data-o="${o}" dir="auto">${esc(pool[o].t)}</button>`).join('')}</div></div>`;
  }
  function stopBlitz() {
    if (ui.blitzTimer) { clearInterval(ui.blitzTimer); ui.blitzTimer = null; }
    Object.values(ui.act).forEach((s) => { if (s && s.phase === 'play') s.phase = 'ready'; });
  }
  function blitzTick(key) {
    const s = ui.act[key]; if (!s || s.phase !== 'play') return;
    const left = Math.max(0, Math.ceil((s.end - Date.now()) / 1000));
    const el = app.querySelector(`[data-blitz-time="${key}"]`); if (el) el.textContent = left;
    if (left > 0) return;
    clearInterval(ui.blitzTimer); ui.blitzTimer = null; s.phase = 'over';
    P.blitz = P.blitz || {}; P.blitz[key] = Math.max(P.blitz[key] || 0, s.score); saveP();
    if (s.score >= (ui.meta[key].a.target || 10)) completeAct(key); else rerender();
  }

  // connections: find 4 groups of 4
  const CN_COLORS = ['#F9DF6D', '#A0C35A', '#B0C4EF', '#BA81C5'];
  function connAct(a, key) {
    const flat = a.groups.flatMap((g, gi) => g.items.map((t) => ({ t, g: gi })));
    const s = ui.act[key] || (ui.act[key] = { order: shuffle(flat.map((_, i) => i)), sel: [], solved: [], mistakes: 0, tried: [], lost: false, shake: false });
    const k = esc(key);
    const solved = s.solved.map((gi) => `<div class="cn-group" style="background:${CN_COLORS[gi % 4]}"><b>${esc(a.groups[gi].name)}</b><span>${a.groups[gi].items.map(esc).join(', ')}</span></div>`).join('');
    const tiles = s.order.filter((i) => !s.solved.includes(flat[i].g)).map((i) => `<button class="cn-tile ${s.sel.includes(i) ? 'sel' : ''} ${s.shake && s.sel.includes(i) ? 'shake' : ''}" data-act="cnTile" data-k="${k}" data-i="${i}" ${s.lost ? 'disabled' : ''}>${esc(flat[i].t)}</button>`).join('');
    s.shake = false;
    const left = 4 - s.mistakes;
    const foot = s.lost ? `<div class="row center"><span>😅 Out of mistakes. Study the groups and try again!</span><button class="btn" data-act="actReset" data-k="${k}">↻ Try again</button></div>`
      : s.solved.length === a.groups.length ? `<div class="row center"><span>🏆 Solved with ${s.mistakes} mistake${s.mistakes === 1 ? '' : 's'}!</span><button class="btn ghost" data-act="actReset" data-k="${k}">↻ Play again</button></div>`
        : `<div class="cn-mistakes">Mistakes remaining: ${'<i class="on"></i>'.repeat(left)}${'<i></i>'.repeat(4 - left)}</div>
          <div class="row center"><button class="btn ghost" data-act="cnShuffle" data-k="${k}">🔀 Shuffle</button><button class="btn ghost" data-act="cnClear" data-k="${k}" ${s.sel.length ? '' : 'disabled'}>Deselect all</button><button class="btn" data-act="cnSubmit" data-k="${k}" ${s.sel.length === 4 ? '' : 'disabled'}>Submit</button></div>`;
    return `<div class="cn">${solved}<div class="cn-grid">${tiles}</div></div>${foot}`;
  }
  function cnSubmit(key) {
    const s = ui.act[key]; const a = ui.meta[key].a;
    const flat = a.groups.flatMap((g, gi) => g.items.map((t) => ({ t, g: gi })));
    const sig = s.sel.slice().sort((x, y) => x - y).join(',');
    if (s.tried.includes(sig)) { toast('Already guessed!'); return; }
    s.tried.push(sig);
    const gs = s.sel.map((i) => flat[i].g);
    if (gs.every((g) => g === gs[0])) {
      s.solved.push(gs[0]); s.sel = []; beep(true); confetti(25);
      if (s.solved.length === a.groups.length) { completeAct(key); return; }
    } else {
      const counts = {}; gs.forEach((g) => { counts[g] = (counts[g] || 0) + 1; });
      s.mistakes++; s.shake = true; beep(false);
      if (Math.max(...Object.values(counts)) === 3) toast('One away… 🤏');
      if (s.mistakes >= 4) { s.lost = true; s.sel = []; a.groups.forEach((_, gi) => { if (!s.solved.includes(gi)) s.solved.push(gi); }); }
    }
    rerender();
  }

  // word guess: 6 tries, green = right spot, yellow = in the word
  function wdScore(guess, word) {
    const res = Array(word.length).fill('b'); const left = {};
    word.split('').forEach((c, i) => { if (guess[i] === c) res[i] = 'g'; else left[c] = (left[c] || 0) + 1; });
    guess.split('').forEach((c, i) => { if (res[i] !== 'g' && left[c]) { res[i] = 'y'; left[c]--; } });
    return res;
  }
  // Word Guess keeps track of which words this trainee has solved (saved in their progress),
  // only serves unsolved words, and is complete once every word is solved.
  const wdSolved = (key) => P.wg[key] || (P.wg[key] = []);
  function wdNew(a, key, prev) {
    const left = a.words.map((_, i) => i).filter((i) => !wdSolved(key).includes(i));
    if (!left.length) return { wi: -1, allDone: true, guesses: [], cur: '', over: false, won: false, hint: false };
    const pool = left.length > 1 ? left.filter((i) => i !== prev) : left;
    return { wi: pool[rnd(pool.length)], allDone: false, guesses: [], cur: '', over: false, won: false, hint: false };
  }
  function wordGuessAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = wdNew(a, key, -1));
    const k = esc(key); const solved = wdSolved(key); const n = a.words.length; const leftN = n - solved.length;
    const slots = `<div class="wd-slots" aria-label="Words solved">${a.words.map((w, i) => solved.includes(i)
      ? `<span class="wd-slot ok" title="Solved">✔ ${esc(w.w.toUpperCase())}</span>`
      : `<span class="wd-slot ${i === s.wi ? 'cur' : ''}" title="${i === s.wi ? 'Current word' : 'Not solved yet'}">${'•'.repeat(w.w.length)}</span>`).join('')}</div>`;
    const tally = `<span class="pill">✔ Solved ${solved.length}/${n}${leftN ? ` · ${leftN} to go` : ''}</span>`;
    if (s.allDone) {
      return `<div class="wordguess">${slots}<div class="wd-msg ok big">🏆 You solved all ${n} words!</div>
        <div class="row center">${tally}<button class="btn ghost" data-act="wdRestart" data-k="${k}">↻ Play all ${n} again</button></div></div>`;
    }
    const word = a.words[s.wi].w.toUpperCase(); const L = word.length;
    const rows = [];
    for (let r = 0; r < 6; r++) {
      const g = s.guesses[r]; const sc = g ? wdScore(g, word) : null; const typing = !g && r === s.guesses.length && !s.over;
      rows.push(`<div class="wd-row ${r === s.fresh ? 'fresh' : ''}">${Array.from({ length: L }, (_, i) => {
        const ch = g ? g[i] : typing ? (s.cur[i] || '') : '';
        return `<span class="wd-cell ${sc ? 'c-' + sc[i] : ch ? 'filled' : ''} ${typing && i === s.cur.length - 1 && s.typed ? 'new' : ''}" style="--d:${i * 90}ms">${ch}</span>`;
      }).join('')}</div>`);
    }
    const keyState = {};
    s.guesses.forEach((g) => wdScore(g, word).forEach((r, i) => { const c = g[i]; const rank = { g: 3, y: 2, b: 1 }; if (!keyState[c] || rank[r] > rank[keyState[c]]) keyState[c] = r; }));
    const kb = ['QWERTYUIOP', 'ASDFGHJKL', '↵ZXCVBNM⌫'].map((row) => `<div class="kb-row">${row.split('').map((c) => {
      const label = c === '↵' ? 'Enter' : c === '⌫' ? '⌫' : c;
      return `<button class="kb-key ${c === '↵' || c === '⌫' ? 'wide' : ''} ${keyState[c] ? 'c-' + keyState[c] : ''}" data-act="wdKey" data-k="${k}" data-key="${c}">${label}</button>`;
    }).join('')}</div>`).join('');
    const status = s.won ? `<div class="wd-msg ok">🎉 Got it in ${s.guesses.length}! <b>${word}</b>${leftN ? ` · ${leftN} word${leftN === 1 ? '' : 's'} to go` : ` · 🏆 That was the last one: all ${n} words solved!`}</div>`
      : s.over ? `<div class="wd-msg bad">The word was <b>${word}</b>. ${esc(a.words[s.wi].hint || '')} It stays in your list. You'll get another try later.</div>` : '';
    const next = s.won && !leftN ? '' : `<div class="row center"><button class="btn" data-act="wdNext" data-k="${k}">▶ ${leftN === 1 && s.over ? 'Try that word again' : 'Next word'}</button></div>`;
    return `<div class="wordguess" data-wordguess="${k}">${slots}
      <div class="row between">${tally}<span class="muted small">${L} letters</span>
        ${s.hint || s.over || s.won ? `<span class="muted small">💡 ${esc(a.words[s.wi].hint || '')}</span>` : `<button class="btn sm ghost" data-act="wdHint" data-k="${k}">💡 Hint</button>`}</div>
      <div class="wd-board" style="--L:${L}">${rows.join('')}</div>${status}
      ${s.over || s.won ? next : `<div class="kb">${kb}</div><p class="muted small center">You can also type on your keyboard.</p>`}</div>`;
  }
  function wdKey(key, c) {
    const s = ui.act[key]; const a = ui.meta[key] && ui.meta[key].a; if (!s || !a || s.allDone || s.over || s.won) return;
    const word = a.words[s.wi].w.toUpperCase();
    if (c === '⌫') s.cur = s.cur.slice(0, -1);
    else if (c === '↵') {
      if (s.cur.length < word.length) { toast('Not enough letters'); return; }
      s.guesses.push(s.cur); s.cur = ''; s.fresh = s.guesses.length - 1; s.typed = false;
      if (s.guesses[s.guesses.length - 1] === word) {
        s.won = true; beep(true); confetti(40);
        const solved = wdSolved(key); if (!solved.includes(s.wi)) solved.push(s.wi); saveP();
        if (solved.length >= a.words.length) { completeAct(key); return; }
      } else if (s.guesses.length >= 6) { s.over = true; beep(false); }
    } else if (/^[A-Z]$/.test(c) && s.cur.length < word.length) { s.cur += c; s.typed = true; s.fresh = -1; }
    if (c === '⌫') { s.typed = false; s.fresh = -1; }
    rerender();
  }

  // pinpoint: reveal clues one by one, guess the term
  function ppAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { p: 0, shown: 1, wrong: [], state: 'play', results: [], order: shuffle(a.puzzles.map((_, i) => i)) });
    const k = esc(key); const n = a.puzzles.length;
    if (s.p >= n) {
      const solved = s.results.filter((r) => r !== 'x');
      return `<div class="pp-end"><div class="big-emoji">📍</div><h3>${solved.length}/${n} solved</h3>
        <p>${s.results.map((r, i) => `Puzzle ${i + 1}: ${r === 'x' ? '❌' : `✅ in ${r} clue${r === 1 ? '' : 's'}`}`).join(' · ')}</p>
        <button class="btn ghost" data-act="actReset" data-k="${k}">↻ Play again</button></div>`;
    }
    const pz = a.puzzles[s.order[s.p]];
    const clues = pz.clues.map((c, i) => i < s.shown || s.state !== 'play'
      ? `<div class="pp-clue on" style="--d:${i * 60}ms"><span>${i + 1}</span><b dir="auto">${esc(c)}</b></div>`
      : `<div class="pp-clue"><span>${i + 1}</span><i>🔒 Clue ${i + 1}</i></div>`).join('');
    const wrong = s.wrong.length ? `<div class="pp-wrong">${s.wrong.map((w) => `<s>${esc(w)}</s>`).join('')}</div>` : '';
    const foot = s.state === 'play'
      ? `<div class="pp-guess"><input class="pp-in focusable" data-k="${k}" placeholder="Your guess…" autocomplete="off" spellcheck="false" dir="auto"><button class="btn" data-act="ppGuess" data-k="${k}">Guess</button></div>`
      : `<div class="explain ${s.state === 'solved' ? 'ok' : 'bad'}"><b>${s.state === 'solved' ? `🎉 Pinpointed in ${s.shown} clue${s.shown === 1 ? '' : 's'}!` : '😶 Out of clues.'}</b> ${esc(pz.reveal || pz.answers[0])}</div>
         <div class="row end"><button class="btn" data-act="ppNext" data-k="${k}">${s.p < n - 1 ? 'Next puzzle →' : 'See results 🏁'}</button></div>`;
    return `<div class="row between"><span class="pill">Puzzle ${s.p + 1}/${n}</span><span class="muted small">What do all the clues point to?</span></div>
      <div class="pp-clues">${clues}</div>${wrong}${foot}`;
  }
  function ppGuess(key, val) {
    const s = ui.act[key]; const a = ui.meta[key].a; if (!s || s.state !== 'play' || !val.trim()) return;
    const pz = a.puzzles[s.order[s.p]]; const g = norm(val).replace(/^the /, '');
    if (pz.answers.some((x) => norm(x) === g)) { s.state = 'solved'; s.results[s.p] = s.shown; beep(true); confetti(40); ui.focusTerm = null; }
    else {
      s.wrong.push(val.trim()); beep(false);
      if (s.shown < pz.clues.length) s.shown++; else { s.state = 'failed'; s.results[s.p] = 'x'; ui.focusTerm = null; rerender(); return; }
      ui.focusTerm = key;
    }
    rerender();
  }

  // pick
  function pickAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { sel: {}, checked: false, order: shuffle(a.items.map((_, i) => i)) });
    const k = esc(key);
    const items = s.order.map((i) => { const it = a.items[i];
      let cls = s.sel[i] ? 'on' : '';
      if (s.checked) cls += it.ok && s.sel[i] ? ' ok' : !it.ok && s.sel[i] ? ' bad' : it.ok ? ' missed' : '';
      return `<button class="pick ${cls}" data-act="pickToggle" data-k="${k}" data-i="${i}" dir="auto"><span class="box">${s.sel[i] ? '✔' : ''}</span>${esc(it.text)}</button>`;
    }).join('');
    return `<div class="picks">${items}</div>${s.checked && !P.act[key] ? '<p class="hint">Red = shouldn\'t be selected, dashed orange = you missed it. Fix and check again!</p>' : ''}
      <div class="row end"><button class="btn ghost" data-act="actReset" data-k="${k}">↺ Reset</button><button class="btn" style="--c:#59C059" data-act="pickCheck" data-k="${k}">Check ✔</button></div>`;
  }

  // terminal
  const norm = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
  function termAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { i: 0, lines: [], tries: [], fails: 0 });
    const k = esc(key); const n = a.tasks.length;
    const toHtml = (arr) => arr.map((l) => `<div class="tl ${l.c || ''}">${l.h}</div>`).join('');
    const lines = toHtml(s.lines);
    const live = s.i < n ? `<div class="tl task">🎯 Task ${s.i + 1}/${n}: ${esc(a.tasks[s.i].task)}</div>${toHtml(s.tries)}
      <div class="tl input"><span class="prompt">${esc(a.prompt || '$')}</span><input class="term-in" data-k="${k}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Type a command"></div>`
      : '<div class="tl ok">🎉 All tasks done. You\'re a command-line wizard!</div>';
    return `<div class="term"><div class="term-bar"><i></i><i></i><i></i><span>${esc(a.title)}</span><span class="term-count">${Math.min(s.i, n)}/${n}</span></div>
      <div class="term-body" data-act="termFocus" data-k="${k}">${lines}${live}</div></div>
      <div class="row end">${s.i < n && s.fails >= 2 ? `<button class="btn sm ghost" data-act="termHint" data-k="${k}">💡 Show an answer</button>` : ''}<button class="btn sm ghost" data-act="actReset" data-k="${k}">↺ Restart</button></div>`;
  }
  function termSubmit(key, val) {
    const s = ui.act[key]; const a = ui.meta[key].a; if (!s || s.i >= a.tasks.length) return;
    const t = a.tasks[s.i]; const prompt = `<span class="prompt">${esc(a.prompt || '$')}</span> ${esc(val)}`;
    if (!val.trim()) return;
    if (t.answers.some((ans) => norm(ans) === norm(val))) {
      s.lines.push({ h: `🎯 ${esc(t.task)}`, c: 'task done' }, ...s.tries, { h: prompt }, { h: '✔ Nailed it!', c: 'ok' });
      s.i++; s.fails = 0; s.tries = []; beep(true);
      if (s.i >= a.tasks.length) { ui.focusTerm = null; completeAct(key); return; }
    } else {
      s.tries.push({ h: prompt }, { h: '✘ Hmm, that doesn\'t do the job. Try again.', c: 'bad' });
      s.fails++; beep(false);
    }
    ui.focusTerm = key; rerender();
    const body = app.querySelector(`.term-in[data-k="${key}"]`); if (body) body.closest('.term-body').scrollTop = 1e6;
  }

  // RAID builder
  const RAID_MIN = { '0': 2, '1': 2, '5': 3, '6': 4, '10': 4 };
  function raidCalc(level, n, d) {
    switch (level) {
      case '0': return { usable: n * d, tol: 'nothing (0 disks)' };
      case '1': return { usable: d, tol: `${n - 1} disk${n > 2 ? 's' : ''}` };
      case '5': return { usable: (n - 1) * d, tol: '1 disk' };
      case '6': return { usable: (n - 2) * d, tol: '2 disks' };
      default: return { usable: (n / 2) * d, tol: '1 disk per mirror pair' };
    }
  }
  function raidAlive(level, n, failed) {
    const f = failed.length;
    if (level === '0') return f === 0;
    if (level === '1') return f < n;
    if (level === '5') return f <= 1;
    if (level === '6') return f <= 2;
    for (let p = 0; p < n; p += 2) if (failed.includes(p) && failed.includes(p + 1)) return false;
    return true;
  }
  function raidBlock(level, n, d, r) {
    if (level === '0') return ['D', 'd'];
    if (level === '1') return ['M', 'm'];
    if (level === '10') return [`M${Math.floor(d / 2) + 1}`, 'm' + (Math.floor(d / 2) % 4)];
    const p = (n - 1 - (r % n) + n) % n;
    if (level === '6') { const q = (p - 1 + n) % n; if (d === p) return ['P', 'p']; if (d === q) return ['Q', 'q']; return ['D', 'd']; }
    return d === p ? ['P', 'p'] : ['D', 'd'];
  }
  function raidAct(a, key) {
    const s = ui.act[key] || (ui.act[key] = { c: 0, level: '5', n: 4, failed: [] });
    const k = esc(key); const D = a.diskTB || 2; const chs = a.challenges || [];
    const calc = raidCalc(s.level, s.n, D); const alive = raidAlive(s.level, s.n, s.failed);
    const status = !s.failed.length ? '<b class="g">Healthy ✅</b>' : alive ? '<b class="o">Degraded, still serving ⚠️</b>' : '<b class="r">DATA LOST 💥</b>';
    const disks = Array.from({ length: s.n }, (_, d) => `
      <button class="disk ${s.failed.includes(d) ? 'failed' : ''}" data-act="raidFail" data-k="${k}" data-d="${d}" title="Click to ${s.failed.includes(d) ? 'replace' : 'fail'} this disk">
        ${[0, 1, 2, 3].map((r) => { const [lbl, cls] = raidBlock(s.level, s.n, d, r); return `<span class="blk b-${cls}">${lbl}</span>`; }).join('')}
        <span class="disk-lbl">Disk ${d + 1}</span></button>`).join('');
    const ch = chs[s.c];
    return `<div class="raid">
      ${ch ? `<div class="raid-goal">🎯 <b>Challenge ${s.c + 1}/${chs.length}:</b> ${esc(ch.goal)}</div>` : '<div class="raid-goal ok">🏆 All RAID challenges complete! Keep playing: fail some disks and see what survives.</div>'}
      <div class="raid-controls">
        <div class="seg">${['0', '1', '5', '6', '10'].map((l) => `<button class="${s.level === l ? 'on' : ''}" data-act="raidLevel" data-k="${k}" data-v="${l}">RAID ${l}</button>`).join('')}</div>
        <div class="stepper"><button data-act="raidN" data-k="${k}" data-d="-1" aria-label="Fewer disks">−</button><b>${s.n} disks</b><button data-act="raidN" data-k="${k}" data-d="1" aria-label="More disks">+</button></div>
      </div>
      <div class="disks">${disks}</div>
      <div class="legend"><span class="blk b-d">D</span> data <span class="blk b-p">P</span><span class="blk b-q">Q</span> parity <span class="blk b-m">M</span> mirror copy · <i>click a disk to fail it</i></div>
      <div class="raid-stats">
        <div><span>Raw</span><b>${s.n * D} TB</b></div><div><span>Usable</span><b>${calc.usable} TB</b></div>
        <div><span>Survives losing</span><b>${calc.tol}</b></div><div><span>Status</span>${status}</div>
      </div>
      <div class="row end">${s.failed.length ? `<button class="btn ghost" data-act="raidHeal" data-k="${k}">🔧 Replace failed disks</button>` : ''}
        ${ch ? `<button class="btn" style="--c:#59C059" data-act="raidCheck" data-k="${k}">Check challenge ✔</button>` : ''}</div>
    </div>`;
  }

  // ---------- ALL TERMS OF A CHAPTER ----------
  const researchUrl = (term, ch) => 'https://www.google.com/search?q=' + encodeURIComponent(`${term} ${ch.id === 'welcome' ? '' : ch.title} how it works`.trim());
  function renderAllTerms(ch) {
    cur = null;
    const n = ch.sections.reduce((m, s) => m + s.terms.length, 0);
    const learned = ch.sections.reduce((m, s, si) => m + s.terms.filter((_, ti) => P.flip[`${ch.id}|${si}|${ti}`]).length, 0);
    app.innerHTML = `<div class="chapter all-terms" style="--c:${esc(ch.color)}">
      <div class="ch-head">
        <a href="#/c/${esc(ch.id)}/0" class="back">← Back to chapter</a>
        <div class="ch-title"><span class="ch-icon">${esc(ch.icon)}</span>
          <div><div class="ch-kicker">Chapter ${ch.num} · 📋 All terms · ${learned}/${n} learned</div>
          <h1>${esc(ch.title)} ${ch.he && ch.he !== ch.title ? `<span class="he" dir="rtl">${esc(ch.he)}</span>` : ''}</h1></div></div>
        <button class="btn sm ghost" type="button" onclick="window.print()">🖨 Print</button>
      </div>
      <div class="research">🔎 <div><b>Cards are just the headline.</b> Use the 🔎 button next to each term to research how it works behind the scenes. Learn the process step by step, not just the definition.</div></div>
      <input id="tsearch" class="search" type="search" placeholder="Filter ${n} terms in this chapter…" autocomplete="off">
      <div id="tlist"></div></div>`;
    const draw = () => {
      const q = norm($('#tsearch').value);
      const html = ch.sections.map((s, si) => {
        const rows = s.terms.map((t, ti) => ({ t, ti })).filter(({ t }) => !q || norm(t.t + ' ' + t.d).includes(q)).map(({ t, ti }) => `
          <div class="t-row ${P.flip[`${ch.id}|${si}|${ti}`] ? 'seen' : ''}">
            <div class="t-term" dir="auto">${P.flip[`${ch.id}|${si}|${ti}`] ? '<span class="t-ok" title="Learned">✔</span>' : ''}${esc(t.t)}</div>
            <div class="t-def" dir="auto">${fmt(t.d)}</div>
            <a class="t-search" target="_blank" rel="noopener" href="${esc(researchUrl(t.t, ch))}" title="Research “${esc(t.t)}” online">🔎</a>
          </div>`).join('');
        if (!rows) return '';
        const learnIdx = learnStepIndex(ch, si);
        return `<section class="t-sec"><div class="t-sec-head"><h2 dir="auto">${esc(s.title)}</h2><a class="btn sm ghost" href="#/c/${esc(ch.id)}/${learnIdx}">Study cards →</a></div>${rows}</section>`;
      }).join('');
      $('#tlist').innerHTML = html || '<div class="empty">No terms match. Try another word 🔎</div>';
    };
    $('#tsearch').addEventListener('input', draw);
    draw();
  }

  // ---------- ARCADE: every mini-game in one place ----------
  function renderArcade() {
    cur = null;
    const f = ui.arcade || (ui.arcade = { type: '', status: '' });
    const all = [];
    course.chapters.forEach((ch) => {
      const steps = realSteps(ch);
      (ch.activities || []).forEach((a, i) => all.push({ ch, a, key: `${ch.id}|act|${i}`, step: steps.findIndex((s) => s.type === 'act' && s.i === i) }));
      (ch.labs || []).forEach((l, li) => (l.activities || []).forEach((a, ai) => all.push({ ch, a, key: `${ch.id}|lab${li}|${ai}`, step: steps.findIndex((s) => s.type === 'lab' && s.i === li) })));
    });
    const done = all.filter((g) => P.act[g.key]).length;
    const kinds = [...new Set(all.map((g) => g.a.type))];
    const shown = all.filter((g) => (!f.type || g.a.type === f.type) && (!f.status || (f.status === 'done') === !!P.act[g.key]));
    const blocks = course.chapters.map((ch) => {
      const games = shown.filter((g) => g.ch === ch); if (!games.length) return '';
      return `<section class="arc-ch" style="--c:${esc(ch.color)}"><h2>${esc(ch.icon)} ${esc(ch.title)}</h2><div class="arc-grid">${games.map((g) => {
        const T = GAME_TYPES[g.a.type] || ['🎮', g.a.type];
        return `<a class="arc-game ${P.act[g.key] ? 'done' : ''}" href="#/c/${esc(ch.id)}/${g.step}"><span class="arc-ico">${T[0]}</span><span><b dir="auto">${esc(g.a.title)}</b><small>${esc(T[1])}${P.act[g.key] ? ' · ✔ done' : ''}</small></span></a>`;
      }).join('')}</div></section>`;
    }).join('');
    const chip = (act, val, cur, label, n) => `<button type="button" class="chip ${cur === val ? 'on' : ''}" data-act="${act}" data-v="${esc(val)}" aria-pressed="${cur === val}">${label}${n != null ? ` <span class="chip-n">${n}</span>` : ''}</button>`;
    app.innerHTML = `<div class="arcade"><div class="g-head">${MASCOT}<div><h1>🎮 Arcade</h1><p class="lead">${all.length} games, ${kinds.length} kinds. You've beaten ${done}. Every game also lives inside its chapter.</p></div></div>
      <a class="hm-promo" href="#/hangman"><span class="big-emoji">🪢</span><span><b>Protocol Hangman</b><small>Survival mode with a team leaderboard. Your best: ${hmStats().best} round${hmStats().best === 1 ? '' : 's'}.</small></span><span class="btn sm">Play →</span></a>
      <div class="chips filter" aria-label="Filter by status">${chip('arcStatus', '', f.status, 'All')}${chip('arcStatus', 'todo', f.status, '🎯 To play', all.length - done)}${chip('arcStatus', 'done', f.status, '✔ Done', done)}</div>
      <div class="chips filter" aria-label="Filter by game type">${chip('arcType', '', f.type, '🎮 All types', all.length)}${kinds.map((t) => { const T = GAME_TYPES[t] || ['🎮', t]; return chip('arcType', t, f.type, `${T[0]} ${esc(T[1])}`, all.filter((g) => g.a.type === t).length); }).join('')}</div>
      ${blocks || `<div class="empty">No games match these filters. ${f.status === 'todo' ? 'You beat them all! 🏆' : ''}</div>`}</div>`;
  }

  // ---------- TRAINEES ----------
  // Everyone on the "Who's learning?" page: the sheet's trainee list (plus anyone on this computer not saved there yet).
  function whoEntries() {
    const local = (p) => { const prog = loadProgress(p.id); return { id: p.id, name: p.name, av: avatar(p), xp: prog.xp, pct: overallPct(prog), last: p.last, local: true, unsaved: !!SYNC.url && (!syncState[p.id] || syncState[p.id].dirty) }; };
    if (!SYNC.url || !ROSTER.list) return profiles.list.map(local);
    const out = ROSTER.list.map((r) => {
      const p = profiles.list.find((x) => x.id === r.id);
      if (p && store.get(progKey(p.id))) return Object.assign(local(p), { unsaved: false, last: Math.max(p.last || 0, new Date(r.updated || 0).getTime() || 0) });
      return { id: r.id, name: r.name, av: r.avatar || avatar({ name: r.name }), xp: r.xp, pct: Math.round(r.overall * 100), last: new Date(r.updated || 0).getTime() || 0, local: false };
    });
    profiles.list.filter((p) => !ROSTER.list.some((r) => r.id === p.id)).forEach((p) => out.push(local(p)));
    return out;
  }
  function renderWho() {
    cur = null;
    if (SYNC.url) loadRoster();
    const waiting = SYNC.url && !ROSTER.list && ROSTER.loading;
    const cards = whoEntries().sort((a, b) => (b.last || 0) - (a.last || 0)).map((e) => {
      const lvl = Math.floor(e.xp / XP_PER_LEVEL) + 1;
      const tools = (e.local ? `<button class="icon-btn" data-act="whoAvatar" data-id="${esc(e.id)}" title="Change avatar">🎨</button><button class="icon-btn" data-act="whoRename" data-id="${esc(e.id)}" title="Rename">✏️</button>` : '')
        + (!SYNC.url || isTrainer() ? `<button class="icon-btn danger" data-act="whoDel" data-id="${esc(e.id)}" data-name="${esc(e.name)}" title="${SYNC.url ? 'Remove trainee (trainer)' : 'Delete trainee'}">🗑</button>` : '');
      return `<div class="who-card ${e.id === profiles.current ? 'on' : ''}">
        <button class="who-pick" data-act="whoPick" data-id="${esc(e.id)}"><span class="who-av">${esc(e.av)}</span>
          <b>${esc(e.name)}</b><small>Lv ${lvl} · ⭐ ${e.xp} XP · ${e.pct}% done</small>
          <span class="mini-bar"><i style="width:${e.pct}%"></i></span><small class="muted">${e.unsaved ? '⏳ Not saved to the sheet yet' : `Last active ${fmtDate(e.last)}`}</small></button>
        ${tools ? `<div class="who-tools">${tools}</div>` : ''}
      </div>`;
    }).join('');
    const lead = SYNC.url
      ? 'Pick your name to continue, or add yourself. No password needed. Your progress is saved to the team\'s progress sheet, so you can continue on any computer, and your trainers can follow along.'
      : 'Pick your name to continue, or add yourself. Progress is tracked per trainee in this browser. No password needed.';
    app.innerHTML = `<div class="who">
      <div class="g-head">${MASCOT}<div><h1>👋 Who's learning?</h1><p class="lead">${lead}</p></div></div>
      <form class="who-new" id="whoForm"><input id="whoName" class="search" maxlength="40" placeholder="Your full name" autocomplete="off" dir="auto" required>
        <button class="btn big" style="--c:#59C059" type="submit">+ Start as new trainee</button></form>
      ${ROSTER.err ? `<p class="err">${esc(ROSTER.err)}</p>` : ''}
      ${waiting ? '<p class="muted">⏳ Loading the trainee list…</p>' : cards ? `<h2>${SYNC.url ? 'Trainees' : 'Trainees on this computer'}</h2><div class="who-grid">${cards}</div>` : ''}
      ${isTrainer() && SYNC.url ? '<p class="hint small">🧑‍🏫 Trainer mode: use 🗑 on a card to remove a trainee.</p>' : ''}
      <p class="hint small">${SYNC.url ? 'Have a progress file from before? ' : 'Using another computer? Export your progress from <b>📈 My progress</b> and import it there. '}<button type="button" class="linkbtn" data-act="progImport">Import a progress file</button></p>
      <p class="hint small">Just here to play? <a href="#/hangman">🪢 Protocol Hangman</a> is open to everyone, no trainee needed.</p>
    </div>`;
    $('#whoForm').addEventListener('submit', (e) => {
      e.preventDefault(); const name = $('#whoName').value.trim(); if (!name) return;
      if (whoEntries().some((p) => p.name.toLowerCase() === name.toLowerCase()) && !confirm(`There's already a trainee called “${name}”. If that's you, pick your name from the list instead.\n\nCreate another trainee with this name anyway?`)) return;
      createProfile(name); toast(`Welcome, ${name}! 🎉`, 2200); confetti(80); location.hash = '#/';
    });
  }

  // ---------- PROTOCOL HANGMAN (survival mode + leaderboards) ----------
  // Two modes: "acr" = guess the acronym from a clue; "full" = spell out the full name with no acronym and no clue
  // (only the category and the letter slots; the description shows once the round is over).
  // In full-name mode the word PROTOCOL is filled in for free, and its letters don't count as hits.
  const HM_WORDS = window.HANGMAN_WORDS || [];
  const HM_MAX = 6; // misses allowed per round
  const HM_TIERS = { 1: ['Easy', '#59C059'], 2: ['Medium', '#FFAB19'], 3: ['Hard', '#FF6680'] };
  const HM_MODES = { acr: ['🔤', 'Acronym', 'Guess the acronym from a clue'], full: ['📜', 'Full name', 'Spell out the whole name, no clues'] };
  const hmTierFor = (round) => (round <= 5 ? 1 : round <= 12 ? 2 : 3);
  let HM = null; // the current run: { mode, round, wins, used, wi, guessed, misses, hint, state: play|won|lost, newBest }
  let hmView = 'acr'; // which leaderboard is showing
  const BOARDS = { acr: { list: null, loading: false, err: '', at: 0 }, full: { list: null, loading: false, err: '', at: 0 } };
  const hmFullName = (W) => (W.full || W.name.replace(/\s*\([^)]*\)/g, '')).toUpperCase().trim();
  // words whose full name is just the acronym again (QUIC, Kerberos…) make no sense in full-name mode
  const hmFits = (W, mode) => mode !== 'full' || hmFullName(W).replace(/[^A-Z0-9]/g, '') !== W.w.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const STAT_KEY = { acr: 'hm', full: 'hmFull' };
  const hmStats = (prog, mode = 'acr') => Object.assign({ best: 0, runs: 0, at: 0 }, (prog || P)[STAT_KEY[mode]] || {});
  // Anyone can play: a selected trainee plays as themselves, everyone else picks a player name (saved in this browser).
  const KEY_GUEST = 'cca_hm_guest';
  const hmGuest = () => store.get(KEY_GUEST);
  const guestStats = (g, mode) => Object.assign({ best: 0, runs: 0, at: 0 }, g ? (mode === 'full' ? g.full : { best: g.best, runs: g.runs, at: g.at }) || {} : {});
  function hmPlayer() {
    const p = me(); if (p) return { id: p.id, name: p.name, avatar: avatar(p), trainee: true };
    const g = hmGuest(); return g && g.name ? { id: g.id, name: g.name, avatar: avatar(g), trainee: false } : null;
  }
  const hmMine = (mode = 'acr') => (me() ? hmStats(P, mode) : guestStats(hmGuest(), mode));
  function hmSetGuest(name) {
    const g = hmGuest() || { id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), created: Date.now() };
    g.name = name; store.set(KEY_GUEST, g); return g;
  }
  // Send this player's best to the leaderboard (the sheet keeps the higher score).
  function hmSubmit(mode) {
    const pl = hmPlayer(); const m = hmMine(mode);
    if (!SYNC.url || !pl || !m.best) return Promise.resolve();
    return api({ action: 'hm_score', mode, player: { id: pl.id, name: pl.name, avatar: pl.avatar }, best: m.best, runs: m.runs, at: m.at }).catch(() => {});
  }
  function hmPick(round) {
    const want = hmTierFor(round);
    const all = HM_WORDS.map((_, i) => i).filter((i) => hmFits(HM_WORDS[i], HM.mode));
    let pool = all.filter((i) => !HM.used.includes(i));
    if (!pool.length) { HM.used = []; pool = all; } // played them all: reshuffle
    const exact = pool.filter((i) => HM_WORDS[i].tier === want);
    const near = pool.filter((i) => Math.abs(HM_WORDS[i].tier - want) === 1);
    const from = exact.length ? exact : near.length ? near : pool;
    return from[Math.floor(Math.random() * from.length)];
  }
  function hmNewRound() {
    HM.round++; HM.wi = hmPick(HM.round); HM.used.push(HM.wi);
    HM.guessed = []; HM.misses = 0; HM.hint = false; HM.state = 'play';
  }
  function hmStart(mode) {
    if (!hmPlayer()) return;
    mode = HM_MODES[mode] ? mode : hmView; hmView = mode;
    HM = { mode, round: 0, wins: 0, used: [], newBest: false }; hmNewRound(); rerender();
  }
  // What the player must spell this round: the text, and the positions given for free (PROTOCOL in full-name mode).
  function hmTarget() {
    const W = HM_WORDS[HM.wi];
    if (HM.mode !== 'full') return { text: W.w.toUpperCase(), given: new Set() };
    const text = hmFullName(W); const given = new Set(); const re = /PROTOCOL/g; let m;
    while ((m = re.exec(text))) for (let i = m.index; i < m.index + 8; i++) given.add(i);
    return { text, given };
  }
  // letters that still count: those that appear outside the free positions
  const hmNeeded = (t) => [...new Set(t.text.split('').filter((c, i) => /[A-Z]/.test(c) && !t.given.has(i)))];
  function hmGuess(c) {
    if (!HM || HM.state !== 'play' || HM.guessed.includes(c)) return;
    HM.guessed.push(c);
    const need = hmNeeded(hmTarget());
    if (need.includes(c)) beep(true); else { HM.misses++; beep(false); }
    if (need.every((l) => HM.guessed.includes(l))) hmWin();
    else if (HM.misses >= HM_MAX) hmLose();
    rerender();
  }
  function hmUseHint() {
    if (!HM || HM.state !== 'play' || HM.hint) return;
    HM.hint = true; HM.misses++;
    if (HM.mode === 'full') { // reveal one letter that's still missing
      const left = hmNeeded(hmTarget()).filter((l) => !HM.guessed.includes(l));
      if (left.length) HM.guessed.push(left[Math.floor(Math.random() * left.length)]);
      if (hmNeeded(hmTarget()).every((l) => HM.guessed.includes(l))) { hmWin(); rerender(); return; }
    }
    if (HM.misses >= HM_MAX) hmLose();
    rerender();
  }
  function hmRecord(final) {
    const mode = HM.mode; const h = hmMine(mode); let better = false;
    if (final) h.runs++;
    if (HM.wins > h.best) { h.best = HM.wins; h.at = Date.now(); HM.newBest = true; better = true; }
    const rec = { best: h.best, runs: h.runs, at: h.at };
    if (me()) { P[STAT_KEY[mode]] = rec; saveP(); } // trainees: kept with their progress
    else { const g = hmGuest(); if (mode === 'full') g.full = rec; else Object.assign(g, rec); store.set(KEY_GUEST, g); }
    if (better && !final) hmSubmit(mode);
  }
  function hmWin() {
    HM.state = 'won'; HM.wins++;
    const wasBest = hmMine(HM.mode).best; hmRecord(false);
    confetti(HM.wins > wasBest && wasBest > 0 ? 120 : 40);
  }
  function hmLose() {
    HM.state = 'lost'; hmRecord(true);
    const mode = HM.mode; BOARDS[mode].at = 0;
    hmSubmit(mode).then(() => loadBoard(mode, true)); // save right away, then refresh the leaderboard
  }
  // End the run on purpose: the rounds survived so far count, just like losing.
  function hmQuit() {
    if (!HM || HM.state === 'lost') return;
    if (HM.state === 'play' && !confirm(`End this run? You'll keep ${HM.wins} round${HM.wins === 1 ? '' : 's'} survived.`)) return;
    HM.quit = HM.state; hmLose(); rerender(); // remember whether the last word was solved
  }
  function hmNext() { if (HM && HM.state === 'won') { hmNewRound(); rerender(); } else if (!HM || HM.state === 'lost') hmStart(HM ? HM.mode : hmView); }
  // A trainer removed this player's score from the leaderboard: reset the copy kept here too, so it doesn't come back.
  function hmApplyCleared(mode, cleared) {
    const pl = hmPlayer(); const at = pl && cleared && cleared[pl.id]; if (!at) return;
    const h = hmMine(mode); if (!h.best || (h.at && h.at > new Date(at).getTime())) return; // nothing to reset, or a newer score
    if (HM && HM.mode === mode && HM.state !== 'lost') return; // don't touch a run in progress
    const rec = { best: 0, runs: 0, at: 0 };
    if (me()) { P[STAT_KEY[mode]] = rec; saveP(); }
    else { const g = hmGuest(); if (mode === 'full') g.full = rec; else Object.assign(g, rec); store.set(KEY_GUEST, g); }
  }
  function loadBoard(mode, force) {
    const B = BOARDS[mode];
    if (!SYNC.url || B.loading || (!force && Date.now() - B.at < 20000)) return;
    B.loading = true; B.err = ''; B.at = Date.now();
    api({ action: 'hm_board', mode }).then((d) => { B.list = (d.board || []).map((r) => ({ id: String(r.id), name: String(r.name || '?'), avatar: String(r.avatar || ''), best: Number(r.best) || 0, at: r.at })); hmApplyCleared(mode, d.cleared); })
      .catch(() => { B.err = "Couldn't load the leaderboard right now."; })
      .finally(() => { B.loading = false; if (app.querySelector('.hm-page')) rerender(); });
  }
  function boardEntries(mode) {
    let list;
    if (SYNC.url) list = (BOARDS[mode].list || []).slice();
    else {
      list = profiles.list.map((p) => { const h = hmStats(loadProgress(p.id), mode); return { id: p.id, name: p.name, avatar: avatar(p), best: h.best, at: h.at }; });
      const g = hmGuest(); const gs = guestStats(g, mode); if (g && g.name && gs.best) list.push({ id: g.id, name: g.name, avatar: avatar(g), best: gs.best, at: gs.at });
    }
    const p = hmPlayer(); const mine = hmMine(mode);
    if (p && mine.best > 0) { // my own score is always current, even before the sheet catches up
      const r = list.find((x) => x.id === p.id);
      if (!r) list.push({ id: p.id, name: p.name, avatar: p.avatar, best: mine.best, at: mine.at });
      else if (mine.best > r.best) Object.assign(r, { best: mine.best, at: mine.at });
    }
    return list.filter((r) => r.best > 0).sort((a, b) => b.best - a.best || new Date(a.at || 0) - new Date(b.at || 0));
  }
  function hmFigure(m) {
    const part = (n, svg) => `<g class="hm-part ${m >= n ? 'on' : ''}">${svg}</g>`;
    return `<svg class="hm-svg" viewBox="0 0 160 170" aria-label="${m} of ${HM_MAX} misses">
      <g class="hm-gallows"><line x1="10" y1="160" x2="110" y2="160"/><line x1="35" y1="160" x2="35" y2="12"/><line x1="35" y1="12" x2="105" y2="12"/><line x1="105" y1="12" x2="105" y2="32"/><line x1="35" y1="40" x2="62" y2="12"/></g>
      ${part(1, '<circle cx="105" cy="46" r="14"/>')}${part(2, '<line x1="105" y1="60" x2="105" y2="105"/>')}
      ${part(3, '<line x1="105" y1="72" x2="85" y2="92"/>')}${part(4, '<line x1="105" y1="72" x2="125" y2="92"/>')}
      ${part(5, '<line x1="105" y1="105" x2="88" y2="135"/>')}${part(6, '<line x1="105" y1="105" x2="122" y2="135"/>')}
      ${m >= HM_MAX ? '<g class="hm-face"><line x1="99" y1="42" x2="103" y2="46"/><line x1="103" y1="42" x2="99" y2="46"/><line x1="107" y1="42" x2="111" y2="46"/><line x1="111" y1="42" x2="107" y2="46"/></g>' : ''}</svg>`;
  }
  function hmSlots(t, over) {
    // one group per word, so long names wrap between words and never inside one
    const words = []; let curW = [];
    t.text.split('').forEach((c, i) => {
      if (c === ' ') { words.push(curW); curW = []; return; }
      let cell;
      if (!/[A-Z]/.test(c)) cell = `<span class="hm-slot free">${esc(c)}</span>`;
      else if (t.given.has(i)) cell = `<span class="hm-slot given" title="Given for free">${c}</span>`;
      else { const got = HM.guessed.includes(c); cell = `<span class="hm-slot ${got ? 'got' : over ? 'missed' : ''}">${got || over ? c : ''}</span>`; }
      curW.push(cell);
    });
    words.push(curW);
    return words.map((w) => `<span class="hm-wordgrp">${w.join('')}</span>`).join('');
  }
  function renderHangman() {
    cur = null; loadBoard(hmView);
    const p = hmPlayer();
    const who = !p ? '' : p.trainee
      ? `<p class="muted small">Playing as ${esc(p.avatar)} <b>${esc(p.name)}</b> · <a href="#/who">not you?</a></p>`
      : `<p class="muted small">Playing as ${esc(p.avatar)} <b>${esc(p.name)}</b> · <button type="button" class="linkbtn" data-act="hmRename">change name</button></p>`;
    const bestTxt = (mode) => { const s = hmMine(mode); return s.best ? `Your best: <b>${s.best}</b> · ${s.runs} run${s.runs === 1 ? '' : 's'}` : 'No runs yet'; };
    let game;
    if (!HM && !p) {
      game = `<div class="hm-start"><div class="big-emoji">🪢</div><h2>Survive as many rounds as you can</h2>
        <p>Anyone can play: trainees, trainers, the whole team. Pick a name for the leaderboard.</p>
        <form class="hm-name" id="hmNameForm" autocomplete="off"><input id="hmName" class="search" maxlength="30" placeholder="Your name or nickname" dir="auto" required>
          <button class="btn big" style="--c:#59C059" type="submit">Continue →</button></form>
        <p class="muted small">Are you a trainee? <a href="#/who">Pick your trainee name</a> instead, so your score is kept with your progress.</p></div>`;
    } else if (!HM) {
      game = `<div class="hm-start"><div class="big-emoji">🪢</div><h2>Survive as many rounds as you can</h2>${who}
        <p>Each round is one protocol. You can miss <b>${HM_MAX}</b> times per round. Lose a round and your run is over. Rounds 1–5 are easy, 6–12 medium, then it gets hard.</p>
        <div class="hm-modes">${Object.entries(HM_MODES).map(([k, [ico, name, desc]]) => `<button class="hm-mode" data-act="hmStart" data-v="${k}"><span class="big-emoji">${ico}</span><b>${name}</b><small>${desc}</small><small class="muted">${bestTxt(k)}</small></button>`).join('')}</div>
        <p class="muted small">In full-name mode, the word <b>PROTOCOL</b> is filled in for you, and its letters don't count as hits. 💡 Hints cost one miss. Type on your keyboard; Enter for the next round.</p></div>`;
    } else {
      const W = HM_WORDS[HM.wi]; const t = hmTarget(); const over = HM.state !== 'play'; const full = HM.mode === 'full';
      const need = hmNeeded(t);
      const [tierName, tierColor] = HM_TIERS[W.tier] || HM_TIERS[1];
      const kb = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].map((row) => `<div class="kb-row">${row.split('').map((c) => {
        const used = HM.guessed.includes(c); const st = used ? (need.includes(c) ? 'c-g' : 'c-b') : '';
        return `<button class="kb-key ${st}" data-act="hmKey" data-key="${c}" ${used || over ? 'disabled' : ''}>${c}</button>`;
      }).join('')}</div>`).join('');
      const lives = Array.from({ length: HM_MAX }, (_, i) => (i < HM_MAX - HM.misses ? '❤️' : '🖤')).join('');
      const answer = `<b>${esc(W.w)}</b> = ${esc(W.name)}`;
      const result = HM.state === 'won'
        ? `<div class="hm-result ok">✔ ${answer}<p>Round ${HM.round} survived! ${HM.newBest ? '🏆 New personal best!' : ''}</p>
            <button class="btn big" style="--c:#59C059" data-act="hmNext">Next round →</button> <button class="btn ghost" data-act="hmQuit">🏳️ End run here</button></div>`
        : HM.state === 'lost'
          ? `<div class="hm-result bad">${HM.quit === 'won' ? '🏳️ Run ended. Last word:' : HM.quit ? '🏳️ Run ended. The word was' : '💀 It was'} ${answer}<p>Run over: you survived <b>${HM.wins}</b> round${HM.wins === 1 ? '' : 's'}.${HM.newBest ? ' 🏆 New personal best!' : ` Your best is ${hmMine(HM.mode).best}.`}</p>
              <button class="btn big" style="--c:#4C97FF" data-act="hmStart" data-v="${HM.mode}">↻ Play again</button> <button class="btn ghost" data-act="hmMenu">Change mode</button>${who}</div>` : '';
      const hintBtn = `<button class="btn sm ghost" data-act="hmHint" ${HM.misses >= HM_MAX - 1 ? 'disabled' : ''}>💡 ${full ? 'Reveal a letter' : 'Hint'} (costs a miss)</button>`;
      const clue = full
        ? `<span class="chip">${esc(W.cat)}</span>${over ? `<p dir="auto">${esc(W.clue)}</p>` : '<p class="muted">No clue in this mode: just the letter slots. Good luck!</p>'}${HM.hint || over ? '' : hintBtn}`
        : `<span class="chip">${esc(W.cat)}</span><p dir="auto">${esc(W.clue)}</p>${HM.hint || over ? `<p class="hm-hint">💡 ${esc(W.hint)}</p>` : hintBtn}`;
      game = `<div class="hm-top"><span class="pill" style="--c:#5CB1D6">${HM_MODES[HM.mode][0]} ${HM_MODES[HM.mode][1]}</span><span class="pill" style="--c:#4C97FF">Round ${HM.round}</span><span class="pill" style="--c:${tierColor}">${tierName}</span>
          <span class="pill" style="--c:#9966FF">🔥 ${HM.wins} survived</span><span class="hm-lives" title="${HM_MAX - HM.misses} misses left">${lives}</span>${over ? '' : '<button class="btn sm ghost hm-quit" data-act="hmQuit" title="Stop now and keep the rounds you survived">🏳️ End run</button>'}</div>
        <div class="hm-main">${hmFigure(HM.misses)}<div class="hm-clue">${clue}</div></div>
        <div class="hm-word ${full ? 'full' : ''}">${hmSlots(t, over)}</div>
        ${over ? result : `<div class="kb">${kb}</div>`}`;
    }
    const mode = hmView; const B = BOARDS[mode];
    const rows = boardEntries(mode);
    const myRank = p ? rows.findIndex((r) => r.id === p.id) : -1;
    const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
    const del = (r) => (isTrainer() && SYNC.url ? `<button class="icon-btn danger" data-act="hmDel" data-id="${esc(r.id)}" data-name="${esc(r.name)}" title="Remove from this leaderboard">🗑</button>` : '');
    const list = rows.slice(0, 10).map((r, i) => `<li class="${p && r.id === p.id ? 'me' : ''}"><span class="hm-rank">${medal(i)}</span><span class="tr-av">${esc(r.avatar || '🙂')}</span><span class="hm-name" dir="auto">${esc(r.name)}</span><b>${r.best}</b>${del(r)}</li>`).join('');
    const tabs = `<div class="hm-tabs">${Object.entries(HM_MODES).map(([k, [ico, name]]) => `<button class="hm-tab ${k === mode ? 'on' : ''}" data-act="hmView" data-v="${k}">${ico} ${name}</button>`).join('')}</div>`;
    const board = `<h2>🏆 Leaderboard</h2>${tabs}<p class="muted small">Most rounds survived in one run${SYNC.url ? ', by everyone who plays' : ' (players on this computer)'}.</p>
      ${B.err ? `<p class="err small">${esc(B.err)}</p>` : ''}
      ${SYNC.url && !B.list && B.loading ? '<p class="muted">⏳ Loading…</p>' : list ? `<ol class="hm-board-list">${list}</ol>` : '<p class="muted">No scores yet. Be the first!</p>'}
      ${myRank >= 10 ? `<p class="small">You: <b>#${myRank + 1}</b> with ${rows[myRank].best}</p>` : ''}
      ${SYNC.url ? `<button class="btn sm ghost" data-act="hmBoard" ${B.loading ? 'disabled' : ''}>↻ Refresh</button>` : ''}`;
    app.innerHTML = `<div class="hm-page">
      <div class="g-head">${MASCOT}<div><h1>🪢 Protocol Hangman</h1><p class="lead">Guess the protocol before the stick figure is complete. How many rounds can you survive?</p></div></div>
      <div class="hm-grid"><section class="hm-game" data-hangman>${game}</section><aside class="hm-board">${board}</aside></div></div>`;
  }

  // ---------- TRAINER DASHBOARD ----------
  const ago = (t) => {
    if (!t) return '—';
    const s = (Date.now() - new Date(t).getTime()) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const d = Math.round(s / 86400); return d === 1 ? 'yesterday' : `${d} days ago`;
  };
  const daysSince = (t) => (t ? (Date.now() - new Date(t).getTime()) / 86400000 : Infinity);
  const ratio = (v) => { const m = String(v || '').match(/(\d+)\s*\/\s*(\d+)/); return m ? (+m[2] ? +m[1] / +m[2] : 0) : -1; };
  const pctOf = (v) => (v === '' || v == null ? null : Math.round(Number(v) * 100));
  const T_STD = ['Trainee ID', 'Name', 'Avatar', 'Last update', 'Overall %', 'XP', 'Level', 'Terms learned', 'Quizzes passed', 'Mini-games', 'Labs done', 'Tests submitted', 'Progress per chapter', 'Progress JSON'];
  const TR_COLS = [
    { k: 'name', h: 'Trainee', v: (r) => String(r.Name || '').toLowerCase() },
    { k: 'last', h: 'Last active', v: (r) => new Date(r['Last update'] || 0).getTime() },
    { k: 'overall', h: 'Overall', v: (r) => Number(r['Overall %'] || 0) },
    { k: 'xp', h: 'XP', v: (r) => Number(r.XP || 0) },
    { k: 'terms', h: 'Terms', v: (r) => ratio(r['Terms learned']) },
    { k: 'quizzes', h: 'Quizzes', v: (r) => ratio(r['Quizzes passed']) },
    { k: 'games', h: 'Games', v: (r) => ratio(r['Mini-games']) },
    { k: 'labs', h: 'Labs', v: (r) => ratio(r['Labs done']) },
    { k: 'tests', h: 'Tests', v: (r) => (r['Tests submitted'] && r['Tests submitted'] !== '—' ? String(r['Tests submitted']).split(',').length : 0) },
  ];
  const trTests = (r) => (r['Tests submitted'] && r['Tests submitted'] !== '—' ? String(r['Tests submitted']).split(',').length : 0);
  function trainerLogin_screen() {
    return `<div class="trainer-page"><div class="placeholder lockbox"><div class="trophy">🧑‍🏫</div><h2>Trainer dashboard</h2>
      <p>See every trainee's progress and test answers, live from the progress sheet. Trainers only.</p>
      <form class="lock-form" id="trainerForm" autocomplete="off"><input type="password" id="trainerPw" class="search" placeholder="Trainer password" aria-label="Trainer password" autocomplete="off">
      <button class="btn" style="--c:#9966FF" type="submit">🔓 Enter</button></form><p class="err" id="trErr">${esc(TR.err)}</p>
      <p class="muted small">Trainees: this page isn't for you. Head back to the <a href="#/">map</a>.</p></div></div>`;
  }
  function renderTrainer(selId) {
    cur = null;
    if (!SYNC.url) { app.innerHTML = '<div class="placeholder"><div class="trophy">🧑‍🏫</div><h2>No progress sheet connected</h2><p>Set the sheet URL in <code>js/sync-config.js</code> to use the trainer dashboard (see the README).</p></div>'; return; }
    if (!isTrainer()) { app.innerHTML = trainerLogin_screen(); setTimeout(() => { const i = $('#trainerPw'); if (i) i.focus(); }, 30); return; }
    if (!TR.data && !TR.loading && !TR.err) { trainerLoad(); return; }
    const head = `<div class="tr-head"><div><h1>🧑‍🏫 Trainer dashboard</h1><p class="lead">${TR.data ? `Live from the progress sheet · loaded ${esc(new Date(TR.data.at).toLocaleTimeString())}` : 'Loading the progress sheet…'}</p></div>
      <div class="row"><a class="btn sm ghost" href="#/who">👥 Trainee list</a><button class="btn sm" style="--c:#5CB1D6" data-act="trRefresh" ${TR.loading ? 'disabled' : ''}>${TR.loading ? '⏳ Loading…' : '↻ Refresh'}</button>
      <button class="btn sm ghost" data-act="trLock">🔒 Lock trainer mode</button></div></div>
      ${TR.err ? `<p class="err tr-err">${esc(TR.err)}</p>` : ''}`;
    if (!TR.data) { app.innerHTML = `<div class="trainer-page">${head}<div class="placeholder"><div class="trophy">⏳</div></div></div>`; return; }
    const list = TR.data.trainees || [];
    if (selId) {
      const r = list.find((x) => String(x['Trainee ID']) === selId);
      app.innerHTML = `<div class="trainer-page">${head}${r ? trainerDetail(r) : '<div class="empty">That trainee isn\'t in the sheet. <a href="#/trainer">Back to all trainees</a></div>'}</div>`;
      return;
    }
    const col = TR_COLS.find((c) => c.k === TR.sort) || TR_COLS[1];
    const sorted = list.slice().sort((a, b) => { const x = col.v(a); const y = col.v(b); return (x < y ? -1 : x > y ? 1 : 0) * TR.dir; });
    const answers = TR.data.answers || [];
    const toGrade = (a) => /^Submitted/.test(String(a.Status || '')) && !gradeKind(String(a.Grade || ''));
    const toReview = answers.filter(toGrade).length;
    const active = list.filter((r) => daysSince(r['Last update']) <= 7).length;
    const avg = list.length ? Math.round(list.reduce((n, r) => n + Number(r['Overall %'] || 0), 0) / list.length * 100) : 0;
    const cell = (v) => esc(String(v == null || v === '' ? '—' : v));
    const rows = sorted.map((r) => {
      const pct = pctOf(r['Overall %']) || 0; const d = daysSince(r['Last update']);
      const id = encodeURIComponent(String(r['Trainee ID']));
      return `<tr class="tr-row" data-act="trOpen" data-id="${esc(id)}" data-name="${esc(String(r.Name || '').toLowerCase())}" tabindex="0">
        <td><span class="tr-name"><span class="tr-av">${esc(String(r.Avatar || '🙂'))}</span><b>${esc(String(r.Name || '?'))}</b></span></td>
        <td class="${d > 7 ? 'tr-stale' : d > 3 ? 'tr-warn' : ''}" title="${esc(r['Last update'] ? new Date(r['Last update']).toLocaleString() : '')}">${ago(r['Last update'])}</td>
        <td class="p-bar" style="--c:#4C97FF"><div class="bar"><i style="width:${pct}%"></i></div><b>${pct}%</b></td>
        <td>${cell(r.XP)}</td><td>${cell(r['Terms learned'])}</td><td>${cell(r['Quizzes passed'])}</td><td>${cell(r['Mini-games'])}</td><td>${cell(r['Labs done'])}</td>
        <td>${trTests(r) ? `📝 ${trTests(r)}` : '—'}${(() => { const n = answers.filter((a) => String(a['Trainee ID']) === String(r['Trainee ID']) && toGrade(a)).length; return n ? ` <span class="chip grade-chip g-todo">⏳ ${n} to grade</span>` : ''; })()}</td></tr>`;
    }).join('');
    const th = TR_COLS.map((c) => `<th><button class="th-sort ${c.k === TR.sort ? 'on' : ''}" data-act="trSort" data-k="${c.k}">${c.h}${c.k === TR.sort ? (TR.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('');
    app.innerHTML = `<div class="trainer-page">${head}
      <div class="stats five">
        <div class="stat" style="--c:#4C97FF"><b>${list.length}</b><span>trainees</span></div>
        <div class="stat" style="--c:#59C059"><b>${active}</b><span>active this week</span></div>
        <div class="stat" style="--c:#FFAB19"><b>${avg}%</b><span>average progress</span></div>
        <div class="stat" style="--c:#9966FF"><b>${answers.length}</b><span>tests started</span></div>
        <div class="stat" style="--c:#FF6680"><b>${toReview}</b><span>tests to grade</span></div>
      </div>
      ${list.length ? `<div class="row tr-tools"><input class="search" id="trSearch" placeholder="🔎 Filter by name…" autocomplete="off"><span class="muted small">Click a trainee for their chapters and test answers.</span></div>
      <div class="p-table-wrap"><table class="p-table tr-table"><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>`
        : '<div class="empty">No trainees yet. They appear here as soon as they make progress on the site.</div>'}</div>`;
  }
  // Everything one trainee did and didn't do, item by item, built from their full saved progress.
  // f: 'all' | 'done' | 'todo' filters every list.
  function trainerBreakdown(prog, f = 'all') {
    const saved = P; P = prog; // the progress helpers read P
    try {
      const show = (done) => f === 'all' || (f === 'done') === !!done;
      const yes = '<span class="tb-yes" title="Done">✔</span>'; const no = '<span class="tb-no" title="Not yet">○</span>';
      const left = { terms: 0, quizzes: [], games: [], labs: [], tests: [] }; let complete = 0;
      const chapters = course.chapters.map((ch) => {
        const pct = chapterPct(ch);
        if (pct === 100) complete++;
        let terms = 0; let termsAll = 0; let qPass = 0; let qAll = 0;
        const secs = (ch.sections || []).map((sec, si) => {
          const learned = sec.terms.map((_, ti) => !!P.flip[`${ch.id}|${si}|${ti}`]);
          const n = learned.filter(Boolean).length; terms += n; termsAll += sec.terms.length; left.terms += sec.terms.length - n;
          const hasQ = (sec.quiz || []).length; const best = P.quiz[`${ch.id}|${si}`]; const passed = (best || 0) >= 60;
          if (hasQ) { qAll++; if (passed) qPass++; else left.quizzes.push(`${ch.num}. ${sec.title}`); }
          const quiz = !hasQ ? '<span class="muted">no quiz</span>'
            : best == null ? `${no} <span class="muted">quiz not taken</span>`
              : `${passed ? '✅' : '❌'} quiz best <b>${best}%</b>${P.quizFailed[`${ch.id}|${si}`] ? ' <span class="tb-flag">last try failed</span>' : ''}`;
          const secDone = n === sec.terms.length && (!hasQ || passed);
          const quizShown = hasQ && show(passed);
          const chips = sec.terms.map((t, ti) => (show(learned[ti]) ? `<span class="tb-term ${learned[ti] ? 'on' : ''}" dir="auto">${learned[ti] ? '✔ ' : '○ '}${esc(t.t || t.term || '')}</span>` : '')).join('');
          if (f !== 'all' && !chips && !quizShown) return '';
          const label = f === 'todo' ? 'Terms not learned yet' : f === 'done' ? 'Terms learned' : 'Show terms';
          return `<div class="tb-sec"><div class="tb-sec-head"><b dir="auto">${secDone ? yes : no} ${esc(sec.title || `Section ${si + 1}`)}</b>
            <span>📖 ${n}/${sec.terms.length} terms</span><span>${quiz}</span></div>
            ${chips ? `<details class="tb-terms" ${f !== 'all' ? 'open' : ''}><summary>${label}</summary><div class="tb-chips">${chips}</div></details>` : ''}</div>`;
        }).join('');
        const games = (ch.activities || []).map((a, ai) => {
          const key = `${ch.id}|act|${ai}`; const T = GAME_TYPES[a.type] || ['🎮', a.type]; const done = !!P.act[key];
          if (!done) left.games.push(`${ch.num}. ${a.title}`);
          if (!show(done)) return '';
          const extra = a.type === 'blitz' && (P.blitz || {})[key] ? ` <span class="muted">best ${P.blitz[key]}</span>`
            : a.type === 'wordguess' && (P.wg[key] || []).length ? ` <span class="muted">${P.wg[key].length}/${(a.words || []).length} words</span>` : '';
          return `<li>${done ? yes : no} ${T[0]} <span dir="auto">${esc(a.title)}</span>${extra}</li>`;
        }).join('');
        const labs = (ch.labs || []).map((lab, li) => {
          const key = `${ch.id}|${li}`; const done = !!P.lab[key];
          if (!done) left.labs.push(`${ch.num}. ${lab.title}`);
          let items = [];
          if (lab.kind === 'interactive') items = (lab.activities || []).map((a, ai) => [!!P.act[`${ch.id}|lab${li}|${ai}`], esc(a.title)]);
          else if (lab.kind !== 'external') items = (lab.steps || []).map((st, k) => [!!P.checks[`${key}|${k}`], fmt(st)]);
          const sub = items.filter(([d]) => show(d)).map(([d, txt]) => `<li>${d ? yes : no} <span dir="auto">${txt}</span></li>`).join('');
          if (!show(done) && !sub) return '';
          const cnt = lab.kind === 'external' ? 'outside lab' : `${items.filter(([d]) => d).length}/${items.length} ${lab.kind === 'interactive' ? 'missions' : 'steps'}`;
          const what = f === 'todo' ? 'Steps not done yet' : f === 'done' ? 'Steps done' : 'Show steps';
          return `<li>${done ? yes : no} <b dir="auto">${esc(lab.title)}</b> <span class="muted">${cnt}</span>${sub ? `<details class="tb-terms" ${f !== 'all' ? 'open' : ''}><summary>${what}</summary><ul class="tb-list">${sub}</ul></details>` : ''}</li>`;
        }).join('');
        let test = '';
        if (ch.test) {
          const wc = wtCount(ch); const hasW = writtenOf(ch).length || ch.test.locked;
          const testDone = (!hasW || !!wc.submitted) && (!hasTestQs(ch) || (P.test[ch.id] || 0) >= 70);
          if (!testDone) left.tests.push(`${ch.num}. ${ch.title}`);
          if (show(testDone)) {
            const mcq = hasTestQs(ch) ? (P.test[ch.id] != null ? `${P.test[ch.id] >= 70 ? '✅' : '❌'} multiple choice <b>${P.test[ch.id]}%</b>` : `${no} <span class="muted">multiple choice not taken</span>`) : '';
            const wr = hasW ? (wc.submitted ? `${yes} written test submitted ${fmtDate(wc.submitted)} (${wc.done}${wc.total ? '/' + wc.total : ''} answered)` : wc.done ? `${no} written test in progress: ${wc.done}${wc.total ? '/' + wc.total : ''} answered` : `${no} <span class="muted">written test not started</span>`) : '';
            test = [wr, mcq].filter(Boolean).join(' · ') || '<span class="muted">test pending</span>';
          }
        }
        const body = `${secs ? `<h4>📖 Terms & quizzes</h4>${secs}` : ''}${games ? `<h4>🎮 Mini-games</h4><ul class="tb-list">${games}</ul>` : ''}${labs ? `<h4>🧪 Labs</h4><ul class="tb-list">${labs}</ul>` : ''}${test ? `<h4>🏆 Test</h4><p>${test}</p>` : ''}`;
        if (f !== 'all' && !body) return ''; // nothing to list for this filter (e.g. a finished chapter under "Not done")
        return `<details class="tb-ch" style="--c:${esc(ch.color)}" ${f !== 'all' ? 'open' : ''}><summary><span class="tb-ch-title">${pct === 100 ? '⭐' : esc(ch.icon)} ${ch.num}. ${esc(ch.title)}</span>
          <span class="tb-ch-bar"><span class="bar"><i style="width:${pct}%"></i></span><b>${pct}%</b></span>
          <span class="muted small">📖 ${terms}/${termsAll} · ❓ ${qPass}/${qAll} · 🎮 ${(ch.activities || []).filter((_, ai) => P.act[`${ch.id}|act|${ai}`]).length}/${(ch.activities || []).length} · 🧪 ${(ch.labs || []).filter((_, li) => P.lab[`${ch.id}|${li}`]).length}/${(ch.labs || []).length}</span></summary>
          <div class="tb-body">${body}</div></details>`;
      }).join('');
      const list = (arr) => (arr.length ? `<details class="tb-terms"><summary>${arr.length} left</summary><ul class="tb-list tb-left">${arr.map((x) => `<li>${no} <span dir="auto">${esc(x)}</span></li>`).join('')}</ul></details>` : `${yes} all done`);
      const summary = `<div class="tb-summary"><h4>📋 Still to do</h4>
        <div class="tb-sum-grid">
          <div><b>📖 Terms</b>${left.terms ? `<span>${left.terms} not learned yet</span>` : `<span>${yes} all learned</span>`}</div>
          <div><b>❓ Quizzes not passed</b>${list(left.quizzes)}</div>
          <div><b>🎮 Mini-games</b>${list(left.games)}</div>
          <div><b>🧪 Labs</b>${list(left.labs)}</div>
          <div><b>🏆 Tests</b>${list(left.tests)}</div>
        </div><p class="muted small">⭐ ${complete} of ${course.chapters.length} chapters fully complete.</p></div>`;
      return summary + (chapters || `<p class="muted">${f === 'done' ? 'Nothing finished yet.' : 'Nothing left: everything is done! 🎉'}</p>`);
    } finally { P = saved; }
  }
  function trainerDetail(r) {
    const id = String(r['Trainee ID']);
    if (!TR.prog[id]) trainerProgress(id);
    const detail = TR.prog[id];
    const pct = pctOf(r['Overall %']) || 0;
    const chapters = String(r['Progress per chapter'] || '').split('\n').filter(Boolean).map((line) => {
      const m = line.match(/^(.*):\s*(\d+)%\s*$/); const name = m ? m[1] : line; const p = m ? +m[2] : 0;
      const ch = course.chapters.find((c) => name.replace(/^\d+\.\s*/, '') === c.title);
      return `<div class="tr-ch" style="--c:${esc(ch ? ch.color : '#4C97FF')}"><span>${ch ? esc(ch.icon) + ' ' : ''}${esc(name)}</span><div class="bar"><i style="width:${p}%"></i></div><b>${p}%</b></div>`;
    }).join('');
    const extra = Object.keys(r).filter((k) => !T_STD.includes(k) && r[k] !== '' && r[k] != null)
      .map((k) => `<div><span class="muted small">${esc(k)}</span><b>${esc(String(r[k]))}</b></div>`).join('');
    const all = TR.data.answers || [];
    const ans = all.map((a, ai) => ({ a, ai })).filter(({ a }) => String(a['Trainee ID']) === String(r['Trainee ID'])).map(({ a, ai }) => {
      const sub = /^Submitted/.test(String(a.Status || ''));
      const gk = gradeKind(String(a.Grade || ''));
      const dr = TR.draft[ai] || (TR.draft[ai] = { grade: gk, comments: String(a['Trainer comments'] || '') });
      const changedAfter = gk && a['Graded on'] && a['Last update'] && new Date(a['Last update']) > new Date(a['Graded on']);
      const pick = Object.entries(GRADE_UI).map(([k, [ico, label]]) => `<button type="button" class="grade-pick g-${k} ${dr.grade === k ? 'on' : ''}" data-act="trGradePick" data-i="${ai}" data-v="${k}">${ico} ${label}</button>`).join('');
      const dirty = dr.grade !== gk || (dr.grade === 'comments' && dr.comments !== String(a['Trainer comments'] || ''));
      const form = `<div class="grade-box"><b>🧑‍🏫 Grade this test</b><div class="grade-picks">${pick}</div>
        ${dr.grade === 'comments' ? `<textarea class="grade-c" data-grade-c="${ai}" rows="3" placeholder="Your comments for the trainee…" dir="auto">${esc(dr.comments)}</textarea>` : ''}
        <div class="row end">${gk ? `<span class="muted small">Graded ${ago(a['Graded on'])}</span><button class="btn sm ghost" data-act="trGradeClear" data-i="${ai}">Clear grade</button>` : ''}
          <button class="btn sm" style="--c:#59C059" data-act="trGradeSave" data-i="${ai}" ${!dr.grade || !dirty || TR.saving === ai ? 'disabled' : ''}>${TR.saving === ai ? '⏳ Saving…' : gk ? 'Update grade' : 'Save grade'}</button></div></div>`;
      return `<details class="tr-ans" ${sub && !gk ? 'open' : ''}><summary><b>${esc(String(a.Chapter || ''))}</b>
        <span class="chip ${sub ? 'ok' : ''}">${sub ? '✅ ' : '✍️ '}${esc(String(a.Status || ''))}</span>
        ${gk ? `<span class="chip grade-chip g-${gk}">${GRADE_UI[gk][0]} ${GRADE_UI[gk][1]}</span>` : sub ? '<span class="chip grade-chip g-todo">⏳ To grade</span>' : ''}
        ${changedAfter ? '<span class="tb-flag">changed after grading</span>' : ''}
        <span class="muted small">${esc(String(a.Answered || ''))} answered · updated ${ago(a['Last update'])}</span></summary>
        <pre class="tr-pre" dir="auto">${esc(String(a['Questions & answers'] || ''))}</pre>${form}</details>`;
    }).join('');
    return `<div class="row between"><a href="#/trainer" class="btn sm ghost">← All trainees</a><button class="btn sm danger" data-act="trDel" data-id="${esc(String(r['Trainee ID']))}" data-name="${esc(String(r.Name || '?'))}">🗑 Remove trainee</button></div>
      <div class="p-head"><span class="who-av big">${esc(String(r.Avatar || '🙂'))}</span>
        <div><h1>${esc(String(r.Name || '?'))}</h1><p class="lead">${esc(String(r.Level || ''))} · ⭐ ${esc(String(r.XP || 0))} XP · Last active ${ago(r['Last update'])}${r['Last update'] ? ` (${esc(new Date(r['Last update']).toLocaleString())})` : ''}</p></div></div>
      <div class="stats five">
        <div class="stat" style="--c:#4C97FF"><b>${pct}%</b><span>overall</span></div>
        <div class="stat" style="--c:#59C059"><b>${esc(String(r['Terms learned'] || '—'))}</b><span>terms learned</span></div>
        <div class="stat" style="--c:#FFAB19"><b>${esc(String(r['Quizzes passed'] || '—'))}</b><span>quizzes passed</span></div>
        <div class="stat" style="--c:#9966FF"><b>${esc(String(r['Mini-games'] || '—'))}</b><span>mini-games</span></div>
        <div class="stat" style="--c:#FF6680"><b>${esc(String(r['Labs done'] || '—'))}</b><span>labs done</span></div>
      </div>
      ${extra ? `<div class="tr-extra">${extra}</div>` : ''}
      <div class="tr-cols"><section class="tr-box"><h2>📊 Chapters</h2>${chapters || '<p class="muted">No chapter data yet.</p>'}</section>
      <section class="tr-box"><h2>📝 Test answers</h2>${ans || '<p class="muted">No written test answers yet.</p>'}</section></div>
      <section class="tr-box tr-exact"><div class="row between"><h2>🔍 Done and not done</h2>${detail && detail.p ? '<span class="row"><button class="btn sm ghost" data-act="tbOpenAll">Expand all</button><button class="btn sm ghost" data-act="tbCloseAll">Collapse all</button></span>' : ''}</div>
        <div class="row between"><p class="muted small">✔ done · ○ not yet. Click a chapter for its terms, quizzes, mini-games, labs and test.</p>
          <span class="hm-tabs tb-filter">${[['all', 'Everything'], ['todo', '○ Not done'], ['done', '✔ Done']].map(([k, l]) => `<button class="hm-tab ${TR.filter === k ? 'on' : ''}" data-act="tbFilter" data-v="${k}">${l}</button>`).join('')}</span></div>
        ${!detail || detail.loading ? '<p class="muted">⏳ Loading their saved progress…</p>' : detail.err ? `<p class="err">${esc(detail.err)}</p>` : detail.missing ? '<p class="muted">No detailed progress saved yet. It appears after their next visit.</p>' : trainerBreakdown(detail.p, TR.filter)}
      </section>`;
  }

  function renderProgress() {
    cur = null; loadGrades();
    const p = me(); const li = levelInfo();
    let tAll = 0; let tDone = 0; let qAll = 0; let qDone = 0; let lAll = 0; let lDone = 0; let gAll = 0; let gDone = 0;
    const rows = course.chapters.map((ch) => {
      const terms = ch.sections.reduce((m, s) => m + s.terms.length, 0);
      const learned = ch.sections.reduce((m, s, si) => m + s.terms.filter((_, ti) => P.flip[`${ch.id}|${si}|${ti}`]).length, 0);
      const qs = ch.sections.map((s, si) => ({ s, si })).filter(({ s }) => (s.quiz || []).length);
      const qPassed = qs.filter(({ si }) => (P.quiz[`${ch.id}|${si}`] || 0) >= 60).length;
      const labs = ch.labs || []; const labsDone = labs.filter((_, li2) => P.lab[`${ch.id}|${li2}`]).length;
      const games = ch.activities || []; const gamesDone = games.filter((_, ai) => P.act[`${ch.id}|act|${ai}`]).length;
      tAll += terms; tDone += learned; qAll += qs.length; qDone += qPassed; lAll += labs.length; lDone += labsDone; gAll += games.length; gDone += gamesDone;
      const wc = writtenOf(ch).length || (ch.test && ch.test.locked) ? wtCount(ch) : null;
      const mcq = !hasTestQs(ch) ? '' : P.test[ch.id] != null ? `${P.test[ch.id] >= 70 ? '✅' : '❌'} ${P.test[ch.id]}%` : '<span class="muted">MCQ not taken</span>';
      const gr = gradeFor(ch); const gk = gr ? gradeKind(String(gr.grade)) : '';
      const wtxt = !wc ? '' : wc.submitted ? `📝 submitted ${fmtDate(wc.submitted)}${gk ? ` · ${GRADE_UI[gk][0]} ${GRADE_UI[gk][2]}` : ''}` : wc.done ? `✍️ ${wc.done}${wc.total ? '/' + wc.total : ''} answered` : '<span class="muted">not started</span>';
      const test = !ch.test ? '—' : (!wc && !hasTestQs(ch)) ? '<span class="muted">pending</span>' : [wtxt, mcq].filter(Boolean).join(' · ');
      const pct = chapterPct(ch);
      return `<tr style="--c:${esc(ch.color)}">
        <td><a href="#/c/${esc(ch.id)}/0" class="p-ch"><span>${esc(ch.icon)}</span> ${ch.num}. ${esc(ch.title)}</a></td>
        <td class="p-bar"><div class="bar"><i style="width:${pct}%"></i></div><b>${pct}%</b></td>
        <td>${terms ? `${learned}/${terms}` : '—'}</td><td>${qs.length ? `${qPassed}/${qs.length}` : '—'}</td>
        <td>${games.length ? `${gamesDone}/${games.length}` : '—'}</td><td>${labs.length ? `${labsDone}/${labs.length}` : '—'}</td><td>${test}</td></tr>`;
    }).join('');
    app.innerHTML = `<div class="progress-page">
      <div class="p-head"><button type="button" class="who-av big av-edit" data-act="whoAvatar" data-id="${esc(p.id)}" title="Change avatar">${avatar(p)}<span class="av-pen">✏️</span></button>
        <div><h1>${esc(p.name)}</h1><p class="lead">Lv ${li.lvl} · ${esc(li.title)} · ⭐ ${P.xp} XP · Started ${fmtDate(p.created)} · Last active ${fmtDate(p.last)}</p></div>
        <div class="row"><button class="btn sm" style="--c:#59C059" data-act="progExport">⬇ Export my progress</button><button class="btn sm ghost" data-act="progImport">⬆ Import</button><a class="btn sm ghost" href="#/who">🔄 Switch trainee</a></div></div>
      <div class="stats five">
        <div class="stat" style="--c:#4C97FF"><b>${overallPct()}%</b><span>overall</span></div>
        <div class="stat" style="--c:#59C059"><b>${tDone}/${tAll}</b><span>terms learned</span></div>
        <div class="stat" style="--c:#FFAB19"><b>${qDone}/${qAll}</b><span>quizzes passed</span></div>
        <div class="stat" style="--c:#9966FF"><b>${gDone}/${gAll}</b><span>mini-games</span></div>
        <div class="stat" style="--c:#FF6680"><b>${lDone}/${lAll}</b><span>labs done</span></div>
      </div>
      <div class="p-table-wrap"><table class="p-table"><thead><tr><th>Chapter</th><th>Progress</th><th>Terms</th><th>Quizzes</th><th>Games</th><th>Labs</th><th>Test</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint small">${SYNC.url ? '☁️ Your progress is shared with your trainers automatically. ' : ''}Using another computer? Export your progress and import it there.</p>
    </div>`;
  }
  function exportProgress() {
    const p = me();
    const data = { type: 'cloudcore-academy-progress', version: 1, exported: new Date().toISOString(), profile: p, progress: P };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `progress-${p.name.replace(/[^\w֐-׿-]+/g, '_')}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function importProgress(text) {
    const d = JSON.parse(text);
    if (!d || d.type !== 'cloudcore-academy-progress' || !d.profile || !d.progress) throw new Error('This is not a CloudCore Academy progress file.');
    let p = profiles.list.find((x) => x.id === d.profile.id) || profiles.list.find((x) => x.name.toLowerCase() === String(d.profile.name).toLowerCase());
    if (p && !confirm(`Replace the progress of “${p.name}” on this computer with the imported file?`)) return;
    if (!p) { p = { id: d.profile.id || 't' + Date.now().toString(36), name: d.profile.name || 'Imported trainee', created: d.profile.created || Date.now() }; profiles.list.push(p); }
    p.last = d.profile.last || Date.now();
    if (d.profile.avatar) p.avatar = d.profile.avatar;
    store.set(progKey(p.id), Object.assign(emptyProgress(), d.progress));
    selectProfile(p.id); saveP(); syncNow(); toast(`✔ Imported progress for ${p.name}`, 2400);
    location.hash = '#/progress'; rerender();
  }

  // ---------- GLOSSARY ----------
  function renderGlossary() {
    cur = null;
    const total = course.chapters.reduce((n, c) => n + (c.sections || []).reduce((m, s) => m + s.terms.length, 0), 0);
    app.innerHTML = `<div class="glossary">
      <div class="g-head">${MASCOT}<div><h1>📚 Glossary</h1><p class="lead">All ${total} terms in one place. Search anything!</p></div></div>
      <input id="gsearch" class="search" type="search" placeholder="Search terms or explanations… (e.g. LUN, vMotion, DHCP)" autocomplete="off">
      <div class="chips filter" id="gfilter"><button class="chip on" data-ch="">All</button>${course.chapters.filter((c) => (c.sections || []).length).map((c) => `<button class="chip" data-ch="${esc(c.id)}" style="--c:${esc(c.color)}">${esc(c.icon)} ${esc(c.title)}</button>`).join('')}</div>
      <div id="glist" class="g-list"></div></div>`;
    let chFilter = '';
    const draw = () => {
      const q = norm($('#gsearch').value);
      const out = [];
      course.chapters.forEach((c) => {
        if (chFilter && c.id !== chFilter) return;
        (c.sections || []).forEach((s, si) => s.terms.forEach((t, ti) => {
          if (q && !norm(t.t + ' ' + t.d).includes(q)) return;
          out.push(`<a class="g-item ${P.flip[`${c.id}|${si}|${ti}`] ? 'seen' : ''}" style="--c:${esc(c.color)}" href="#/c/${esc(c.id)}/${learnStepIndex(c, si)}">
            <div class="g-top"><b dir="auto">${esc(t.t)}</b><span class="chip">${esc(c.icon)} ${esc(c.title)} · ${esc(s.title)}</span></div>
            <p dir="auto">${fmt(t.d)}</p></a>`);
        }));
      });
      $('#glist').innerHTML = out.length ? out.join('') : '<div class="empty">No terms match. Try another word 🔎</div>';
    };
    $('#gsearch').addEventListener('input', draw);
    $('#gfilter').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ch]'); if (!b) return;
      chFilter = b.dataset.ch; document.querySelectorAll('#gfilter .chip').forEach((x) => x.classList.toggle('on', x === b)); draw();
    });
    draw();
  }

  // ---------- events ----------
  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act; const ch = cur && cur.ch; const k = el.dataset.k;
    const num = (v) => parseInt(v, 10);
    switch (act) {
      // learning
      case 'flip': {
        const base = `${ch.id}|${cur.steps[cur.stepIdx].i}`; const j = num(el.dataset.j);
        const fl = ui.flipped[base] || (ui.flipped[base] = {});
        fl[j] = !fl[j]; el.classList.toggle('flipped', fl[j]);
        if (!P.flip[`${base}|${j}`]) {
          P.flip[`${base}|${j}`] = 1; saveP(); el.classList.add('seen'); addXP(2);
          const sec = ch.sections[cur.steps[cur.stepIdx].i];
          const seen = sec.terms.filter((_, t) => P.flip[`${base}|${t}`]).length;
          const fc = $('#flipCount'); if (fc) fc.textContent = `${seen}/${sec.terms.length} learned`;
          if (seen === sec.terms.length) { setTimeout(() => { confetti(90); toast('🎉 Section complete! Quiz unlocked'); rerender(); }, 650); }
        }
        break;
      }
      case 'flipAll': {
        const i = cur.steps[cur.stepIdx].i; const base = `${ch.id}|${i}`; const sec = ch.sections[i];
        const fl = ui.flipped[base] || (ui.flipped[base] = {});
        const anyFront = sec.terms.some((_, j) => !fl[j]);
        sec.terms.forEach((_, j) => { fl[j] = anyFront; });
        document.querySelectorAll('.card').forEach((c) => c.classList.toggle('flipped', anyFront));
        break;
      }
      // quiz
      case 'answer': answer(k, num(el.dataset.o)); break;
      case 'qNext': quizNext(k); break;
      case 'qRetry': delete ui.runs[k]; rerender(); break;
      // labs
      case 'check': {
        const ck = `${k}|${el.dataset.s}`; if (P.checks[ck]) delete P.checks[ck]; else { P.checks[ck] = 1; beep(true); }
        saveP(); rerender(); break;
      }
      case 'labDone': {
        if (P.lab[k]) delete P.lab[k];
        else { P.lab[k] = 1; confetti(140); toast('🏁 Lab complete! Amazing work', 2400); if (!P.labxp[k]) { P.labxp[k] = 1; addXP(50); } }
        saveP(); rerender(); break;
      }
      // activities
      case 'actReset': delete ui.act[k]; ui.focusTerm = null; rerender(); break;
      case 'sortSel': { const s = ui.act[k]; const i = num(el.dataset.i); s.sel = s.sel === i ? null : i; rerender(); break; }
      case 'sortDrop': { const s = ui.act[k]; if (s && s.sel != null) sortPlace(k, s.sel, num(el.dataset.b)); break; }
      case 'sortBack': { e.stopPropagation(); const s = ui.act[k]; delete s.placed[num(el.dataset.i)]; s.checked = false; rerender(); break; }
      case 'sortCheck': {
        const s = ui.act[k]; const a = ui.meta[k].a; s.checked = true;
        const wrong = a.items.filter((it, i) => s.placed[i] !== it.b).length;
        if (!wrong) completeAct(k); else { beep(false); toast(`${wrong} misplaced (in red). Click them to take them back.`, 2400); rerender(); }
        break;
      }
      case 'pickToggle': { const s = ui.act[k]; const i = num(el.dataset.i); s.sel[i] = !s.sel[i]; s.checked = false; rerender(); break; }
      case 'pickCheck': {
        const s = ui.act[k]; const a = ui.meta[k].a; s.checked = true;
        const ok = a.items.every((it, i) => !!s.sel[i] === !!it.ok);
        if (ok) completeAct(k); else { beep(false); toast('Not quite. Check the colors!', 2000); rerender(); }
        break;
      }
      case 'mL': { const s = ui.act[k]; const i = num(el.dataset.i); s.sel = s.sel === i ? null : i; s.bad = null; rerender(); break; }
      case 'mR': {
        const s = ui.act[k]; const a = ui.meta[k].a; const i = num(el.dataset.i);
        if (s.sel == null) { toast('Pick an item on the left first 👈'); break; }
        if (i === s.sel) { s.done[i] = 1; s.sel = null; s.bad = null; beep(true); if (Object.keys(s.done).length === a.pairs.length) { completeAct(k); break; } }
        else { s.miss++; s.bad = i; beep(false); }
        rerender(); break;
      }
      case 'memFlip': {
        const s = ui.act[k]; const a = ui.meta[k].a; const ci = num(el.dataset.c); const c = s.cards[ci];
        if (s.lock || s.got[c.p] || s.open.includes(ci)) break;
        s.open.push(ci);
        if (s.open.length === 2) {
          s.moves++;
          const [c1, c2] = s.open.map((x) => s.cards[x]);
          if (c1.p === c2.p) { s.got[c1.p] = 1; s.open = []; beep(true); if (Object.keys(s.got).length === a.pairs.length) { completeAct(k); break; } }
          else { s.lock = true; setTimeout(() => { s.open = []; s.lock = false; rerender(); }, 950); }
        }
        rerender(); break;
      }
      case 'tfAns': {
        const s = ui.act[k]; const it = ui.meta[k].a.items[s.order[s.i]]; const ok = (el.dataset.v === '1') === !!it.ok;
        if (ok) s.score++; else s.lives--; s.fb = { ok }; beep(ok); rerender(); break;
      }
      case 'tfNext': {
        const s = ui.act[k]; const a = ui.meta[k].a; s.fb = null;
        if (s.lives <= 0) s.over = true;
        else if (s.i + 1 >= a.items.length) { s.won = true; completeAct(k); break; }
        else s.i++;
        rerender(); break;
      }
      case 'fillCheck': { const inp = el.closest('.activity').querySelector('.fill-in'); if (inp) fillSubmit(k, inp.value); break; }
      case 'snCheck': snCheck(k); break;
      case 'snReveal': { const s = ui.act[k]; SN_FIELDS.forEach(([f]) => { s.vals[f] = s.r[f]; }); s.res = null; s.revealed = true; rerender(); break; }
      case 'snNext': { const s = ui.act[k]; Object.assign(s, { r: genSubnet(), vals: {}, res: null, tries: 0, revealed: false }); rerender(); break; }
      case 'chBit': { const s = ui.act[k]; s.bits ^= (1 << num(el.dataset.b)); s.bad = false; rerender(); break; }
      case 'chCheck': chCheck(k); break;
      case 'blitzStart': {
        const s = ui.act[k]; stopBlitz();
        Object.assign(s, { phase: 'play', score: 0, wrong: 0, end: Date.now() + 60000, q: blitzQ(blitzPool(ui.meta[k].ch)), flash: null });
        ui.blitzTimer = setInterval(() => blitzTick(k), 250); rerender(); break;
      }
      case 'blitzAns': {
        const s = ui.act[k]; if (s.phase !== 'play') break; const pool = blitzPool(ui.meta[k].ch);
        if (num(el.dataset.o) === s.q.ai) { s.score++; s.flash = 'ok'; beep(true); } else { s.wrong++; s.flash = 'bad'; beep(false); toast(`It was: ${pool[s.q.ai].t}`, 1400); }
        s.q = blitzQ(pool); rerender(); break;
      }
      case 'cnTile': {
        const s = ui.act[k]; const i = num(el.dataset.i);
        if (s.sel.includes(i)) s.sel = s.sel.filter((x) => x !== i); else if (s.sel.length < 4) s.sel.push(i);
        rerender(); break;
      }
      case 'cnShuffle': ui.act[k].order = shuffle(ui.act[k].order); rerender(); break;
      case 'cnClear': ui.act[k].sel = []; rerender(); break;
      case 'cnSubmit': cnSubmit(k); break;
      case 'wdKey': el.blur(); wdKey(k, el.dataset.key); break;
      case 'wdHint': ui.act[k].hint = true; rerender(); break;
      case 'wdNext': { const s = ui.act[k]; Object.assign(s, wdNew(ui.meta[k].a, k, s.wi)); rerender(); break; }
      case 'wdRestart': P.wg[k] = []; saveP(); ui.act[k] = wdNew(ui.meta[k].a, k, -1); rerender(); break;
      case 'ppGuess': { const inp = el.closest('.activity').querySelector('.pp-in'); if (inp) ppGuess(k, inp.value); break; }
      case 'ppNext': { const s = ui.act[k]; s.p++; s.shown = 1; s.wrong = []; s.state = 'play'; if (s.p >= ui.meta[k].a.puzzles.length) { completeAct(k); break; } ui.focusTerm = k; rerender(); break; }
      case 'ordAdd': { const s = ui.act[k]; s.seq.push(num(el.dataset.i)); s.checked = false; rerender(); break; }
      case 'ordBack': { const s = ui.act[k]; s.seq.splice(num(el.dataset.p), 1); s.checked = false; rerender(); break; }
      case 'ordCheck': {
        const s = ui.act[k]; s.checked = true;
        const wrong = s.seq.filter((i, pos) => i !== pos).length;
        if (!wrong) completeAct(k); else { beep(false); toast(`${wrong} step${wrong > 1 ? 's are' : ' is'} out of place (in red). Click to take them back.`, 2600); rerender(); }
        break;
      }
      case 'termFocus': { const inp = el.querySelector('.term-in'); if (inp && e.target.tagName !== 'INPUT') inp.focus(); break; }
      case 'termHint': {
        const s = ui.act[k]; const a = ui.meta[k].a;
        s.tries.push({ h: `💡 One possible answer: <code>${esc(a.tasks[s.i].answers[0])}</code>`, c: 'hint' }); ui.focusTerm = k; rerender(); break;
      }
      case 'raidLevel': {
        const s = ui.act[k]; s.level = el.dataset.v; s.failed = [];
        s.n = Math.max(s.n, RAID_MIN[s.level]); if (s.level === '10' && s.n % 2) s.n++; if (s.level === '1') s.n = 2;
        rerender(); break;
      }
      case 'raidN': {
        const s = ui.act[k]; const step = s.level === '10' ? 2 : 1; s.failed = [];
        s.n = Math.min(8, Math.max(RAID_MIN[s.level], s.n + num(el.dataset.d) * step)); rerender(); break;
      }
      case 'raidFail': { const s = ui.act[k]; const d = num(el.dataset.d); s.failed = s.failed.includes(d) ? s.failed.filter((x) => x !== d) : s.failed.concat(d); beep(raidAlive(s.level, s.n, s.failed)); rerender(); break; }
      case 'raidHeal': ui.act[k].failed = []; rerender(); break;
      case 'raidCheck': {
        const s = ui.act[k]; const a = ui.meta[k].a; const c = a.challenges[s.c];
        if (s.level === String(c.level) && s.n === c.disks) {
          s.c++; beep(true); confetti(60); toast('✔ Challenge solved!');
          if (s.c >= a.challenges.length) completeAct(k); else rerender();
        } else {
          const calc = raidCalc(s.level, s.n, a.diskTB || 2); beep(false);
          toast(`Not yet: RAID ${s.level} with ${s.n} disks = ${calc.usable} TB usable, survives ${calc.tol}. Re-read the goal!`, 3600);
        }
        break;
      }
      // trainees
      case 'whoPick': {
        const id = el.dataset.id; const r = ROSTER.list && ROSTER.list.find((x) => x.id === id);
        if (!profiles.list.some((x) => x.id === id)) { if (!r) break; profiles.list.push({ id, name: r.name, avatar: r.avatar || undefined, created: Date.now(), last: Date.now() }); }
        selectProfile(id); location.hash = '#/'; rerender(); pullOrPush(id); break;
      }
      case 'wtSubmit': {
        const c = course.chapters.find((x) => x.id === k); const cnt = wtCount(c);
        if (cnt.done < cnt.total && !confirm(`You answered ${cnt.done} of ${cnt.total}. Submit anyway?`)) break;
        const W = wtState(c); const first = !W.submitted; W.submitted = Date.now(); saveP();
        if (first) { addXP(100); confetti(150); }
        syncNow();
        toast(SYNC.url ? '📝 Test submitted! Your trainers can see your answers.' : '📝 Test submitted! Send your answers to your trainer.', 3000); rerender(); break;
      }
      case 'wtDownload': {
        const c = course.chapters.find((x) => x.id === k); const p = me();
        const url = URL.createObjectURL(new Blob([writtenText(c)], { type: 'text/plain;charset=utf-8' }));
        const a = document.createElement('a'); a.href = url; a.download = `test-${c.id}-${(p ? p.name : 'trainee').replace(/[^\w\u0590-\u05FF-]+/g, '_')}.txt`;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); break;
      }
      case 'arcType': ui.arcade.type = el.dataset.v; rerender(); break;
      case 'arcStatus': ui.arcade.status = el.dataset.v; rerender(); break;
      case 'whoAvatar': openAvatarPicker(el.dataset.id); break;
      case 'whoRename': {
        const p = profiles.list.find((x) => x.id === el.dataset.id);
        const name = prompt('New name:', p.name); if (name && name.trim()) { p.name = name.trim(); saveProfiles(); pushProfile(p); renderTopbar(); rerender(); }
        break;
      }
      case 'whoDel': {
        if (SYNC.url) { removeTrainee(el.dataset.id, el.dataset.name).then((ok) => { if (ok) rerender(); }); break; }
        const p = profiles.list.find((x) => x.id === el.dataset.id);
        if (!confirm(`Delete trainee “${p.name}” and ALL their progress on this computer? This cannot be undone.`)) break;
        profiles.list = profiles.list.filter((x) => x !== p); store.del(progKey(p.id));
        if (profiles.current === p.id) { profiles.current = null; P = emptyProgress(); resetUi(); }
        saveProfiles(); renderTopbar(); rerender(); break;
      }
      case 'progExport': exportProgress(); toast('⬇ Progress file downloaded'); break;
      case 'trRefresh': trainerLoad(); break;
      case 'trGradePick': { const d = TR.draft[el.dataset.i]; if (d) { d.grade = el.dataset.v; rerender(); const t = app.querySelector(`[data-grade-c="${el.dataset.i}"]`); if (t && d.grade === 'comments') t.focus(); } break; }
      case 'trGradeSave': case 'trGradeClear': {
        const i = Number(el.dataset.i); const a = TR.data.answers[i]; const d = TR.draft[i]; if (!a || !d) break;
        const clear = act === 'trGradeClear';
        if (!clear && d.grade === 'comments' && !d.comments.trim()) { toast('✍️ Write your comments first', 2200); break; }
        if (clear && !confirm('Clear the grade for this test?')) break;
        TR.saving = i; rerender();
        api({ action: 'grade', password: trainerPw, id: String(a['Trainee ID']), chapter: String(a.Chapter), grade: clear ? 'clear' : d.grade, comments: d.comments })
          .then((res) => {
            const g = clear ? '' : { yes: '✅ Yes', no: '❌ No', comments: '💬 Yes, with comments' }[d.grade];
            a.Grade = g; a['Trainer comments'] = !clear && d.grade === 'comments' ? d.comments.trim() : ''; a['Graded on'] = clear ? '' : res.at;
            if (clear) d.grade = '';
            toast(clear ? 'Grade cleared' : '✔ Grade saved. The trainee sees it on their test page.', 2600);
          })
          .catch((e) => toast('❌ ' + (TR_ERR[e.message] || (e.message === 'bad grade' || e.message === 'not found' ? "Couldn't save: the sheet's script may be out of date, or the test row was removed." : `Couldn't save the grade (${e.message}).`)), 4000))
          .finally(() => { TR.saving = null; rerender(); });
        break;
      }
      case 'hmStart': hmStart(el.dataset.v); break;
      case 'hmMenu': HM = null; rerender(); break;
      case 'hmView': hmView = el.dataset.v; loadBoard(hmView); rerender(); break;
      case 'hmNext': hmNext(); break;
      case 'hmQuit': hmQuit(); break;
      case 'hmKey': el.blur(); hmGuess(el.dataset.key); break;
      case 'hmHint': hmUseHint(); break;
      case 'hmBoard': loadBoard(hmView, true); break;
      case 'hmRename': {
        const g = hmGuest(); const name = prompt('Your name for the leaderboard:', g ? g.name : '');
        if (name && name.trim()) { hmSetGuest(name.trim().slice(0, 30)); Object.keys(HM_MODES).forEach((m) => hmSubmit(m).then(() => loadBoard(m, true))); rerender(); }
        break;
      }
      case 'hmDel': {
        const mode = hmView;
        if (!confirm(`Remove “${el.dataset.name}” from the ${HM_MODES[mode][1]} leaderboard?`)) break;
        api({ action: 'hm_delete', mode, password: trainerPw, id: el.dataset.id })
          .then(() => { const B = BOARDS[mode]; if (B.list) B.list = B.list.filter((r) => r.id !== el.dataset.id); toast('🗑 Removed from the leaderboard'); rerender(); })
          .catch((e) => toast('❌ ' + (TR_ERR[e.message] || `Couldn't remove it (${e.message}).`), 3500));
        break;
      }
      case 'tbFilter': TR.filter = el.dataset.v; rerender(); break;
      case 'tbOpenAll': case 'tbCloseAll': app.querySelectorAll('.tb-ch').forEach((d) => { d.open = act === 'tbOpenAll'; }); break;
      case 'trLock': trainerLogout(); location.hash = '#/'; break;
      case 'trSort': if (TR.sort === k) TR.dir = -TR.dir; else { TR.sort = k; TR.dir = k === 'name' ? 1 : -1; } rerender(); break;
      case 'trOpen': location.hash = '#/trainer/' + el.dataset.id; break;
      case 'trDel': removeTrainee(el.dataset.id, el.dataset.name).then((ok) => { if (ok) location.hash = '#/trainer'; }); break;
      case 'progImport': $('#progFile').click(); break;
      default: if (editMode) editAction(act, el);
    }
  });
  app.addEventListener('submit', (e) => {
    if (e.target.id === 'hmNameForm') {
      e.preventDefault(); const name = $('#hmName').value.trim().slice(0, 30); if (!name) return;
      hmSetGuest(name); rerender(); return;
    }
    if (e.target.id === 'trainerForm') {
      e.preventDefault();
      const pw = $('#trainerPw').value; const err = $('#trErr'); const btn = e.target.querySelector('button');
      if (!pw) return;
      btn.disabled = true; btn.textContent = '⏳ Checking…'; err.textContent = '';
      trainerFetch(pw).then((d) => { trainerLogin(pw, d); toast('🧑‍🏫 Welcome, trainer!', 2000); rerender(); })
        .catch((ex) => { btn.disabled = false; btn.textContent = '🔓 Enter'; err.textContent = trErr(ex); beep(false); $('#trainerPw').select(); });
      return;
    }
    if (e.target.id !== 'unlockForm') return;
    e.preventDefault();
    const pw = $('#testPw').value; const err = $('#pwErr'); const btn = e.target.querySelector('button');
    if (!pw) return;
    btn.disabled = true; btn.textContent = '⏳ Checking…'; err.textContent = '';
    unlockTests(pw).then(() => { toast('🔓 Tests unlocked. Good luck!', 2200); confetti(60); rerender(); })
      .catch(() => { btn.disabled = false; btn.textContent = '🔓 Unlock'; err.textContent = '❌ Wrong password. Try again.'; beep(false); $('#testPw').select(); });
  });
  app.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const t = e.target; const k = t.dataset.k;
    if (t.classList.contains('tr-row')) { location.hash = '#/trainer/' + t.dataset.id; return; }
    if (t.classList.contains('term-in')) { e.preventDefault(); termSubmit(k, t.value); }
    else if (t.classList.contains('fill-in')) { e.preventDefault(); fillSubmit(k, t.value); }
    else if (t.classList.contains('pp-in')) { e.preventDefault(); ppGuess(k, t.value); }
    else if (t.classList.contains('ch-in')) { e.preventDefault(); chCheck(k); }
    else if (t.classList.contains('sn-in')) { e.preventDefault(); snCheck(k); }
  });
  // game inputs keep their values across re-renders; written-test answers autosave
  let wtTimer;
  app.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.gradeC != null) {
      const d = TR.draft[t.dataset.gradeC]; if (d) d.comments = t.value;
      const b = app.querySelector(`[data-act="trGradeSave"][data-i="${t.dataset.gradeC}"]`); if (b) b.disabled = !t.value.trim();
      return;
    }
    if (t.id === 'trSearch') {
      const q = t.value.trim().toLowerCase();
      app.querySelectorAll('.tr-row').forEach((row) => { row.hidden = !!q && !row.dataset.name.includes(q); });
      return;
    }
    if (t.dataset.wt) {
      const [chId, i, k] = t.dataset.wt.split('|'); const c = course.chapters.find((x) => x.id === chId); if (!c || !me()) return;
      wtState(c).answers[`${i}|${k}`] = t.value; clearTimeout(wtTimer); wtTimer = setTimeout(saveP, 400);
      const cnt = wtCount(c); const el = $('#wtCount'); if (el) el.textContent = `✍️ ${cnt.done}/${cnt.total} answered`;
      return;
    }
    if (t.dataset.sv && t.dataset.k && ui.act[t.dataset.k]) { ui.act[t.dataset.k].vals[t.dataset.sv] = t.value; }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.target instanceof Element && e.target.matches('input, textarea, select')) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (app.querySelector('[data-hangman]')) {
      if (/^[a-z]$/i.test(e.key)) { e.preventDefault(); hmGuess(e.key.toUpperCase()); return; }
      if (e.key === 'Enter' && (!HM || HM.state !== 'play')) { e.preventDefault(); hmNext(); return; }
    }
    const wd = app.querySelector('[data-wordguess]');
    if (wd) {
      const c = e.key === 'Enter' ? '↵' : e.key === 'Backspace' ? '⌫' : e.key.length === 1 ? e.key.toUpperCase() : '';
      if (c && /^[A-Z↵⌫]$/.test(c)) { e.preventDefault(); wdKey(wd.dataset.wordguess, c); return; }
    }
    const q = app.querySelector('[data-quiz]'); if (!q) return;
    const key = q.dataset.quiz;
    if (/^[1-9]$/.test(e.key)) { const b = q.querySelectorAll('.opt')[Number(e.key) - 1]; if (b && !b.disabled) answer(key, Number(b.dataset.o)); }
    else if (e.key === 'Enter') { const n = q.querySelector('[data-act="qNext"]'); if (n) quizNext(key); }
  });
  // drag & drop for sort games
  app.addEventListener('dragstart', (e) => { const el = e.target.closest('[draggable][data-k]'); if (el) e.dataTransfer.setData('text/plain', el.dataset.k + '§' + el.dataset.i); });
  app.addEventListener('dragover', (e) => { const b = e.target.closest('[data-drop]'); if (b) { e.preventDefault(); b.classList.add('over'); } });
  app.addEventListener('dragleave', (e) => { const b = e.target.closest('[data-drop]'); if (b) b.classList.remove('over'); });
  app.addEventListener('drop', (e) => {
    const b = e.target.closest('[data-drop]'); if (!b) return; e.preventDefault();
    const [k, i] = (e.dataTransfer.getData('text/plain') || '').split('§');
    if (k === b.dataset.k) sortPlace(k, parseInt(i, 10), parseInt(b.dataset.b, 10));
  });

  // ---------- EDIT MODE ----------
  app.addEventListener('input', (e) => {
    const el = e.target; if (!editMode || !cur) return;
    if (el.dataset.bind != null) { setPath(cur.ch, el.dataset.bind, el.value); saveCourse(); }
    else if (el.dataset.bindlines != null) { setPath(cur.ch, el.dataset.bindlines, el.value.split('\n').map((s) => s.trim()).filter(Boolean)); saveCourse(); }
  });
  app.addEventListener('change', (e) => {
    const el = e.target; if (!editMode || !cur) return;
    if (el.dataset.bindnum != null) { setPath(cur.ch, el.dataset.bindnum, Number(el.value)); saveCourseNow(); rerender(); }
    else if (el.dataset.bindbool != null) { setPath(cur.ch, el.dataset.bindbool, el.checked); saveCourseNow(); }
    else if (el.dataset.rerender || el.type === 'color') { saveCourseNow(); rerender(); }
  });
  function goStep(ch, pred) {
    const idx = stepsOf(ch).findIndex(pred);
    const h = `#/c/${ch.id}/${Math.max(0, idx)}`;
    if (location.hash === h) rerender(); else location.hash = h;
  }
  function editAction(act, el) {
    const ch = cur && cur.ch; const i = parseInt(el.dataset.i, 10); const j = parseInt(el.dataset.j, 10);
    const p = el.dataset.p; const k = parseInt(el.dataset.k, 10); const n = parseInt(el.dataset.n, 10);
    const swap = (arr, a, b) => { if (b < 0 || b >= arr.length) return; [arr[a], arr[b]] = [arr[b], arr[a]]; };
    switch (act) {
      case 'chAdd': {
        const id = 'chapter-' + Date.now().toString(36);
        course.chapters.push({ id, num: 0, title: 'New chapter', he: '', duration: '', mode: 'Theory', icon: '⭐', color: '#4C97FF', intro: '', sections: [{ title: 'New section', terms: [{ t: 'New term', d: 'Explanation…' }], quiz: [] }], activities: [], labs: [], test: { url: '', questions: [] } });
        renumber(); saveCourseNow(); location.hash = `#/c/${id}/0`; return;
      }
      case 'chDel':
        if (!confirm(`Delete the whole chapter “${ch.title}”? (You can undo with “Discard my edits”.)`)) return;
        course.chapters.splice(course.chapters.indexOf(ch), 1); renumber(); saveCourseNow(); location.hash = '#/'; return;
      case 'chMove': { const a = course.chapters.indexOf(ch); swap(course.chapters, a, a + parseInt(el.dataset.d, 10)); renumber(); saveCourseNow(); rerender(); return; }
      case 'chJson': return openJson('Chapter JSON', ch, (v) => { if (!v || !Array.isArray(v.sections)) throw new Error('A chapter needs a "sections" array.'); Object.keys(ch).forEach((key) => delete ch[key]); Object.assign(ch, v); });
      case 'secAdd': ch.sections.splice(i + 1, 0, { title: 'New section', terms: [{ t: 'New term', d: 'Explanation…' }], quiz: [] }); saveCourseNow(); return goStep(ch, (s) => s.type === 'learn' && s.i === i + 1);
      case 'secUp': if (i > 0) { swap(ch.sections, i, i - 1); saveCourseNow(); return goStep(ch, (s) => s.type === 'learn' && s.i === i - 1); } return;
      case 'secDel':
        if (!confirm(`Delete section “${ch.sections[i].title}” with all its terms and questions?`)) return;
        ch.sections.splice(i, 1); saveCourseNow(); return goStep(ch, (s) => s.type === 'learn' && s.i === Math.max(0, i - 1));
      case 'termAdd': ch.sections[i].terms.push({ t: '', d: '' }); saveCourseNow(); rerender(); { const ins = app.querySelectorAll('.edit-term input'); if (ins.length) ins[ins.length - 1].focus(); } return;
      case 'termDel': ch.sections[i].terms.splice(j, 1); saveCourseNow(); rerender(); return;
      case 'termUp': swap(ch.sections[i].terms, j, j - 1); saveCourseNow(); rerender(); return;
      case 'qAdd': { if (p === 'test.questions' && !ch.test) ch.test = { url: '', questions: [] }; if (!getPath(ch, p)) setPath(ch, p, []); getPath(ch, p).push({ q: '', o: ['', '', '', ''], a: 0, e: '' }); saveCourseNow(); rerender(); return; }
      case 'qDel': getPath(ch, p).splice(k, 1); saveCourseNow(); rerender(); return;
      case 'optAdd': getPath(ch, p)[k].o.push(''); saveCourseNow(); rerender(); return;
      case 'optDel': { const q = getPath(ch, p)[k]; if (q.o.length <= 2) { toast('A question needs at least 2 options'); return; } q.o.splice(n, 1); if (q.a >= q.o.length) q.a = 0; else if (q.a > n) q.a--; saveCourseNow(); rerender(); return; }
      case 'labAdd': ch.labs = ch.labs || []; ch.labs.push({ title: 'New lab', kind: 'internal', desc: '', steps: [] }); saveCourseNow(); return goStep(ch, (s) => s.type === 'lab' && s.i === ch.labs.length - 1);
      case 'labDel': if (!confirm(`Delete lab “${ch.labs[i].title}”?`)) return; ch.labs.splice(i, 1); saveCourseNow(); rerender(); return;
      case 'actDel': if (!confirm('Delete this mini-game?')) return; ch.activities.splice(i, 1); saveCourseNow(); rerender(); return;
      case 'wqAdd': { if (!ch.test) ch.test = { url: '', questions: [] }; (ch.test.written || (ch.test.written = [])).push({ q: '' }); saveCourseNow(); rerender(); return; }
      case 'wqDel': if (!confirm('Delete this written question?')) return; ch.test.written.splice(i, 1); saveCourseNow(); rerender(); return;
      case 'wqUp': swap(ch.test.written, i, i - 1); saveCourseNow(); rerender(); return;
      case 'testToggle':
        if (ch.test) { if (hasTestQs(ch) && !confirm('Remove the chapter test and its questions?')) return; ch.test = null; }
        else ch.test = { url: '', questions: [] };
        saveCourseNow(); rerender(); return;
      default:
    }
  }

  // modal
  function openModal(html) { const m = $('#modal'); m.innerHTML = `<div class="modal-card">${html}</div>`; m.hidden = false; return m; }
  function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });
  function openAvatarPicker(id) {
    const p = profiles.list.find((x) => x.id === id); if (!p) return;
    const m = openModal(`<h2>🎨 Pick an avatar for ${esc(p.name)}</h2>
      <div class="av-grid">${AVATAR_CHOICES.map((a) => `<button type="button" class="av-choice ${avatar(p) === a ? 'on' : ''}" data-av="${a}" aria-label="Avatar ${a}">${a}</button>`).join('')}</div>
      <div class="row end">${p.avatar ? '<button class="btn ghost" data-av="">↺ Back to automatic</button>' : ''}<button class="btn ghost" data-close>Cancel</button></div>`);
    m.querySelectorAll('[data-av]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.av) p.avatar = b.dataset.av; else delete p.avatar;
      saveProfiles(); pushProfile(p); closeModal(); renderTopbar(); rerender(); toast(`${avatar(p)} Looking good, ${p.name}!`);
    }));
  }
  function openJson(title, obj, apply) {
    const m = openModal(`<h2>{ } ${esc(title)}</h2><p class="hint">Advanced: edit the raw data. Keep the JSON valid (double quotes, no trailing commas).</p>
      <textarea id="jsonText" spellcheck="false">${esc(JSON.stringify(obj, null, 2))}</textarea><p id="jsonErr" class="err"></p>
      <div class="row end"><button class="btn ghost" data-close>Cancel</button><button class="btn" style="--c:#59C059" id="jsonApply">Apply</button></div>`);
    m.querySelector('#jsonApply').addEventListener('click', () => {
      try { apply(JSON.parse(m.querySelector('#jsonText').value)); renumber(); saveCourseNow(); closeModal(); ui.runs = {}; ui.act = {}; rerender(); toast('✔ Applied'); }
      catch (err) { m.querySelector('#jsonErr').textContent = '⚠️ ' + err.message; }
    });
  }
  function parseCourseText(text) {
    const a = text.indexOf('{'); const b = text.lastIndexOf('}');
    try { return JSON.parse(text.slice(a, b + 1)); } catch (e) { /* not plain JSON: evaluate the user's own content.js */ }
    // eslint-disable-next-line no-new-func
    return new Function('const window = {};\n' + text + '\n;return window.COURSE;')();
  }
  const SCHEMA_DOC = `/*
 * CloudCore Trainee Academy - course content
 * ------------------------------------------
 * Everything the site shows lives in this one file.
 * Easiest way to edit: open the site, turn on "Edit mode", change things,
 * then click "Export content.js" and replace this file in the repo.
 *
 * Shape:
 *   chapter  = { id, num, title, he, duration, mode, icon, color, intro,
 *                sections[], activities[], labs[], test }
 *   section  = { title, he?, terms: [{ t, d }], quiz: [{ q, o: [..], a, e }] }
 *              t = term, d = definition, q = question, o = options,
 *              a = index of the correct option (0-based), e = explanation
 *   lab      = { title, he?, kind: "internal" | "external" | "interactive" | "checklist",
 *                url?, desc, steps?: [..], activities?: [..] }
 *   test     = { url, questions: [ same as quiz ] }  -> empty = placeholder
 *   activity = { type: "sort" | "pick" | "terminal" | "raid", ... }
 */
`;
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- global controls ----------
  function toggleEdit() {
    if (!editMode && !canEdit()) { location.hash = '#/trainer'; return; }
    const d = cur && cur.steps[cur.stepIdx];
    editMode = !editMode; document.body.classList.toggle('editing', editMode);
    ui.runs = {}; renderTopbar(); updateEditBar();
    if (cur && d) {
      const idx = stepsOf(cur.ch).findIndex((s) => s.type === d.type && s.i === d.i);
      const h = `#/c/${cur.ch.id}/${Math.max(0, idx)}`;
      if (location.hash !== h) { location.hash = h; return; }
    }
    rerender();
  }
  $('#editBtn').addEventListener('click', toggleEdit);
  $('#trainerBtn').addEventListener('click', () => { location.hash = '#/trainer'; });
  $('#exitEdit').addEventListener('click', toggleEdit);
  $('#soundBtn').addEventListener('click', () => { P.sound = !P.sound; saveP(); renderTopbar(); beep(true); });
  $('#exportBtn').addEventListener('click', () => {
    sealedCourse().then((c) => {
      download('content.js', SCHEMA_DOC + 'window.COURSE = ' + JSON.stringify(c, null, 2) + ';\n');
      toast('⬇ content.js downloaded (tests encrypted). Replace js/content.js in the repo to publish.', 3500);
    }).catch((err) => { if (err.message !== 'cancelled') alert('Export failed: wrong test password?'); });
  });
  $('#importBtn').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then((t) => {
      const c = parseCourseText(t);
      if (!c || !Array.isArray(c.chapters)) throw new Error('No chapters found in that file.');
      course = c; saveCourseNow(); ui.runs = {}; ui.act = {}; location.hash = '#/'; rerender(); toast('✔ Imported');
    }).catch((err) => alert('Import failed: ' + err.message));
    e.target.value = '';
  });
  $('#jsonBtn').addEventListener('click', () => openJson('Whole course JSON', course, (v) => { if (!v || !Array.isArray(v.chapters)) throw new Error('The course needs a "chapters" array.'); course = v; }));
  $('#discardBtn').addEventListener('click', () => {
    if (!confirm('Discard ALL your local edits and go back to the published content?')) return;
    store.del(KEY_EDITS); hasEdits = false; course = clone(window.COURSE); ui.runs = {}; ui.act = {}; updateEditBar(); location.hash = '#/'; rerender();
  });
  $('#whoBtn').addEventListener('click', () => { location.hash = '#/who'; });

  // light / dark: follows the system until the visitor picks; picking the system's own theme goes back to "follow system"
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light')) === 'dark';
  function renderThemeBtn() {
    const b = $('#themeBtn'); const dark = isDark();
    b.textContent = dark ? '☀️' : '🌙';
    b.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    b.setAttribute('aria-label', b.title);
  }
  $('#themeBtn').addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    if (next === (systemDark.matches ? 'dark' : 'light')) { delete document.documentElement.dataset.theme; try { localStorage.removeItem('cca_theme'); } catch (e) { /* storage unavailable */ } }
    else { document.documentElement.dataset.theme = next; try { localStorage.setItem('cca_theme', next); } catch (e) { /* storage unavailable */ } }
    renderThemeBtn(); requestAnimationFrame(drawPath);
  });
  systemDark.addEventListener('change', renderThemeBtn);
  renderThemeBtn();

  // ---------- font & text size (saved per browser, like the theme) ----------
  const FONTS = [
    { id: '', name: 'CloudCore', note: 'The default: round and friendly', head: '"Fredoka", "Rubik", sans-serif', body: '"Rubik", sans-serif' },
    { id: 'readable', name: 'Hyperlegible', note: 'Made for low vision: very clear letters', stack: '"Atkinson Hyperlegible", "Rubik", sans-serif' },
    { id: 'lexend', name: 'Lexend', note: 'Wide and calm: easier for many readers, incl. dyslexia', stack: '"Lexend", "Rubik", sans-serif' },
    { id: 'system', name: 'System', note: "Your computer's own font", stack: 'system-ui, -apple-system, "Segoe UI", "Rubik", sans-serif' },
    { id: 'serif', name: 'Serif', note: 'Book-style letters', stack: '"Merriweather", "Rubik", Georgia, serif' },
    { id: 'mono', name: 'Terminal', note: 'Monospace, like a shell', stack: '"JetBrains Mono", "Rubik", ui-monospace, monospace' },
  ];
  const SIZES = [{ id: 'sm', name: 'Small' }, { id: '', name: 'Normal' }, { id: 'lg', name: 'Large' }, { id: 'xl', name: 'Extra large' }];
  const pref = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } };
  function setFont(id) {
    const d = document.documentElement;
    if (id) { d.dataset.font = id; window.ccaLoadFont(id); } else delete d.dataset.font;
    pref('cca_font', id);
  }
  function setSize(id) {
    const d = document.documentElement;
    if (id) d.dataset.size = id; else delete d.dataset.size;
    pref('cca_fsize', id);
  }
  function openFontPicker() {
    Object.keys(window.ccaFontFamilies).forEach(window.ccaLoadFont); // so the previews show the real fonts
    const draw = () => {
      const f = document.documentElement.dataset.font || ''; const z = document.documentElement.dataset.size || '';
      const m = openModal(`<h2>Aa Font & text size</h2><p class="hint">Saved in this browser. Pick whatever is easiest for you to read.</p>
        <div class="font-grid">${FONTS.map((o) => `<button type="button" class="font-choice ${o.id === f ? 'on' : ''}" data-font="${o.id}">
          <b style="font-family:${esc(o.head || o.stack)}">${esc(o.name)}</b><small>${esc(o.note)}</small>
          <span class="sample" style="font-family:${esc(o.body || o.stack)}">A LUN is a slice of storage. 0O 1lI</span></button>`).join('')}</div>
        <h3>Text size</h3><div class="size-row">${SIZES.map((o) => `<button type="button" class="size-choice ${o.id === z ? 'on' : ''}" data-size="${o.id}">${esc(o.name)}</button>`).join('')}</div>
        <div class="row end"><button class="btn ghost" data-reset-font>↺ Back to default</button><button class="btn" data-close>Done</button></div>`);
      m.querySelectorAll('[data-font]').forEach((b) => b.addEventListener('click', () => { setFont(b.dataset.font); draw(); requestAnimationFrame(drawPath); }));
      m.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => { setSize(b.dataset.size); draw(); requestAnimationFrame(drawPath); }));
      m.querySelector('[data-reset-font]').addEventListener('click', () => { setFont(''); setSize(''); draw(); requestAnimationFrame(drawPath); });
    };
    draw();
  }
  $('#fontBtn').addEventListener('click', openFontPicker);
  $('#progFile').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then(importProgress).catch((err) => alert('Import failed: ' + err.message));
    e.target.value = '';
  });
  $('#resetBtn').addEventListener('click', () => {
    if (!me()) return;
    if (!confirm(`Reset all XP and progress for ${me().name}? This cannot be undone.`)) return;
    ['flip', 'qa', 'quiz', 'quizFailed', 'retryUsed', 'act', 'lab', 'labxp', 'checks', 'test', 'blitz', 'wg', 'written'].forEach((key) => { P[key] = {}; });
    P.xp = 0; saveP(); ui.runs = {}; ui.act = {}; renderTopbar(); rerender(); toast('Progress reset. Fresh start! 🌱');
  });

  try { const open = JSON.parse(sessionStorage.getItem(TESTS_OPEN) || 'null'); if (open && open.map) { applyUnlocked(open.map); vaultPw = open.pw || null; } } catch (e) { /* storage unavailable */ }
  if (SYNC.url) { const f = $('#footSave'); if (f) f.textContent = "Progress is saved to the team's progress sheet"; }
  renumber(); renderTopbar(); updateEditBar(); route();
  if (me()) { pullOrPush(me().id); loadGrades(); }
})();
