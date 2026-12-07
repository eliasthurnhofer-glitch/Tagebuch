// =====================================================================
//  app.js – Oberfläche des Tagebuchs
//  Ansichten: Heute · Rückblick (Woche, Monat, Jahr, Muster, Suche) · Einstellungen
// =====================================================================
import { store, APP_VERSION, SCHEMA_VERSION, encryptBackup, decryptBackup } from './store.js';
window.__tagebuchReady = true; // ab hier übernimmt die App die Fehleranzeige (siehe boot.js)

// ---------------------------------------------------------------------
//  Hilfsfunktionen
// ---------------------------------------------------------------------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (typeof v === 'boolean' && k in el) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}
const $ = (sel) => document.querySelector(sel);

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateOf = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d || 1); };
const addDays = (key, n) => { const d = dateOf(key); d.setDate(d.getDate() + n); return keyOf(d); };
const todayKey = () => keyOf(new Date());
const mondayOf = (key) => { const d = dateOf(key); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return keyOf(d); };
const isoWeek = (key) => {
  const d = dateOf(key); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
};
const fmt = (key, opts) => new Intl.DateTimeFormat('de-DE', opts).format(dateOf(key));
const fmtLong = (key) => fmt(key, { weekday: 'long', day: 'numeric', month: 'long' });
const fmtShort = (key) => fmt(key, { weekday: 'short', day: 'numeric', month: 'short' });
const monthName = (key) => fmt(key, { month: 'long' });
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const daysAgo = (iso) => iso ? Math.floor((Date.now() - new Date(iso)) / 86400000) : null;
const newId = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const active = (list) => (list || []).filter((x) => !x.archived);
const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
const fmtNum = (n) => n == null ? '–' : n.toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const fmtPlain = (n) => n == null ? '–' : n.toLocaleString('de-DE', { maximumFractionDigits: 1 });
const minutes = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim() : `${m} min`;
const hashStr = (s) => { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };
const isRating = (v) => typeof v === 'number' && v >= 1 && v <= 5;   // 0 = „–“ (nicht relevant)
const rangeKeys = (start, n) => Array.from({ length: n }, (_, i) => addDays(start, i));
const daysInMonth = (key) => { const d = dateOf(key); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); };
const monthKeys = (key) => rangeKeys(key.slice(0, 7) + '-01', daysInMonth(key));
const sportMinutes = (e) => (e?.sport || []).reduce((a, b) => a + (Number(b.minutes) || 0), 0);
const normTag = (raw) => (raw || '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 30);

function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2600);
}

// Kleines Dialogsystem (statt alert/prompt)
function modal({ title, body = [], actions = [] }) {
  return new Promise((resolve) => {
    const close = (v) => { overlay.remove(); resolve(v); };
    const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) close(null); } },
      h('div', { class: 'sheet', role: 'dialog' },
        h('h3', null, title),
        ...body,
        h('div', { class: 'sheet-actions' },
          actions.map((a) => h('button', { class: `btn ${a.kind || ''}`, onclick: async () => {
            if (a.validate) { const ok = await a.validate(); if (!ok) return; }
            close(a.value);
          } }, a.label)))));
    document.body.append(overlay);
    const first = overlay.querySelector('input');
    if (first) setTimeout(() => first.focus(), 50);
  });
}
const confirmDlg = (title, text, okLabel = 'OK', kind = 'primary') =>
  modal({ title, body: [h('p', null, text)], actions: [{ label: 'Abbrechen', value: false }, { label: okLabel, value: true, kind }] });

// ---------------------------------------------------------------------
//  Zustand
// ---------------------------------------------------------------------
const state = {
  view: 'today',
  date: todayKey(),
  entry: null,
  dirty: false,
  saveTimer: null,
  entryDates: new Set(),
  periods: new Map(),
  pendingPeriod: null,
  periodTimer: null,
  tagCounts: new Map(),
  reviewMode: 'week',
  reviewAnchor: todayKey(),
  monthMetric: 'c:tag',
  yearMetric: 'c:tag',
  weekdayCat: 'tag',
  patternRange: '90',
  showAllInsights: false,
  search: '',
  searchTag: null,
  persisted: null,
  swWaiting: null,
  hideInstall: false,
};
const S = () => store.settings;
const catsOf = (group) => active(S().categories).filter((c) => c.group === group);
const standalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ---------------------------------------------------------------------
//  Speichern des aktuellen Eintrags
// ---------------------------------------------------------------------
const KNOWN_KEYS = new Set(['date', 'ratings', 'numbers', 'habits', 'tags', 'sport', 'texts', 'intentionDone', 'createdAt', 'updatedAt']);
function blankEntry(date) {
  return { date, ratings: {}, numbers: {}, habits: {}, tags: [], sport: [], texts: {}, intentionDone: null, createdAt: null, updatedAt: null };
}
function isEmptyEntry(e) {
  if (Object.keys(e).some((k) => !KNOWN_KEYS.has(k))) return false; // unbekannte Daten nie verwerfen
  const hasRating = Object.values(e.ratings || {}).some((v) => v != null);
  const hasNumber = Object.values(e.numbers || {}).some((v) => v != null);
  const hasHabit = Object.values(e.habits || {}).some(Boolean);
  const hasText = Object.values(e.texts || {}).some((v) => (v || '').trim());
  return !hasRating && !hasNumber && !hasHabit && !hasText && !(e.sport || []).length && !(e.tags || []).length && e.intentionDone == null;
}

function markDirty() {
  state.dirty = true;
  setSaveStatus('pending');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(flushSave, 500);
}

async function flushSave() {
  clearTimeout(state.saveTimer);
  if (!state.dirty || !state.entry) return;
  state.dirty = false;
  const e = state.entry;
  try {
    const now = new Date().toISOString();
    e.updatedAt = now;
    if (!e.createdAt) e.createdAt = now;
    if (isEmptyEntry(e)) {
      await store.deleteEntry(e.date);
      state.entryDates.delete(e.date);
    } else {
      await store.putEntry(structuredClone(e));
      state.entryDates.add(e.date);
    }
    setSaveStatus('saved');
    renderWeekDots();
    refreshTagCounts();
  } catch (err) {
    state.dirty = true;
    setSaveStatus('error');
    toast('Speichern fehlgeschlagen: ' + err.message, 'error');
  }
}

// Wochen-/Monatsrückblicke speichern
function markPeriodDirty(rec) {
  if (state.pendingPeriod && state.pendingPeriod !== rec) flushPeriod();
  const now = new Date().toISOString();
  rec.updatedAt = now;
  if (!rec.createdAt) rec.createdAt = now;
  state.periods.set(rec.id, rec);
  state.pendingPeriod = rec;
  setSaveStatus('pending');
  clearTimeout(state.periodTimer);
  state.periodTimer = setTimeout(flushPeriod, 500);
}
async function flushPeriod() {
  clearTimeout(state.periodTimer);
  const rec = state.pendingPeriod;
  if (!rec) return;
  state.pendingPeriod = null;
  try {
    await store.putPeriod(structuredClone(rec));
    setSaveStatus('saved');
  } catch (err) {
    state.pendingPeriod = rec;
    setSaveStatus('error');
    toast('Speichern fehlgeschlagen: ' + err.message, 'error');
  }
}
const flushAll = () => Promise.all([flushSave(), flushPeriod()]);

function setSaveStatus(s) {
  const el = $('#save-status');
  if (!el) return;
  el.className = `save-status ${s}`;
  el.textContent = { pending: 'Speichert …', saved: 'Gespeichert ✓', error: 'Nicht gespeichert!' }[s] || '';
}

async function loadEntry(date) {
  await flushSave();
  state.date = date;
  const e = await store.getEntry(date);
  state.entry = e ? { ...blankEntry(date), ...e } : blankEntry(date);
  for (const k of ['ratings', 'numbers', 'habits', 'texts']) state.entry[k] ||= {};
  for (const k of ['sport', 'tags']) if (!Array.isArray(state.entry[k])) state.entry[k] = [];
}

async function refreshTagCounts() {
  const all = await store.allEntries();
  const m = new Map();
  for (const e of all) for (const t of e.tags || []) m.set(t, (m.get(t) || 0) + 1);
  state.tagCounts = m;
}
const topTags = (n) => [...state.tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t);

const weekId = (mon) => `W:${mon}`;
const monthId = (key) => `M:${key.slice(0, 7)}`;
function weekRec(mon) { return state.periods.get(weekId(mon)) || { id: weekId(mon), type: 'week', week: mon, areas: {}, top: [], change: '', goal: '', goalResult: null }; }
function monthRec(key) { return state.periods.get(monthId(key)) || { id: monthId(key), type: 'month', month: key.slice(0, 7), sentence: '' }; }
const weekDone = (r) => !!r && (Object.keys(r.areas || {}).length > 0 || (r.top || []).length > 0 || !!(r.change || '').trim() || !!(r.goal || '').trim());

// =====================================================================
//  NAVIGATION
// =====================================================================
async function go(view, opts = {}) {
  await flushAll();
  if (opts.date) await loadEntry(opts.date);
  state.view = view;
  render();
  window.scrollTo(0, 0);
}

function render() {
  const main = $('#main');
  main.replaceChildren();
  if (state.view === 'today') main.append(viewToday());
  if (state.view === 'review') viewReview().then((el) => { main.replaceChildren(el); });
  if (state.view === 'settings') viewSettings().then((el) => { main.replaceChildren(el); });
  for (const b of document.querySelectorAll('.tabbar button')) b.classList.toggle('active', b.dataset.view === state.view);
}

// =====================================================================
//  BAUSTEINE: Bewertung 1–5 mit „–“, Zahlen
// =====================================================================
function ratingRow(c, getObj, onChange) {
  const row = h('div', { class: 'rate-row' });
  const paint = () => {
    const cur = getObj()[c.id];
    for (const b of row.querySelectorAll('.rate')) b.classList.toggle('on', Number(b.dataset.v) === cur);
  };
  row.append(
    h('span', { class: 'rate-label' }, h('span', { class: 'emoji' }, c.emoji || '•'),
      h('span', null, c.label, c.hint ? h('span', { class: 'rate-hint' }, c.hint) : null)),
    h('div', { class: 'rates' }, [0, 1, 2, 3, 4, 5].map((v) => h('button', {
      class: `rate r${v} ${v === 0 ? 'na' : ''}`, 'data-v': v,
      'aria-label': v === 0 ? `${c.label}: nicht relevant` : `${c.label}: ${v}`,
      onclick: () => {
        const o = getObj();
        if (o[c.id] === v) delete o[c.id]; else o[c.id] = v;
        paint(); onChange();
      } }, v === 0 ? '–' : v))));
  paint();
  return row;
}

function numberRow(n) {
  const e = state.entry;
  const row = h('div', { class: 'rate-row num-row' });
  const step = Number(n.step) || 1;
  const draw = () => {
    const v = e.numbers[n.id];
    const set = (nv) => {
      if (nv == null || Number.isNaN(nv)) delete e.numbers[n.id];
      else {
        const clamped = Math.min(n.max ?? 9999, Math.max(n.min ?? 0, Math.round(nv / step) * step));
        e.numbers[n.id] = parseFloat(clamped.toFixed(2));
      }
      markDirty(); draw();
    };
    const start = Number(n.start ?? 0);
    row.replaceChildren(
      h('span', { class: 'rate-label' }, h('span', { class: 'emoji' }, n.emoji || '•'), n.label),
      h('div', { class: 'stepper' },
        h('button', { class: 'icon-btn small', 'aria-label': 'weniger', onclick: () => set(v == null ? start : v - step) }, '−'),
        h('input', { type: 'text', inputmode: 'decimal', placeholder: '–', value: v == null ? '' : fmtPlain(v),
          onchange: (ev) => { const t = ev.target.value.trim().replace(',', '.'); set(t === '' ? null : parseFloat(t)); } }),
        h('span', { class: 'unit' }, n.unit || ''),
        h('button', { class: 'icon-btn small', 'aria-label': 'mehr', onclick: () => set(v == null ? start : v + step) }, '+')));
  };
  draw();
  return row;
}

// =====================================================================
//  ANSICHT: HEUTE
// =====================================================================
function viewToday() {
  const s = S();
  const quick = s.ui.mode === 'quick';
  const isToday = state.date === todayKey();
  const wrap = h('div', { class: 'view today' });

  wrap.append(banners());

  const dateInput = h('input', { type: 'date', class: 'date-input', value: state.date, max: todayKey(),
    onchange: (ev) => { if (ev.target.value) go('today', { date: ev.target.value }); } });
  wrap.append(
    h('header', { class: 'day-head' },
      h('button', { class: 'icon-btn', 'aria-label': 'Vorheriger Tag', onclick: () => go('today', { date: addDays(state.date, -1) }) }, '‹'),
      h('label', { class: 'day-title' },
        h('span', { class: 'eyebrow' }, isToday ? 'Heute' : (state.date === addDays(todayKey(), -1) ? 'Gestern' : fmt(state.date, { year: 'numeric' }))),
        h('span', { class: 'date-big' }, fmtLong(state.date)),
        dateInput),
      h('button', { class: 'icon-btn', 'aria-label': 'Nächster Tag', disabled: isToday, onclick: () => go('today', { date: addDays(state.date, 1) }) }, '›')),
    h('div', { id: 'week-dots', class: 'week-dots' }));
  if (!isToday) wrap.append(h('button', { class: 'link-btn center', onclick: () => go('today', { date: todayKey() }) }, '→ zu heute springen'));

  wrap.append(h('div', { class: 'segmented' },
    ['quick', 'full'].map((m) => h('button', { class: s.ui.mode === m ? 'on' : '', onclick: () => { s.ui.mode = m; store.saveSettings(); render(); } },
      m === 'quick' ? 'Schnell' : 'Ausführlich'))));

  wrap.append(intentionCard());
  wrap.append(flashback());

  // Zustand + Zahlen
  const states = catsOf('state');
  const nums = active(s.numbers);
  if (states.length || nums.length) {
    const card = h('section', { class: 'card' }, h('h2', null, 'Wie geht’s dir heute?'));
    for (const c of states) card.append(ratingRow(c, () => state.entry.ratings, markDirty));
    for (const n of nums) card.append(numberRow(n));
    wrap.append(card);
  }

  // Gewohnheiten
  if (active(s.habits).length) wrap.append(habitsSection());

  // Lebensbereiche (nur ausführlich, optional)
  const areas = catsOf('area');
  if (!quick && areas.length) {
    const card = h('section', { class: 'card' }, h('h2', null, 'Lebensbereiche heute'),
      h('p', { class: 'muted small tight' }, 'Nur bewerten, wenn heute relevant – sonst leer lassen oder „–“. Der Wochenrückblick fragt die Bereiche ohnehin einmal pro Woche ab.'));
    for (const c of areas) card.append(ratingRow(c, () => state.entry.ratings, markDirty));
    wrap.append(card);
  }

  // Textfelder
  const fields = active(s.fields).filter((f) => !quick || f.quick);
  const fieldCard = h('section', { class: 'card' });
  for (const f of fields) {
    if (f.big) {
      const prompts = s.prompts.filter(Boolean);
      if (prompts.length) fieldCard.append(h('div', { class: 'prompt' }, h('span', { class: 'eyebrow' }, 'Frage des Tages'), prompts[hashStr(state.date) % prompts.length]));
    }
    fieldCard.append(textField(f));
  }
  if (quick) fieldCard.append(h('button', { class: 'link-btn', onclick: () => { s.ui.mode = 'full'; store.saveSettings(); render(); } }, '+ mehr schreiben (Reflexion, Dankbarkeit, Vorsatz, Tags …)'));
  wrap.append(fieldCard);

  if (!quick) wrap.append(tagsSection());
  wrap.append(h('section', { class: 'card', id: 'sport-card' }, sportSection()));

  wrap.append(h('div', { id: 'save-status', class: 'save-status' }));
  queueMicrotask(renderWeekDots);
  return wrap;
}

function bannerEl(text, btnLabel, onClick, kind = '') {
  return h('div', { class: `banner ${kind}` }, h('span', null, text), h('button', { class: 'btn small', onclick: onClick }, btnLabel));
}

function banners() {
  const out = h('div', { class: 'banners' });
  if (state.swWaiting) {
    out.append(h('div', { class: 'banner info' },
      h('span', null, '✨ Neue Version verfügbar.'),
      h('button', { class: 'btn small primary', onclick: async () => { await flushAll(); state.updating = true; state.swWaiting.postMessage('skipWaiting'); } }, 'Aktualisieren')));
  }
  if (!standalone() && !state.hideInstall) {
    out.append(h('div', { class: 'banner warn' },
      h('span', null, h('b', null, 'Wichtig: '), 'Füge das Tagebuch über ', h('b', null, 'Teilen → „Zum Home-Bildschirm“'), ' hinzu und öffne es nur von dort. Nur dann bleiben deine Daten dauerhaft gespeichert.'),
      h('button', { class: 'icon-btn small', 'aria-label': 'Ausblenden', onclick: () => { state.hideInstall = true; render(); } }, '×')));
  }
  // Wochenrückblick (So/Mo)
  const t = todayKey();
  const wd = dateOf(t).getDay();
  if (wd === 0 || wd === 1) {
    const mon = wd === 0 ? mondayOf(t) : addDays(mondayOf(t), -7);
    const hasEntries = rangeKeys(mon, 7).some((k) => state.entryDates.has(k));
    if (hasEntries && !weekDone(state.periods.get(weekId(mon)))) {
      out.append(bannerEl(`📅 Zeit für deinen Wochenrückblick${wd === 1 ? ' (letzte Woche)' : ''}`, 'Los', () => { state.reviewMode = 'week'; state.reviewAnchor = mon; go('review'); }, 'accent'));
    }
  }
  // Monat in einem Satz (letzter Tag / 1.–3.)
  const d = dateOf(t);
  let mKey = null;
  if (d.getDate() === daysInMonth(t)) mKey = t.slice(0, 7);
  else if (d.getDate() <= 3) mKey = keyOf(new Date(d.getFullYear(), d.getMonth() - 1, 1)).slice(0, 7);
  if (mKey && [...state.entryDates].some((k) => k.startsWith(mKey)) && !(state.periods.get(`M:${mKey}`)?.sentence || '').trim()) {
    out.append(bannerEl(`🗓️ Dein ${monthName(mKey + '-01')} in einem Satz?`, 'Schreiben', () => { state.reviewMode = 'month'; state.reviewAnchor = mKey + '-01'; go('review'); }, 'accent'));
  }
  // Backup
  const ago = daysAgo(store.meta.lastBackupAt);
  if (state.entryDates.size >= 3 && (ago == null || ago >= 7)) {
    out.append(bannerEl(ago == null ? '🛟 Du hast noch kein Backup gemacht.' : `🛟 Letztes Backup vor ${ago} Tagen.`, 'Jetzt sichern', () => backupFlow(true)));
  }
  return out;
}

function renderWeekDots() {
  const el = $('#week-dots');
  if (!el) return;
  const mon = mondayOf(state.date);
  let n = 0;
  const dots = WD.map((wd, i) => {
    const k = addDays(mon, i);
    const has = state.entryDates.has(k);
    if (has) n++;
    const future = k > todayKey();
    return h('button', { class: `dot ${has ? 'has' : ''} ${k === state.date ? 'cur' : ''} ${future ? 'future' : ''}`, disabled: future,
      onclick: () => go('today', { date: k }) }, h('span', null, wd));
  });
  el.replaceChildren(h('div', { class: 'dots' }, dots), h('span', { class: 'dots-label' }, `${n} von 7 Tagen diese Woche`));
}

function habitsSection() {
  const e = state.entry;
  const card = h('section', { class: 'card' });
  const draw = () => {
    const list = active(S().habits);
    const done = list.filter((hb) => e.habits[hb.id]).length;
    card.replaceChildren(
      h('h2', null, 'Gewohnheiten', h('span', { class: 'h-meta' }, `${done}/${list.length}`)),
      h('div', { class: 'chips' }, list.map((hb) => h('button', { class: `chip habit ${e.habits[hb.id] ? 'on' : ''}`,
        onclick: () => { if (e.habits[hb.id]) delete e.habits[hb.id]; else e.habits[hb.id] = true; markDirty(); draw(); } },
        `${e.habits[hb.id] ? '✓' : hb.emoji || '○'} ${hb.label}`))));
  };
  draw();
  return card;
}

function tagsSection() {
  const e = state.entry;
  const card = h('section', { class: 'card' });
  const add = (raw) => {
    const t = normTag(raw);
    if (!t) return;
    if (!e.tags.some((x) => x.toLowerCase() === t.toLowerCase())) { e.tags.push(t); markDirty(); }
    draw();
  };
  const draw = () => {
    const have = new Set(e.tags.map((t) => t.toLowerCase()));
    const seen = new Set();
    const sugg = [...topTags(12), ...S().tagSuggestions].filter((t) => {
      const l = t.toLowerCase(); if (have.has(l) || seen.has(l)) return false; seen.add(l); return true;
    }).slice(0, 14);
    card.replaceChildren(...[
      h('h2', null, 'Tags', h('span', { class: 'h-meta' }, 'zum späteren Filtern')),
      e.tags.length ? h('div', { class: 'chips' }, e.tags.map((t) => h('button', { class: 'chip on', 'aria-label': `Tag ${t} entfernen`,
        onclick: () => { e.tags = e.tags.filter((x) => x !== t); markDirty(); draw(); } }, `#${t}  ×`))) : null,
      h('div', { class: 'chips' }, sugg.map((t) => h('button', { class: 'chip', onclick: () => add(t) }, `#${t}`))),
      h('input', { class: 'tag-input', placeholder: '+ eigener Tag (Enter)', enterkeyhint: 'done', autocapitalize: 'off',
        onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(ev.target.value); } },
        onblur: (ev) => { if (ev.target.value.trim()) add(ev.target.value); } })].filter(Boolean));
  };
  draw();
  return card;
}

function intentionCard() {
  const box = h('div');
  const f = active(S().fields).find((x) => x.intention);
  const y = addDays(state.date, -1);
  if (!f || !state.entryDates.has(y)) return box;
  const entryAtStart = state.entry;
  (async () => {
    const ye = await store.getEntry(y);
    const text = (ye?.texts?.[f.id] || '').trim();
    if (!text || state.entry !== entryAtStart) return;
    const draw = () => {
      const e = state.entry;
      box.replaceChildren(h('div', { class: 'intention' },
        h('span', { class: 'eyebrow' }, 'Gestern hast du dir vorgenommen'),
        h('p', { class: 'int-text' }, text),
        h('div', { class: 'chips' }, [['yes', '✓ Geschafft'], ['partly', '½ Teilweise'], ['no', '✗ Nicht geschafft']].map(([v, l]) =>
          h('button', { class: `chip ${e.intentionDone === v ? 'on' : ''}`, onclick: () => { e.intentionDone = e.intentionDone === v ? null : v; markDirty(); draw(); } }, l)))));
    };
    draw();
  })();
  return box;
}

function textField(f) {
  const e = state.entry;
  const ta = h('textarea', { class: f.big ? 'big' : '', rows: f.big ? 4 : 2, placeholder: f.hint || '', value: e.texts[f.id] || '',
    oninput: (ev) => { e.texts[f.id] = ev.target.value; autoGrow(ev.target); markDirty(); } });
  requestAnimationFrame(() => autoGrow(ta));
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, f.label), ta);
}
function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.max(ta.scrollHeight, 0) + 'px'; }

function sportSection() {
  const e = state.entry;
  const s = S();
  const types = new Map(s.sportTypes.map((t) => [t.id, t]));
  const rerender = () => $('#sport-card').replaceChildren(...sportSection());
  const total = sportMinutes(e);
  const list = e.sport.map((a, idx) => h('div', { class: 'sport-item' },
    h('span', { class: 'sport-name' }, types.get(a.type)?.label || a.type),
    h('div', { class: 'stepper' },
      h('button', { class: 'icon-btn small', onclick: () => { a.minutes = Math.max(5, (Number(a.minutes) || 0) - 5); markDirty(); rerender(); } }, '−'),
      h('input', { type: 'number', inputmode: 'numeric', min: 0, value: a.minutes, onchange: (ev) => { a.minutes = Math.max(0, parseInt(ev.target.value, 10) || 0); markDirty(); rerender(); } }),
      h('span', { class: 'unit' }, 'min'),
      h('button', { class: 'icon-btn small', onclick: () => { a.minutes = (Number(a.minutes) || 0) + 5; markDirty(); rerender(); } }, '+')),
    h('input', { class: 'sport-note', placeholder: 'Notiz (optional)', value: a.note || '', oninput: (ev) => { a.note = ev.target.value; markDirty(); } }),
    h('button', { class: 'icon-btn small danger', 'aria-label': 'Entfernen', onclick: () => { e.sport.splice(idx, 1); markDirty(); rerender(); } }, '×')));
  return [
    h('h2', null, 'Sport', total ? h('span', { class: 'h-meta' }, minutes(total)) : null),
    ...list,
    h('div', { class: 'chips' }, active(s.sportTypes).map((t) => h('button', { class: 'chip', onclick: () => {
      e.sport.push({ id: newId('s'), type: t.id, minutes: 30, note: '' }); markDirty(); rerender();
    } }, '+ ' + t.label))),
  ];
}

function flashback() {
  const box = h('div', { class: 'flashback-wrap' });
  const d = dateOf(state.date);
  const candidates = [
    { label: 'Heute vor einem Jahr', key: keyOf(new Date(d.getFullYear() - 1, d.getMonth(), d.getDate())) },
    { label: 'Heute vor einem Monat', key: keyOf(new Date(d.getFullYear(), d.getMonth() - 1, d.getDate())) },
    { label: 'Heute vor einer Woche', key: addDays(state.date, -7) },
  ];
  (async () => {
    for (const c of candidates) {
      if (!state.entryDates.has(c.key)) continue;
      const e = await store.getEntry(c.key);
      const text = (e?.texts?.highlight || Object.values(e?.texts || {}).find((t) => (t || '').trim()) || '').trim();
      if (!text) continue;
      box.append(h('button', { class: 'flashback', onclick: () => go('today', { date: c.key }) },
        h('span', { class: 'eyebrow' }, `${c.label} · ${fmtShort(c.key)}`),
        h('span', { class: 'fb-text' }, text.length > 180 ? text.slice(0, 180) + ' …' : text)));
      break;
    }
  })();
  return box;
}

// =====================================================================
//  KENNZAHLEN (für Kalender, Jahr in Pixeln, Verläufe)
// =====================================================================
function numLevel(n, v) {
  if (n.id === 'schlafh') return v < 5.5 ? 1 : v < 6.5 ? 2 : v < 7 ? 3 : v < 8.5 ? 4 : 5;
  const lo = Number(n.min ?? 0), hi = Number(n.max ?? 10);
  return Math.max(1, Math.min(5, 1 + Math.round((4 * (v - lo)) / ((hi - lo) || 1))));
}
function metrics() {
  const s = S();
  const out = [];
  for (const c of [...catsOf('state'), ...catsOf('area')]) {
    out.push({ id: `c:${c.id}`, label: `${c.emoji || ''} ${c.label}`.trim(), kind: 'rating',
      level: (e) => isRating(e?.ratings?.[c.id]) ? e.ratings[c.id] : null,
      month: (keys, map) => avg(keys.map((k) => map.get(k)?.ratings?.[c.id]).filter(isRating)),
      fmt: fmtNum, max: () => 5 });
  }
  out.push({ id: 'written', label: '✍️ Geschrieben', level: (e) => e ? 4 : null,
    month: (keys, map) => keys.filter((k) => map.has(k)).length, fmt: (v) => String(v), max: () => 31 });
  out.push({ id: 'sport', label: '🏃 Sport', level: (e) => { const m = sportMinutes(e); return m ? (m >= 60 ? 5 : m >= 30 ? 4 : 3) : null; },
    month: (keys, map) => keys.reduce((a, k) => a + sportMinutes(map.get(k)), 0),
    fmt: (v) => v >= 60 ? `${Math.round(v / 60)} h` : `${v}′`, max: (vals) => Math.max(60, ...vals) });
  for (const hb of active(s.habits)) {
    out.push({ id: `h:${hb.id}`, label: `${hb.emoji || ''} ${hb.label}`.trim(), level: (e) => e?.habits?.[hb.id] ? 5 : null,
      month: (keys, map) => { const w = keys.filter((k) => map.has(k)); return w.length ? Math.round((100 * w.filter((k) => map.get(k).habits?.[hb.id]).length) / w.length) : null; },
      fmt: (v) => `${v}%`, max: () => 100 });
  }
  for (const n of active(s.numbers)) {
    out.push({ id: `n:${n.id}`, label: `${n.emoji || ''} ${n.label}`.trim(), level: (e) => { const v = e?.numbers?.[n.id]; return typeof v === 'number' ? numLevel(n, v) : null; },
      month: (keys, map) => avg(keys.map((k) => map.get(k)?.numbers?.[n.id]).filter((v) => typeof v === 'number')),
      fmt: (v) => fmtPlain(v), max: (vals) => Math.max(1, ...vals) });
  }
  return out;
}
function pickMetric(id) { const ms = metrics(); return ms.find((m) => m.id === id) || ms[0]; }
function metricChips(currentId, onPick) {
  return h('div', { class: 'chips scroll' }, metrics().map((m) =>
    h('button', { class: `chip ${m.id === currentId ? 'on' : ''}`, onclick: () => onPick(m.id) }, m.label)));
}

// =====================================================================
//  ANSICHT: RÜCKBLICK
// =====================================================================
async function viewReview() {
  const all = await store.allEntries();
  const map = new Map(all.map((e) => [e.date, e]));
  const wrap = h('div', { class: 'view review' });
  wrap.append(h('div', { class: 'segmented five' },
    [['week', 'Woche'], ['month', 'Monat'], ['year', 'Jahr'], ['patterns', 'Muster'], ['search', 'Suche']].map(([m, l]) =>
      h('button', { class: state.reviewMode === m ? 'on' : '', onclick: () => { flushAll(); state.reviewMode = m; render(); } }, l))));
  if (state.reviewMode === 'week') wrap.append(reviewWeek(map));
  if (state.reviewMode === 'month') wrap.append(reviewMonth(map));
  if (state.reviewMode === 'year') wrap.append(reviewYear(map));
  if (state.reviewMode === 'patterns') wrap.append(reviewPatterns(all));
  if (state.reviewMode === 'search') wrap.append(reviewSearch(all));
  wrap.append(h('div', { id: 'save-status', class: 'save-status' }));
  return wrap;
}

function catAverages(keys, map, cats) {
  const res = {};
  for (const c of cats) res[c.id] = avg(keys.map((k) => map.get(k)?.ratings?.[c.id]).filter(isRating));
  return res;
}

function navHead(title, sub, onPrev, onNext, nextDisabled) {
  return h('header', { class: 'day-head' },
    h('button', { class: 'icon-btn', onclick: () => { flushAll(); onPrev(); } }, '‹'),
    h('div', { class: 'day-title' }, h('span', { class: 'eyebrow' }, sub), h('span', { class: 'date-big' }, title)),
    h('button', { class: 'icon-btn', onclick: () => { flushAll(); onNext(); }, disabled: nextDisabled }, '›'));
}

function avgBars(title, cats, cur, prev, emptyText = 'Noch keine Bewertungen in diesem Zeitraum.') {
  const card = h('section', { class: 'card' }, h('h2', null, title));
  let any = false;
  for (const c of cats) {
    const a = cur[c.id];
    if (a == null) continue;
    any = true;
    const p = prev?.[c.id];
    const delta = p != null ? a - p : null;
    const fill = h('div', { class: `bar-fill r${Math.round(a)}` });
    fill.style.width = `${(a / 5) * 100}%`;
    card.append(h('div', { class: 'avg-row' },
      h('span', { class: 'rate-label' }, h('span', { class: 'emoji' }, c.emoji || '•'), c.label),
      h('div', { class: 'bar' }, fill),
      h('span', { class: 'avg-num' }, fmtNum(a)),
      h('span', { class: `delta ${delta > 0.05 ? 'up' : delta < -0.05 ? 'down' : ''}` }, delta == null ? '' : delta > 0.05 ? `▲ ${fmtNum(delta)}` : delta < -0.05 ? `▼ ${fmtNum(-delta)}` : '＝')));
  }
  if (!any) card.append(h('p', { class: 'muted' }, emptyText));
  return card;
}

function habitStats(keys, map, title = 'Gewohnheiten') {
  const list = active(S().habits);
  const written = keys.filter((k) => map.has(k));
  const card = h('section', { class: 'card' }, h('h2', null, title, h('span', { class: 'h-meta' }, `an ${written.length} Tagen mit Eintrag`)));
  if (!list.length || !written.length) { card.append(h('p', { class: 'muted' }, 'Noch keine Daten.')); return card; }
  for (const hb of list) {
    const n = written.filter((k) => map.get(k).habits?.[hb.id]).length;
    const fill = h('div', { class: 'bar-fill r4' }); fill.style.width = `${(n / written.length) * 100}%`;
    card.append(h('div', { class: 'avg-row' }, h('span', { class: 'rate-label' }, h('span', { class: 'emoji' }, hb.emoji || '•'), hb.label),
      h('div', { class: 'bar' }, fill), h('span', { class: 'avg-num' }, `${n}`), h('span', { class: 'delta' }, `/${written.length}`)));
  }
  const answered = written.map((k) => map.get(k).intentionDone).filter(Boolean);
  if (answered.length) {
    const yes = answered.filter((v) => v === 'yes').length, part = answered.filter((v) => v === 'partly').length;
    card.append(h('div', { class: 'kv-row' }, h('span', null, '🎯 Vorsätze geschafft'), h('b', null, `${yes} von ${answered.length}${part ? ` (+${part} teilweise)` : ''}`)));
  }
  return card;
}

function tagStats(keys, map) {
  const m = new Map();
  for (const k of keys) for (const t of map.get(k)?.tags || []) m.set(t, (m.get(t) || 0) + 1);
  if (!m.size) return null;
  return h('section', { class: 'card' }, h('h2', null, 'Tags'),
    h('div', { class: 'chips' }, [...m.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) =>
      h('button', { class: 'chip', onclick: () => { state.searchTag = t; state.search = ''; state.reviewMode = 'search'; render(); } }, `#${t} · ${n}`))));
}

function highlightList(keys, map, title = 'Highlights', starred = new Set()) {
  const items = keys.filter((k) => (map.get(k)?.texts?.highlight || '').trim());
  const card = h('section', { class: 'card' }, h('h2', null, title));
  if (!items.length) card.append(h('p', { class: 'muted' }, 'Noch keine Highlights eingetragen.'));
  for (const k of items) card.append(h('button', { class: 'hl-item', onclick: () => go('today', { date: k }) },
    h('span', { class: 'hl-date' }, `${starred.has(k) ? '★ ' : ''}${fmtShort(k)}`), h('span', null, map.get(k).texts.highlight)));
  return card;
}

function sportBars(keys, map, labels) {
  const mins = keys.map((k) => sportMinutes(map.get(k)));
  const max = Math.max(60, ...mins);
  return h('div', { class: 'week-bars' }, keys.map((k, i) => {
    const b = h('div', { class: 'wb-bar' }); b.style.height = `${(mins[i] / max) * 100}%`;
    return h('button', { class: 'wb', onclick: () => go('today', { date: k }) },
      h('span', { class: 'wb-val' }, mins[i] ? mins[i] : ''), h('div', { class: 'wb-track' }, b), h('span', { class: 'wb-lbl' }, labels[i]));
  }));
}

// ---------------- Woche: Wochenrückblick ----------------
function reviewWeek(map) {
  const mon = mondayOf(state.reviewAnchor);
  const keys = rangeKeys(mon, 7);
  const prevMon = addDays(mon, -7);
  const prevKeys = rangeKeys(prevMon, 7);
  const rec = weekRec(mon);
  const prevRec = state.periods.get(weekId(prevMon));
  const wrap = h('div');
  wrap.append(navHead(`${fmt(keys[0], { day: 'numeric', month: 'short' })} – ${fmt(keys[6], { day: 'numeric', month: 'short' })}`, `KW ${isoWeek(mon)}`,
    () => { state.reviewAnchor = prevMon; render(); },
    () => { state.reviewAnchor = addDays(mon, 7); render(); }, addDays(mon, 7) > todayKey()));

  const written = keys.filter((k) => map.has(k)).length;
  const totalMin = keys.reduce((a, k) => a + sportMinutes(map.get(k)), 0);
  const firstState = catsOf('state')[0];
  const moodAvg = firstState ? catAverages(keys, map, [firstState])[firstState.id] : null;
  wrap.append(h('div', { class: 'tiles' },
    tile(`${written}/7`, 'Tage geschrieben'), tile(totalMin ? minutes(totalMin) : '0', 'Sport'), tile(fmtNum(moodAvg), firstState ? `Ø ${firstState.label}` : 'Ø')));

  // Ziel der letzten Woche
  if ((prevRec?.goal || '').trim()) {
    const box = h('section', { class: 'card intention' });
    const draw = () => box.replaceChildren(
      h('span', { class: 'eyebrow' }, 'Dein Ziel für diese Woche war'),
      h('p', { class: 'int-text' }, prevRec.goal),
      h('div', { class: 'chips' }, [['yes', '✓ Geschafft'], ['partly', '½ Teilweise'], ['no', '✗ Nicht geschafft']].map(([v, l]) =>
        h('button', { class: `chip ${rec.goalResult === v ? 'on' : ''}`, onclick: () => { rec.goalResult = rec.goalResult === v ? null : v; markPeriodDirty(rec); draw(); } }, l))));
    draw();
    wrap.append(box);
  }

  // Formular Wochenrückblick
  const form = h('section', { class: 'card review-form' }, h('h2', null, '📅 Wochenrückblick'));
  const areas = catsOf('area');
  if (areas.length) {
    form.append(h('h4', null, 'Wie zufrieden warst du diese Woche mit …'));
    for (const c of areas) form.append(ratingRow(c, () => rec.areas, () => markPeriodDirty(rec)));
  }
  // Top 3 Momente
  const hl = keys.filter((k) => (map.get(k)?.texts?.highlight || '').trim());
  const topBox = h('div');
  const drawTop = () => {
    rec.top = (rec.top || []).filter((k) => hl.includes(k));
    topBox.replaceChildren(...[
      h('h4', null, 'Deine 3 besten Momente', h('span', { class: 'h-meta' }, `${rec.top.length}/3`)),
      hl.length ? null : h('p', { class: 'muted small' }, 'Noch keine Highlights in dieser Woche – trag sie in der Tagesansicht ein.'),
      ...hl.map((k) => {
        const on = rec.top.includes(k);
        return h('button', { class: `pick ${on ? 'on' : ''}`, onclick: () => {
          if (on) rec.top = rec.top.filter((x) => x !== k);
          else if (rec.top.length >= 3) { toast('Maximal 3 – wähl erst einen ab'); return; }
          else rec.top.push(k);
          markPeriodDirty(rec); drawTop();
        } }, h('span', { class: 'pick-star' }, on ? '★' : '☆'), h('span', null, h('span', { class: 'hl-date' }, fmtShort(k)), h('br'), map.get(k).texts.highlight));
      })].filter(Boolean));
  };
  drawTop();
  form.append(topBox);
  const ta = (label, key, hint) => {
    const el = h('textarea', { rows: 2, placeholder: hint, value: rec[key] || '', oninput: (ev) => { rec[key] = ev.target.value; autoGrow(ev.target); markPeriodDirty(rec); } });
    requestAnimationFrame(() => autoGrow(el));
    return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), el);
  };
  form.append(ta('Was ändere ich nächste Woche?', 'change', 'Eine Sache, die du anders machen willst'));
  form.append(ta('Mein Ziel für nächste Woche', 'goal', 'Konkret & machbar – nächste Woche fragt dich die App danach'));
  wrap.append(form);

  // Statistik der Woche
  wrap.append(h('section', { class: 'card' }, h('h2', null, 'Sport pro Tag', h('span', { class: 'h-meta' }, 'Minuten')), sportBars(keys, map, WD)));
  wrap.append(avgBars('Zustand im Schnitt', catsOf('state'), catAverages(keys, map, catsOf('state')), catAverages(prevKeys, map, catsOf('state'))));
  const areaDaily = catAverages(keys, map, areas);
  if (Object.values(areaDaily).some((v) => v != null)) wrap.append(avgBars('Lebensbereiche (aus Tageseinträgen)', areas, areaDaily, catAverages(prevKeys, map, areas)));
  wrap.append(habitStats(keys, map));
  const ts = tagStats(keys, map); if (ts) wrap.append(ts);
  wrap.append(highlightList(keys, map, 'Highlights der Woche', new Set(rec.top || [])));
  return wrap;
}

// ---------------- Monat ----------------
function reviewMonth(map) {
  const first = state.reviewAnchor.slice(0, 7) + '-01';
  const keys = monthKeys(first);
  const a = dateOf(first);
  const prevFirst = keyOf(new Date(a.getFullYear(), a.getMonth() - 1, 1));
  const prevKeys = monthKeys(prevFirst);
  const nextFirst = keyOf(new Date(a.getFullYear(), a.getMonth() + 1, 1));
  const rec = monthRec(first);
  const wrap = h('div');
  wrap.append(navHead(monthName(first), fmt(first, { year: 'numeric' }),
    () => { state.reviewAnchor = prevFirst; render(); },
    () => { state.reviewAnchor = nextFirst; render(); }, nextFirst > todayKey()));

  const written = keys.filter((k) => map.has(k)).length;
  const totalMin = keys.reduce((s, k) => s + sportMinutes(map.get(k)), 0);
  const firstState = catsOf('state')[0];
  const moodAvg = firstState ? catAverages(keys, map, [firstState])[firstState.id] : null;
  wrap.append(h('div', { class: 'tiles' }, tile(`${written}`, 'Tage geschrieben'), tile(totalMin ? minutes(totalMin) : '0', 'Sport'), tile(fmtNum(moodAvg), firstState ? `Ø ${firstState.label}` : 'Ø')));

  // Der Monat in einem Satz
  const sentence = h('textarea', { rows: 2, class: 'sentence', placeholder: `Wie war dein ${monthName(first)}? Ein Satz genügt.`, value: rec.sentence || '',
    oninput: (ev) => { rec.sentence = ev.target.value; autoGrow(ev.target); markPeriodDirty(rec); } });
  requestAnimationFrame(() => autoGrow(sentence));
  wrap.append(h('section', { class: 'card' }, h('h2', null, '✍️ Der Monat in einem Satz'), sentence));

  // Kalender
  const metric = pickMetric(state.monthMetric);
  const offset = (dateOf(first).getDay() + 6) % 7;
  const grid = h('div', { class: 'cal' }, WD.map((w) => h('span', { class: 'cal-wd' }, w)),
    Array.from({ length: offset }, () => h('span')),
    keys.map((k) => {
      const e = map.get(k);
      const lv = metric.level(e);
      return h('button', { class: `cal-day ${lv ? 'r' + lv : ''} ${k === todayKey() ? 'today' : ''}`, disabled: k > todayKey(), onclick: () => go('today', { date: k }) }, dateOf(k).getDate());
    }));
  wrap.append(h('section', { class: 'card' }, h('h2', null, 'Kalender'),
    metricChips(metric.id, (id) => { state.monthMetric = id; render(); }), grid, legend(metric)));

  wrap.append(avgBars('Zustand im Schnitt', catsOf('state'), catAverages(keys, map, catsOf('state')), catAverages(prevKeys, map, catsOf('state'))));
  // Lebensbereiche aus den Wochenrückblicken dieses Monats
  const areas = catsOf('area');
  const weekRecs = [...state.periods.values()].filter((p) => p.type === 'week' && p.week.slice(0, 7) === first.slice(0, 7));
  const weekAreaAvg = {};
  for (const c of areas) weekAreaAvg[c.id] = avg(weekRecs.map((r) => r.areas?.[c.id]).filter(isRating));
  wrap.append(avgBars('Lebensbereiche (aus Wochenrückblicken)', areas, weekAreaAvg, null, 'Noch keine Wochenrückblicke in diesem Monat.'));
  wrap.append(habitStats(keys, map));

  // Sport nach Art
  const byType = new Map();
  for (const k of keys) for (const s of map.get(k)?.sport || []) byType.set(s.type, (byType.get(s.type) || 0) + (Number(s.minutes) || 0));
  const types = new Map(S().sportTypes.map((t) => [t.id, t.label]));
  const sportCard = h('section', { class: 'card' }, h('h2', null, 'Sport nach Art', h('span', { class: 'h-meta' }, `${keys.filter((k) => sportMinutes(map.get(k)) > 0).length} Sporttage`)));
  if (!byType.size) sportCard.append(h('p', { class: 'muted' }, 'Kein Sport eingetragen.'));
  [...byType.entries()].sort((x, y) => y[1] - x[1]).forEach(([t, m]) => sportCard.append(h('div', { class: 'kv-row' }, h('span', null, types.get(t) || t), h('b', null, minutes(m)))));
  wrap.append(sportCard);

  // Wochenziele des Monats
  const goals = weekRecs.filter((r) => (r.goal || '').trim()).sort((x, y) => x.week.localeCompare(y.week));
  if (goals.length) {
    const card = h('section', { class: 'card' }, h('h2', null, '🎯 Wochenziele'));
    for (const r of goals) {
      const result = state.periods.get(weekId(addDays(r.week, 7)))?.goalResult;
      card.append(h('div', { class: 'kv-row' }, h('span', null, h('span', { class: 'hl-date' }, `KW ${isoWeek(r.week)}`), h('br'), r.goal),
        h('b', null, { yes: '✓', partly: '½', no: '✗' }[result] || '')));
    }
    wrap.append(card);
  }
  const ts = tagStats(keys, map); if (ts) wrap.append(ts);
  const starred = new Set(weekRecs.flatMap((r) => r.top || []));
  wrap.append(highlightList(keys, map, 'Highlights des Monats', starred));
  return wrap;
}

function legend(metric) {
  if (metric.kind === 'rating') return h('div', { class: 'legend' }, h('span', null, 'schlecht'), [1, 2, 3, 4, 5].map((v) => h('span', { class: `lg r${v}` })), h('span', null, 'super'));
  return h('div', { class: 'legend' }, h('span', null, 'wenig / nein'), [3, 4, 5].map((v) => h('span', { class: `lg r${v}` })), h('span', null, 'viel / ja'));
}

function tile(v, l) { return h('div', { class: 'tile' }, h('span', { class: 'tile-v' }, v), h('span', { class: 'tile-l' }, l)); }

// ---------------- Jahr ----------------
function reviewYear(map) {
  const year = Number(state.reviewAnchor.slice(0, 4));
  const thisYear = new Date().getFullYear();
  const yKeys = rangeKeys(`${year}-01-01`, (new Date(year, 1, 29).getMonth() === 1) ? 366 : 365);
  const wrap = h('div');
  wrap.append(navHead(String(year), 'Jahresübersicht',
    () => { state.reviewAnchor = `${year - 1}-12-01`; render(); },
    () => { state.reviewAnchor = `${year + 1}-01-01`; render(); }, year >= thisYear));

  const written = yKeys.filter((k) => map.has(k)).length;
  const sportDays = yKeys.filter((k) => sportMinutes(map.get(k)) > 0).length;
  const firstState = catsOf('state')[0];
  const moodAvg = firstState ? catAverages(yKeys, map, [firstState])[firstState.id] : null;
  wrap.append(h('div', { class: 'tiles' }, tile(`${written}`, 'Tage geschrieben'), tile(`${sportDays}`, 'Sporttage'), tile(fmtNum(moodAvg), firstState ? `Ø ${firstState.label}` : 'Ø')));

  const metric = pickMetric(state.yearMetric);
  // Jahr in Pixeln
  const px = h('div', { class: 'yp' });
  for (let m = 0; m < 12; m++) {
    const mk = `${year}-${pad(m + 1)}-01`;
    const n = daysInMonth(mk);
    px.append(h('span', { class: 'yp-m' }, MONTHS[m]));
    for (let d = 1; d <= 31; d++) {
      if (d > n) { px.append(h('span')); continue; }
      const k = `${year}-${pad(m + 1)}-${pad(d)}`;
      const lv = metric.level(map.get(k));
      px.append(h('button', { class: `yp-d ${lv ? 'r' + lv : ''} ${k > todayKey() ? 'future' : ''}`, 'aria-label': fmtShort(k), disabled: k > todayKey(), onclick: () => go('today', { date: k }) }));
    }
  }
  wrap.append(h('section', { class: 'card' }, h('h2', null, 'Jahr in Pixeln'),
    metricChips(metric.id, (id) => { state.yearMetric = id; render(); }), px, legend(metric)));

  // Verlauf über die Monate
  const vals = Array.from({ length: 12 }, (_, m) => metric.month(monthKeys(`${year}-${pad(m + 1)}-01`), map));
  const max = metric.max(vals.filter((v) => v != null));
  const bars = h('div', { class: 'month-bars' }, vals.map((v, m) => {
    const b = h('div', { class: `mb-bar ${metric.kind === 'rating' && v != null ? 'r' + Math.round(v) : ''}` });
    b.style.height = v == null ? '0' : `${Math.max(2, (v / (max || 1)) * 100)}%`;
    return h('button', { class: 'wb', onclick: () => { state.reviewMode = 'month'; state.reviewAnchor = `${year}-${pad(m + 1)}-01`; render(); } },
      h('span', { class: 'wb-val' }, v == null ? '' : metric.fmt(v)), h('div', { class: 'wb-track' }, b), h('span', { class: 'wb-lbl' }, MONTHS[m].slice(0, 1)));
  }));
  wrap.append(h('section', { class: 'card' }, h('h2', null, 'Verlauf', h('span', { class: 'h-meta' }, metric.label)), bars));

  // Dein Jahr in Sätzen
  const sentences = Array.from({ length: 12 }, (_, m) => [m, state.periods.get(`M:${year}-${pad(m + 1)}`)?.sentence]).filter(([, s]) => (s || '').trim());
  const sc = h('section', { class: 'card' }, h('h2', null, 'Dein Jahr in Sätzen'));
  if (!sentences.length) sc.append(h('p', { class: 'muted' }, 'Noch keine Monats-Sätze. Du schreibst sie im Monatsrückblick.'));
  for (const [m, s] of sentences) sc.append(h('button', { class: 'hl-item', onclick: () => { state.reviewMode = 'month'; state.reviewAnchor = `${year}-${pad(m + 1)}-01`; render(); } },
    h('span', { class: 'hl-date' }, monthName(`${year}-${pad(m + 1)}-01`)), h('span', null, s)));
  wrap.append(sc);
  return wrap;
}

// ---------------- Muster / Zusammenhänge ----------------
function computeInsights(es) {
  const MIN = 3;
  const drivers = [{ phrase: 'An Tagen mit Sport', test: (e) => sportMinutes(e) > 0 }];
  for (const hb of active(S().habits)) drivers.push({ phrase: `An Tagen mit „${hb.label}“`, test: (e) => !!e.habits?.[hb.id] });
  for (const n of active(S().numbers)) {
    const vals = es.map((e) => e.numbers?.[n.id]).filter((v) => typeof v === 'number').sort((a, b) => a - b);
    if (vals.length < 2 * MIN) continue;
    const step = Number(n.step) || 1;
    let thr = Math.round(vals[Math.floor(vals.length / 2)] / step) * step;
    if (thr <= vals[0]) thr = vals[0] + step;
    drivers.push({ phrase: `Bei mindestens ${fmtPlain(thr)} ${n.unit || ''} „${n.label}“`.replace(/\s+/g, ' '), test: (e) => { const v = e.numbers?.[n.id]; return typeof v === 'number' ? v >= thr : undefined; } });
  }
  const tagCount = new Map();
  for (const e of es) for (const t of e.tags || []) tagCount.set(t.toLowerCase(), [(tagCount.get(t.toLowerCase())?.[0] || 0) + 1, t]);
  for (const [l, [n, t]] of tagCount) if (n >= MIN) drivers.push({ phrase: `An Tagen mit #${t}`, test: (e) => (e.tags || []).some((x) => x.toLowerCase() === l) });
  drivers.push({ phrase: 'Am Wochenende', test: (e) => { const d = dateOf(e.date).getDay(); return d === 0 || d === 6; } });

  const outcomes = [...catsOf('state'), ...catsOf('area')];
  const res = [];
  for (const d of drivers) {
    for (const c of outcomes) {
      const A = [], B = [];
      for (const e of es) {
        const v = e.ratings?.[c.id];
        if (!isRating(v)) continue;
        const t = d.test(e);
        if (t === undefined) continue;
        (t ? A : B).push(v);
      }
      if (A.length < MIN || B.length < MIN) continue;
      const a = avg(A), b = avg(B), diff = a - b;
      if (Math.abs(diff) < 0.3) continue;
      res.push({ d, c, a, b, diff, nA: A.length, nB: B.length, score: Math.abs(diff) * Math.sqrt(Math.min(A.length, B.length)) });
    }
  }
  return res.sort((x, y) => y.score - x.score);
}

function reviewPatterns(all) {
  const wrap = h('div');
  wrap.append(h('div', { class: 'chips' }, [['30', 'Letzte 30 Tage'], ['90', '90 Tage'], ['all', 'Alles']].map(([id, l]) =>
    h('button', { class: `chip ${state.patternRange === id ? 'on' : ''}`, onclick: () => { state.patternRange = id; render(); } }, l))));
  const from = state.patternRange === 'all' ? '0000-00-00' : addDays(todayKey(), -(Number(state.patternRange) - 1));
  const es = all.filter((e) => e.date >= from && e.date <= todayKey());

  const card = h('section', { class: 'card' }, h('h2', null, '🔍 Zusammenhänge', h('span', { class: 'h-meta' }, `${es.length} Tage`)));
  if (es.length < 10) {
    card.append(h('p', { class: 'muted' }, `Noch zu wenig Daten (${es.length} Tage). Ab etwa 2 Wochen mit Einträgen erscheinen hier Muster – z. B. wie Sport, Schlaf oder Gewohnheiten mit deiner Stimmung zusammenhängen.`));
  } else {
    const ins = computeInsights(es);
    if (!ins.length) card.append(h('p', { class: 'muted' }, 'Bisher keine deutlichen Unterschiede gefunden. Je mehr Tage, desto klarer werden Muster.'));
    const shown = state.showAllInsights ? ins : ins.slice(0, 8);
    for (const r of shown) {
      const up = r.diff > 0;
      const fill = h('div', { class: `bar-fill ${up ? 'r5' : 'r1'}` }); fill.style.width = `${Math.min(100, (Math.abs(r.diff) / 2) * 100)}%`;
      card.append(h('div', { class: 'insight' },
        h('p', null, `${r.d.phrase}: `, h('b', null, `${r.c.emoji || ''} ${r.c.label}`), ` im Schnitt `, h('b', { class: up ? 'ok' : 'bad' }, `${fmtNum(Math.abs(r.diff))} ${up ? 'höher' : 'niedriger'}`)),
        h('div', { class: 'insight-meta' }, h('div', { class: 'bar' }, fill), h('span', null, `${fmtNum(r.a)} statt ${fmtNum(r.b)} · ${r.nA} vs. ${r.nB} Tage`))));
    }
    if (ins.length > 8) card.append(h('button', { class: 'link-btn', onclick: () => { state.showAllInsights = !state.showAllInsights; render(); } }, state.showAllInsights ? 'Weniger anzeigen' : `Alle ${ins.length} anzeigen`));
  }
  card.append(h('p', { class: 'muted small' }, 'Zusammenhang heißt nicht Ursache – und bei wenigen Tagen kann auch Zufall dahinterstecken. Berechnet nur auf deinem Handy.'));
  wrap.append(card);

  // Wochentage
  const sc = catsOf('state');
  if (sc.length) {
    if (!sc.find((c) => c.id === state.weekdayCat)) state.weekdayCat = sc[0].id;
    const c = sc.find((x) => x.id === state.weekdayCat);
    const vals = WD.map((_, i) => avg(es.filter((e) => (dateOf(e.date).getDay() + 6) % 7 === i).map((e) => e.ratings?.[c.id]).filter(isRating)));
    const bars = h('div', { class: 'week-bars' }, vals.map((v, i) => {
      const b = h('div', { class: `mb-bar ${v != null ? 'r' + Math.round(v) : ''}` }); b.style.height = v == null ? '0' : `${(v / 5) * 100}%`;
      return h('div', { class: 'wb' }, h('span', { class: 'wb-val' }, v == null ? '' : fmtNum(v)), h('div', { class: 'wb-track' }, b), h('span', { class: 'wb-lbl' }, WD[i]));
    }));
    wrap.append(h('section', { class: 'card' }, h('h2', null, 'Nach Wochentag'),
      h('div', { class: 'chips scroll' }, sc.map((x) => h('button', { class: `chip ${x.id === c.id ? 'on' : ''}`, onclick: () => { state.weekdayCat = x.id; render(); } }, `${x.emoji || ''} ${x.label}`))),
      bars));
  }
  return wrap;
}

// ---------------- Suche + Tag-Filter ----------------
function reviewSearch(all) {
  const wrap = h('div');
  const results = h('div');
  const fields = new Map(S().fields.map((f) => [f.id, f.label]));
  const sorted = [...all].sort((a, b) => b.date.localeCompare(a.date));
  const tagCounts = new Map();
  for (const e of all) for (const t of e.tags || []) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);

  const run = () => {
    const q = state.search.trim().toLowerCase();
    const tag = state.searchTag?.toLowerCase();
    results.replaceChildren();
    if (q.length < 2 && !tag) { results.append(h('p', { class: 'muted center' }, `${all.length} Einträge insgesamt. Suchbegriff eingeben oder einen Tag wählen.`)); return; }
    const pool = tag ? sorted.filter((e) => (e.tags || []).some((t) => t.toLowerCase() === tag)) : sorted;
    let count = 0;
    if (q.length < 2) {
      for (const e of pool) {
        const text = (e.texts?.highlight || Object.values(e.texts || {}).find((t) => (t || '').trim()) || '').trim();
        results.append(h('button', { class: 'hl-item', onclick: () => go('today', { date: e.date }) },
          h('span', { class: 'hl-date' }, fmtShort(e.date) + ((e.tags || []).length ? ' · ' + e.tags.map((t) => '#' + t).join(' ') : '')),
          h('span', null, text || '(kein Text)')));
        count++;
      }
    } else {
      for (const e of pool) {
        const hits = [];
        for (const [fid, t] of Object.entries(e.texts || {})) {
          const i = (t || '').toLowerCase().indexOf(q);
          if (i >= 0) hits.push({ field: fields.get(fid) || fid, text: t, i });
        }
        for (const s of e.sport || []) if ((s.note || '').toLowerCase().includes(q)) hits.push({ field: 'Sport', text: s.note, i: s.note.toLowerCase().indexOf(q) });
        for (const r of hits) {
          if (count >= 200) break;
          const start = Math.max(0, r.i - 60);
          results.append(h('button', { class: 'hl-item', onclick: () => go('today', { date: e.date }) },
            h('span', { class: 'hl-date' }, `${fmtShort(e.date)} · ${r.field}`),
            h('span', null, (start ? '… ' : '') + r.text.slice(start, r.i), h('mark', null, r.text.slice(r.i, r.i + q.length)),
              r.text.slice(r.i + q.length, r.i + q.length + 80) + (r.text.length > r.i + q.length + 80 ? ' …' : ''))));
          count++;
        }
      }
    }
    if (!count) results.append(h('p', { class: 'muted center' }, 'Nichts gefunden.'));
    else results.prepend(h('p', { class: 'muted small' }, `${count} Treffer`));
  };
  wrap.append(h('input', { type: 'search', class: 'search', placeholder: 'In allen Einträgen suchen …', value: state.search,
    oninput: (ev) => { state.search = ev.target.value; run(); } }));
  if (tagCounts.size) {
    wrap.append(h('div', { class: 'chips scroll tagfilter' }, [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) =>
      h('button', { class: `chip ${state.searchTag === t ? 'on' : ''}`, onclick: () => { state.searchTag = state.searchTag === t ? null : t; render(); } }, `#${t} · ${n}`))));
  }
  wrap.append(h('section', { class: 'card' }, results));
  run();
  return wrap;
}

// =====================================================================
//  ANSICHT: EINSTELLUNGEN
// =====================================================================
let settingsSaveTimer;
function saveSettingsSoon() {
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => store.saveSettings().then(() => toast('Gespeichert ✓')), 600);
}

async function viewSettings() {
  const wrap = h('div', { class: 'view settings' });
  const est = await store.estimate();
  const snaps = await store.listSnapshots();
  const ago = daysAgo(store.meta.lastBackupAt);

  // ---- Datensicherheit ----
  wrap.append(h('section', { class: 'card' },
    h('h2', null, '🛟 Datensicherheit'),
    h('div', { class: 'kv-row' }, h('span', null, 'Einträge'), h('b', null, String(state.entryDates.size))),
    h('div', { class: 'kv-row' }, h('span', null, 'Gespeichert'), h('b', null, 'nur auf diesem Gerät')),
    h('div', { class: 'kv-row' }, h('span', null, 'Als Home-Bildschirm-App'), h('b', { class: standalone() ? 'ok' : 'bad' }, standalone() ? 'ja ✓' : 'nein – bitte hinzufügen')),
    h('div', { class: 'kv-row' }, h('span', null, 'Dauerhafter Speicher'), h('b', { class: state.persisted ? 'ok' : '' }, state.persisted ? 'bestätigt ✓' : state.persisted === false ? 'nicht bestätigt' : 'unbekannt')),
    h('div', { class: 'kv-row' }, h('span', null, 'Letztes Backup'), h('b', { class: ago == null || ago >= 7 ? 'bad' : 'ok' }, ago == null ? 'noch nie' : ago === 0 ? 'heute ✓' : `vor ${ago} Tagen`)),
    est?.usage != null ? h('div', { class: 'kv-row' }, h('span', null, 'Belegter Speicher'), h('b', null, `${(est.usage / 1024).toFixed(0)} KB`)) : null,
    h('p', { class: 'muted small' }, 'Die App sendet nichts ins Internet – das ist technisch gesperrt. Damit nichts verloren geht, speichere regelmäßig ein Backup, z. B. in iCloud Drive („Dateien“-App).'),
    h('div', { class: 'btn-col' },
      h('button', { class: 'btn primary', onclick: () => backupFlow(true) }, '🔒 Verschlüsseltes Backup speichern'),
      h('button', { class: 'btn', onclick: () => backupFlow(false) }, 'Backup ohne Passwort speichern'),
      h('button', { class: 'btn', onclick: importFlow }, 'Backup wiederherstellen / importieren'),
      h('button', { class: 'btn', onclick: markdownExport }, 'Als lesbaren Text exportieren (Markdown)'))));

  // ---- Sicherungspunkte ----
  const snapCard = h('section', { class: 'card' },
    h('h2', null, '⏪ Sicherungspunkte im Gerät'),
    h('p', { class: 'muted small' }, 'Die App legt täglich und vor jedem Update/Import automatisch einen Sicherungspunkt an (die letzten 30). Das schützt vor Fehlern beim Umbauen – ersetzt aber kein Backup außerhalb des Handys.'),
    h('button', { class: 'btn small', onclick: async () => { await flushAll(); await store.snapshot('Manuell'); toast('Sicherungspunkt angelegt'); render(); } }, '+ Jetzt Sicherungspunkt anlegen'));
  const snapList = h('div', { class: 'snap-list' });
  for (const sn of snaps.slice(0, 10)) {
    snapList.append(h('div', { class: 'kv-row' },
      h('span', null, h('b', null, new Date(sn.createdAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })), h('br'), h('span', { class: 'muted small' }, `${sn.reason} · ${sn.count} Einträge`)),
      h('button', { class: 'btn small', onclick: async () => {
        if (!(await confirmDlg('Wiederherstellen?', `Alle Daten werden auf den Stand vom ${new Date(sn.createdAt).toLocaleString('de-DE')} zurückgesetzt. Der aktuelle Stand wird vorher als Sicherungspunkt gespeichert.`, 'Wiederherstellen'))) return;
        await flushAll();
        await store.restoreSnapshot(sn.id);
        await afterDataChange('Wiederhergestellt ✓');
      } }, 'Zurück')));
  }
  if (snaps.length > 10) snapList.append(h('p', { class: 'muted small' }, `… und ${snaps.length - 10} ältere`));
  snapCard.append(snapList);
  wrap.append(snapCard);

  // ---- Anpassbare Listen ----
  wrap.append(listEditor({
    key: 'categories', title: 'Bewertungen (1–5)', prefix: 'c',
    note: '„Täglicher Zustand“ erscheint jeden Tag im Schnell-Modus. „Lebensbereiche“ bewertest du im Wochenrückblick (und optional täglich im Ausführlich-Modus).',
    extras: (item, draw) => [
      h('select', { class: 'group-in', 'aria-label': 'Art', onchange: (ev) => { item.group = ev.target.value; saveSettingsSoon(); draw(); } },
        h('option', { value: 'state', selected: item.group === 'state' }, 'Täglicher Zustand'),
        h('option', { value: 'area', selected: item.group === 'area' }, 'Lebensbereich')),
      h('input', { class: 'hint-in', placeholder: 'Erklärung (optional, z. B. „5 = entspannt“)', value: item.hint || '', oninput: (ev) => { item.hint = ev.target.value; saveSettingsSoon(); } }),
    ],
    addButtons: [{ label: '+ Täglicher Zustand', make: () => ({ emoji: '⭐', group: 'state' }) }, { label: '+ Lebensbereich', make: () => ({ emoji: '⭐', group: 'area' }) }],
  }));
  wrap.append(listEditor({ key: 'habits', title: 'Gewohnheiten (abhaken)', prefix: 'hb', addButtons: [{ label: '+ Gewohnheit', make: () => ({ emoji: '✨' }) }] }));
  wrap.append(listEditor({
    key: 'numbers', title: 'Zahlen (z. B. Schlafstunden)', prefix: 'n',
    extras: (item) => h('div', { class: 'edit-inline' },
      h('label', null, 'Einheit', h('input', { value: item.unit || '', oninput: (ev) => { item.unit = ev.target.value; saveSettingsSoon(); } })),
      h('label', null, 'Startwert', h('input', { inputmode: 'decimal', value: item.start ?? '', oninput: (ev) => { item.start = parseFloat(ev.target.value.replace(',', '.')) || 0; saveSettingsSoon(); } })),
      h('label', null, 'Schritt', h('input', { inputmode: 'decimal', value: item.step ?? 1, oninput: (ev) => { item.step = parseFloat(ev.target.value.replace(',', '.')) || 1; saveSettingsSoon(); } }))),
    addButtons: [{ label: '+ Zahl', make: () => ({ emoji: '🔢', unit: '', step: 1, start: 0, min: 0, max: 9999 }) }],
  }));
  wrap.append(listEditor({
    key: 'fields', title: 'Textfelder', prefix: 'f', emoji: false,
    extras: (item) => [
      h('input', { class: 'hint-in', placeholder: 'Hinweistext (optional)', value: item.hint || '', oninput: (ev) => { item.hint = ev.target.value; saveSettingsSoon(); } }),
      h('div', { class: 'edit-opts' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!item.quick, onchange: (ev) => { item.quick = ev.target.checked; saveSettingsSoon(); } }), 'im Schnell-Modus'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!item.big, onchange: (ev) => { item.big = ev.target.checked; saveSettingsSoon(); } }), 'großes Feld'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!item.intention, onchange: (ev) => { item.intention = ev.target.checked; saveSettingsSoon(); } }), 'Vorsatz (am nächsten Tag abfragen)')),
    ],
    addButtons: [{ label: '+ Textfeld', make: () => ({ hint: '' }) }],
  }));
  wrap.append(listEditor({ key: 'sportTypes', title: 'Sportarten', prefix: 'sp', emoji: false, addButtons: [{ label: '+ Sportart', make: () => ({}) }] }));

  // ---- Tag-Vorschläge ----
  wrap.append(h('section', { class: 'card' },
    h('h2', null, 'Tag-Vorschläge'),
    h('p', { class: 'muted small' }, 'Durch Komma getrennt. Deine meistgenutzten Tags werden zusätzlich automatisch vorgeschlagen.'),
    h('textarea', { rows: 2, value: S().tagSuggestions.join(', '), oninput: (ev) => { S().tagSuggestions = ev.target.value.split(',').map(normTag).filter(Boolean); saveSettingsSoon(); } })));

  // ---- Fragen des Tages ----
  wrap.append(h('section', { class: 'card' },
    h('h2', null, 'Fragen des Tages'),
    h('p', { class: 'muted small' }, 'Eine Frage pro Zeile. Jeden Tag wird eine davon über dem großen Textfeld angezeigt.'),
    h('textarea', { class: 'big', rows: 8, value: S().prompts.join('\n'), oninput: (ev) => { S().prompts = ev.target.value.split('\n').map((x) => x.trim()).filter(Boolean); saveSettingsSoon(); } })));

  // ---- Über ----
  wrap.append(h('section', { class: 'card' },
    h('h2', null, 'Über'),
    h('div', { class: 'kv-row' }, h('span', null, 'App-Version'), h('b', null, APP_VERSION)),
    h('div', { class: 'kv-row' }, h('span', null, 'Datenformat'), h('b', null, `Schema ${SCHEMA_VERSION}`)),
    h('p', { class: 'muted small' }, 'Tipp zum Diktieren: Tippe in ein Textfeld und dann auf das Mikrofon unten rechts auf der Tastatur.'),
    h('p', { class: 'muted small' }, 'Tipp zur Erinnerung: Lege in der Erinnerungen-App eine tägliche Erinnerung (z. B. 21:30) und eine für Sonntag (Wochenrückblick) an.')));
  return wrap;
}

function listEditor({ key, title, note, prefix, emoji = true, extras, addButtons }) {
  const card = h('section', { class: 'card' });
  const draw = () => {
    const list = S()[key];
    card.replaceChildren(h('h2', null, title));
    if (note) card.append(h('p', { class: 'muted small' }, note));
    list.forEach((item, i) => {
      card.append(h('div', { class: `edit-row ${item.archived ? 'archived' : ''}` },
        h('div', { class: 'edit-main' },
          emoji ? h('input', { class: 'emoji-in', value: item.emoji || '', maxlength: 4, 'aria-label': 'Emoji', oninput: (ev) => { item.emoji = ev.target.value; saveSettingsSoon(); } }) : null,
          h('input', { class: 'label-in', value: item.label, 'aria-label': 'Bezeichnung', oninput: (ev) => { item.label = ev.target.value; saveSettingsSoon(); } }),
          h('button', { class: 'icon-btn small', disabled: i === 0, 'aria-label': 'Nach oben', onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; saveSettingsSoon(); draw(); } }, '↑'),
          h('button', { class: 'icon-btn small', disabled: i === list.length - 1, 'aria-label': 'Nach unten', onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; saveSettingsSoon(); draw(); } }, '↓')),
        extras ? extras(item, draw) : null,
        h('div', { class: 'edit-opts' },
          h('button', { class: 'link-btn', onclick: () => { item.archived = !item.archived; saveSettingsSoon(); draw(); } }, item.archived ? 'Wieder einblenden' : 'Ausblenden'))));
    });
    card.append(h('p', { class: 'muted small' }, 'Ausblenden löscht nichts – alle bisherigen Daten bleiben. Umbenennen nur für andere Formulierungen; für eine neue Bedeutung lieber ausblenden und neu anlegen.'));
    card.append(h('div', { class: 'btn-row' }, (addButtons || []).map((b) => h('button', { class: 'btn small', onclick: () => {
      list.push({ id: newId(prefix), label: 'Neu', ...b.make() });
      saveSettingsSoon(); draw();
      const ins = card.querySelectorAll('.label-in'); const last = ins[ins.length - 1]; last.focus(); last.select();
    } }, b.label))));
  };
  draw();
  return card;
}

// =====================================================================
//  BACKUP / IMPORT / EXPORT
// =====================================================================
function stamp() { const d = new Date(); return `${keyOf(d)}_${pad(d.getHours())}${pad(d.getMinutes())}`; }

async function deliverFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (err) { if (err.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

async function backupFlow(encrypted) {
  await flushAll();
  let pass = null;
  if (encrypted) {
    const p1 = h('input', { type: 'password', placeholder: 'Passwort', autocomplete: 'new-password' });
    const p2 = h('input', { type: 'password', placeholder: 'Passwort wiederholen', autocomplete: 'new-password' });
    const err = h('p', { class: 'error-text' });
    const ok = await modal({
      title: '🔒 Verschlüsseltes Backup',
      body: [h('p', null, 'Ohne dieses Passwort kann niemand das Backup öffnen – auch du nicht. Schreib es dir sicher auf (z. B. im Passwort-Manager).'), p1, p2, err],
      actions: [{ label: 'Abbrechen', value: false }, { label: 'Weiter', value: true, kind: 'primary', validate: () => {
        if (p1.value.length < 6) { err.textContent = 'Mindestens 6 Zeichen.'; return false; }
        if (p1.value !== p2.value) { err.textContent = 'Die Passwörter stimmen nicht überein.'; return false; }
        return true;
      } }],
    });
    if (!ok) return;
    pass = p1.value;
  }
  let blob, name;
  try {
    const data = await store.exportData();
    const payload = encrypted ? await encryptBackup(data, pass) : data;
    blob = new Blob([JSON.stringify(payload, null, encrypted ? 0 : 1)], { type: 'application/json' });
    name = `tagebuch-backup_${stamp()}${encrypted ? '_verschluesselt' : ''}.json`;
  } catch (e) { toast('Backup fehlgeschlagen: ' + e.message, 'error'); return; }

  // Zweiter Schritt: Teilen braucht einen frischen Tipp (iOS-Vorgabe)
  const go2 = await modal({
    title: 'Backup ist bereit',
    body: [h('p', null, `${state.entryDates.size} Einträge · ${(blob.size / 1024).toFixed(1)} KB`), h('p', { class: 'muted small' }, 'Wähle im nächsten Schritt „In Dateien sichern“ und dann einen Ordner in iCloud Drive.')],
    actions: [{ label: 'Abbrechen', value: false }, { label: 'Sichern …', value: true, kind: 'primary' }],
  });
  if (!go2) return;
  const done = await deliverFile(blob, name);
  if (done) {
    store.meta.lastBackupAt = new Date().toISOString();
    await store.saveMeta();
    toast('Backup gespeichert ✓');
    render();
  }
}

function importFlow() {
  const input = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    input.remove();
    if (!f) return;
    try {
      let obj = JSON.parse(await f.text());
      if (obj?.format === 'tagebuch-backup-encrypted') {
        const p = h('input', { type: 'password', placeholder: 'Passwort des Backups' });
        const err = h('p', { class: 'error-text' });
        let decrypted = null;
        const ok = await modal({ title: '🔒 Passwort eingeben', body: [p, err],
          actions: [{ label: 'Abbrechen', value: false }, { label: 'Entschlüsseln', value: true, kind: 'primary', validate: async () => {
            try { decrypted = await decryptBackup(obj, p.value); return true; } catch (e) { err.textContent = e.message; return false; }
          } }] });
        if (!ok) return;
        obj = decrypted;
      }
      const data = store.parseBackup(obj);
      const choice = await modal({
        title: 'Backup einspielen',
        body: [h('p', null, `${data.entries.length} Einträge vom ${new Date(data.exportedAt).toLocaleString('de-DE')}.`),
          h('p', { class: 'muted small' }, '„Zusammenführen“ behält alles Vorhandene und ergänzt nur Neues/Neueres. „Ersetzen“ setzt alles auf den Stand des Backups. In beiden Fällen wird vorher ein Sicherungspunkt angelegt.')],
        actions: [{ label: 'Abbrechen', value: null }, { label: 'Ersetzen', value: 'replace', kind: 'danger' }, { label: 'Zusammenführen', value: 'merge', kind: 'primary' }],
      });
      if (!choice) return;
      await flushAll();
      await store.snapshot('Vor Import');
      if (choice === 'replace') { await store.replaceAll(data); await afterDataChange(`${data.entries.length} Einträge wiederhergestellt ✓`); }
      else { const r = await store.mergeIn(data); await afterDataChange(`${r.added} neu, ${r.updated} aktualisiert ✓`); }
    } catch (e) {
      toast(e.message || 'Datei konnte nicht gelesen werden.', 'error');
    }
  });
  document.body.append(input);
  input.click();
}

async function afterDataChange(msg) {
  state.entryDates = new Set(await store.entryDates());
  state.periods = new Map((await store.allPeriods()).map((p) => [p.id, p]));
  await refreshTagCounts();
  await loadEntry(state.date);
  toast(msg);
  render();
}

async function markdownExport() {
  await flushAll();
  const data = await store.exportData();
  const s = data.settings;
  const cats = new Map(s.categories.map((c) => [c.id, c]));
  const fields = new Map(s.fields.map((f) => [f.id, f]));
  const sports = new Map(s.sportTypes.map((t) => [t.id, t.label]));
  const habits = new Map((s.habits || []).map((x) => [x.id, x.label]));
  const nums = new Map((s.numbers || []).map((x) => [x.id, x]));
  const done = { yes: 'geschafft', partly: 'teilweise', no: 'nicht geschafft' };
  const lines = ['# Mein Tagebuch', '', `Exportiert am ${new Date().toLocaleString('de-DE')} · ${data.entries.length} Einträge`, ''];
  for (const e of [...data.entries].sort((a, b) => a.date.localeCompare(b.date))) {
    lines.push(`## ${fmt(e.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`, '');
    const r = Object.entries(e.ratings || {}).map(([id, v]) => `${cats.get(id)?.label || id}: ${v ? v + '/5' : '–'}`);
    if (r.length) lines.push(`**Bewertungen:** ${r.join(' · ')}`, '');
    const n = Object.entries(e.numbers || {}).map(([id, v]) => `${nums.get(id)?.label || id}: ${fmtPlain(v)} ${nums.get(id)?.unit || ''}`.trim());
    if (n.length) lines.push(`**Zahlen:** ${n.join(' · ')}`, '');
    const hb = Object.entries(e.habits || {}).filter(([, v]) => v).map(([id]) => habits.get(id) || id);
    if (hb.length) lines.push(`**Gewohnheiten:** ${hb.join(', ')}`, '');
    if ((e.sport || []).length) lines.push(`**Sport:** ${e.sport.map((x) => `${sports.get(x.type) || x.type} ${x.minutes} min${x.note ? ` (${x.note})` : ''}`).join(', ')}`, '');
    if ((e.tags || []).length) lines.push(`**Tags:** ${e.tags.map((t) => '#' + t).join(' ')}`, '');
    if (e.intentionDone) lines.push(`**Vorsatz von gestern:** ${done[e.intentionDone] || e.intentionDone}`, '');
    for (const [fid, t] of Object.entries(e.texts || {})) if ((t || '').trim()) lines.push(`**${fields.get(fid)?.label || fid}**`, '', t.trim(), '');
  }
  const periods = data.periods || [];
  if (periods.length) {
    lines.push('# Rückblicke', '');
    for (const p of periods) {
      if (p.type === 'month' && (p.sentence || '').trim()) lines.push(`## ${monthName(p.month + '-01')} ${p.month.slice(0, 4)}`, '', p.sentence.trim(), '');
      if (p.type === 'week') {
        lines.push(`## Woche ab ${fmt(p.week, { day: 'numeric', month: 'long', year: 'numeric' })} (KW ${isoWeek(p.week)})`, '');
        const ar = Object.entries(p.areas || {}).map(([id, v]) => `${cats.get(id)?.label || id}: ${v ? v + '/5' : '–'}`);
        if (ar.length) lines.push(`**Lebensbereiche:** ${ar.join(' · ')}`, '');
        if ((p.top || []).length) lines.push(`**Beste Momente:** ${p.top.map((k) => fmtShort(k)).join(', ')}`, '');
        if (p.goalResult) lines.push(`**Ziel der Vorwoche:** ${done[p.goalResult]}`, '');
        if ((p.change || '').trim()) lines.push(`**Ändern:** ${p.change.trim()}`, '');
        if ((p.goal || '').trim()) lines.push(`**Ziel:** ${p.goal.trim()}`, '');
      }
    }
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
  const ok = await modal({ title: 'Text-Export bereit', body: [h('p', null, 'Eine lesbare Textdatei mit allen Einträgen – unverschlüsselt.')],
    actions: [{ label: 'Abbrechen', value: false }, { label: 'Sichern …', value: true, kind: 'primary' }] });
  if (ok) await deliverFile(blob, `tagebuch_${stamp()}.md`);
}

// =====================================================================
//  START
// =====================================================================
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  // Neu laden nur, wenn du selbst auf „Aktualisieren“ getippt hast (nicht beim allerersten Start)
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (state.updating && !refreshing) { refreshing = true; location.reload(); } });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const onWaiting = (w) => { state.swWaiting = w; if (state.view === 'today') render(); };
    if (reg.waiting && navigator.serviceWorker.controller) onWaiting(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) onWaiting(nw); });
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
}

// Statt endlos „Lade …“: jeden Fehler sichtbar machen (zum Weitergeben an Claude)
let started = false;
function fatal(err, where) {
  const msg = `${where}: ${err?.name || 'Fehler'}: ${err?.message || err}\n${(err?.stack || '').split('\n').slice(0, 4).join('\n')}\nApp ${APP_VERSION} · ${navigator.userAgent}`;
  const box = h('div', { class: 'card fatal' },
    h('h2', null, '⚠️ Da ist etwas schiefgelaufen'),
    h('p', null, 'Deine gespeicherten Daten sind davon nicht betroffen. Schick Claude einen Screenshot dieser Meldung.'),
    h('pre', null, msg),
    h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Neu laden'));
  if (!started) $('#main').replaceChildren(box); else $('#main').prepend(box);
}
window.addEventListener('error', (e) => fatal(e.error || e.message, 'Fehler'));
window.addEventListener('unhandledrejection', (e) => fatal(e.reason, 'Fehler (async)'));

async function start() {
  try {
    await store.init();
  } catch (e) {
    fatal(e, 'Datenspeicher öffnen');
    return;
  }
  state.persisted = await store.requestPersistence();
  state.entryDates = new Set(await store.entryDates());
  state.periods = new Map((await store.allPeriods()).map((p) => [p.id, p]));
  await refreshTagCounts();
  await store.dailySnapshot(todayKey());
  await loadEntry(todayKey());

  for (const b of document.querySelectorAll('.tabbar button')) b.addEventListener('click', () => {
    if (b.dataset.view === 'today' && state.view === 'today') return go('today', { date: todayKey() });
    go(b.dataset.view);
  });

  // Beim Verlassen/Wegwischen sofort speichern
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAll();
    else if (state.view === 'today' && state.date !== todayKey() && !state.dirty && state.lastSeenDay && state.lastSeenDay !== todayKey()) go('today', { date: todayKey() });
    state.lastSeenDay = todayKey();
  });
  window.addEventListener('pagehide', flushAll);
  state.lastSeenDay = todayKey();

  render();
  started = true;
  registerSW();
}

start().catch((e) => fatal(e, 'Start'));
