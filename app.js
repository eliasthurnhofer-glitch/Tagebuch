// =====================================================================
//  app.js – Oberfläche des Tagebuchs
//  Ansichten: Heute · Rückblick · Einstellungen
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
const dateOf = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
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
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const daysAgo = (iso) => iso ? Math.floor((Date.now() - new Date(iso)) / 86400000) : null;
const newId = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const active = (list) => list.filter((x) => !x.archived);
const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
const fmtNum = (n) => n == null ? '–' : n.toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const minutes = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim() : `${m} min`;
const hashStr = (s) => { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };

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
  reviewMode: 'week',
  reviewAnchor: todayKey(),
  monthCat: 'tag',
  search: '',
  persisted: null,
  swWaiting: null,
  hideInstall: false,
};
const S = () => store.settings;
const standalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ---------------------------------------------------------------------
//  Speichern des aktuellen Eintrags
// ---------------------------------------------------------------------
const KNOWN_KEYS = new Set(['date', 'ratings', 'sport', 'texts', 'createdAt', 'updatedAt']);
function blankEntry(date) { return { date, ratings: {}, sport: [], texts: {}, createdAt: null, updatedAt: null }; }
function isEmptyEntry(e) {
  if (Object.keys(e).some((k) => !KNOWN_KEYS.has(k))) return false; // unbekannte Daten nie verwerfen
  const hasRating = Object.values(e.ratings || {}).some((v) => v != null);
  const hasText = Object.values(e.texts || {}).some((v) => (v || '').trim());
  return !hasRating && !hasText && !(e.sport || []).length;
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
  } catch (err) {
    state.dirty = true;
    setSaveStatus('error');
    toast('Speichern fehlgeschlagen: ' + err.message, 'error');
  }
}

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
  state.entry.ratings ||= {}; state.entry.texts ||= {}; state.entry.sport ||= [];
}

// =====================================================================
//  NAVIGATION
// =====================================================================
async function go(view, opts = {}) {
  await flushSave();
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
//  ANSICHT: HEUTE
// =====================================================================
function viewToday() {
  const e = state.entry;
  const s = S();
  const quick = s.ui.mode === 'quick';
  const isToday = state.date === todayKey();

  const wrap = h('div', { class: 'view today' });

  // Hinweis-Banner
  wrap.append(banners());

  // Kopf mit Datum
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
    h('div', { id: 'week-dots', class: 'week-dots' }),
  );
  if (!isToday) wrap.append(h('button', { class: 'link-btn center', onclick: () => go('today', { date: todayKey() }) }, '→ zu heute springen'));

  // Modus Schnell / Ausführlich
  wrap.append(h('div', { class: 'segmented' },
    ['quick', 'full'].map((m) => h('button', { class: s.ui.mode === m ? 'on' : '', onclick: () => { s.ui.mode = m; store.saveSettings(); render(); } },
      m === 'quick' ? 'Schnell' : 'Ausführlich'))));

  // Rückblende
  wrap.append(flashback());

  // Bewertungen
  const rateCard = h('section', { class: 'card' }, h('h2', null, 'Wie zufrieden bist du?'));
  for (const c of active(s.categories)) rateCard.append(ratingRow(c));
  wrap.append(rateCard);

  // Textfelder (Highlight zuerst)
  const fields = active(s.fields).filter((f) => !quick || f.quick);
  const fieldCard = h('section', { class: 'card' });
  fields.forEach((f, i) => {
    if (f.id === 'frei' || f.big) {
      const prompts = s.prompts.filter(Boolean);
      if (prompts.length) fieldCard.append(h('div', { class: 'prompt' }, h('span', { class: 'eyebrow' }, 'Frage des Tages'), prompts[hashStr(state.date) % prompts.length]));
    }
    fieldCard.append(textField(f));
  });
  if (quick) fieldCard.append(h('button', { class: 'link-btn', onclick: () => { s.ui.mode = 'full'; store.saveSettings(); render(); } }, '+ mehr schreiben (gut / schlecht / besser / freie Gedanken)'));
  wrap.append(fieldCard);

  // Sport
  wrap.append(h('section', { class: 'card', id: 'sport-card' }, sportSection()));

  wrap.append(h('div', { id: 'save-status', class: 'save-status' }));
  queueMicrotask(renderWeekDots);
  return wrap;
}

function banners() {
  const out = h('div', { class: 'banners' });
  if (state.swWaiting) {
    out.append(h('div', { class: 'banner info' },
      h('span', null, '✨ Neue Version verfügbar.'),
      h('button', { class: 'btn small primary', onclick: async () => { await flushSave(); state.swWaiting.postMessage('skipWaiting'); } }, 'Aktualisieren')));
  }
  if (!standalone() && !state.hideInstall) {
    out.append(h('div', { class: 'banner warn' },
      h('span', null, h('b', null, 'Wichtig: '), 'Füge das Tagebuch über ', h('b', null, 'Teilen → „Zum Home-Bildschirm“'), ' hinzu und öffne es nur von dort. Nur dann bleiben deine Daten dauerhaft gespeichert.'),
      h('button', { class: 'icon-btn small', 'aria-label': 'Ausblenden', onclick: () => { state.hideInstall = true; render(); } }, '×')));
  }
  const ago = daysAgo(store.meta.lastBackupAt);
  if (state.entryDates.size >= 3 && (ago == null || ago >= 7)) {
    out.append(h('div', { class: 'banner' },
      h('span', null, ago == null ? '🛟 Du hast noch kein Backup gemacht.' : `🛟 Letztes Backup vor ${ago} Tagen.`),
      h('button', { class: 'btn small', onclick: () => backupFlow(true) }, 'Jetzt sichern')));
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

function ratingRow(c) {
  const e = state.entry;
  const row = h('div', { class: 'rate-row' });
  const paint = () => {
    for (const b of row.querySelectorAll('.rate')) b.classList.toggle('on', Number(b.dataset.v) === e.ratings[c.id]);
  };
  row.append(
    h('span', { class: 'rate-label' }, h('span', { class: 'emoji' }, c.emoji || '•'), c.label),
    h('div', { class: 'rates' }, [1, 2, 3, 4, 5].map((v) => h('button', { class: `rate r${v}`, 'data-v': v, 'aria-label': `${c.label}: ${v}`,
      onclick: () => {
        if (e.ratings[c.id] === v) delete e.ratings[c.id]; else e.ratings[c.id] = v;
        paint(); markDirty();
      } }, v))));
  paint();
  return row;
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
  const total = e.sport.reduce((a, b) => a + (Number(b.minutes) || 0), 0);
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
//  ANSICHT: RÜCKBLICK
// =====================================================================
async function viewReview() {
  const all = await store.allEntries();
  const map = new Map(all.map((e) => [e.date, e]));
  const wrap = h('div', { class: 'view review' });
  wrap.append(h('div', { class: 'segmented' },
    [['week', 'Woche'], ['month', 'Monat'], ['search', 'Suche']].map(([m, l]) =>
      h('button', { class: state.reviewMode === m ? 'on' : '', onclick: () => { state.reviewMode = m; render(); } }, l))));
  if (state.reviewMode === 'week') wrap.append(reviewWeek(map));
  if (state.reviewMode === 'month') wrap.append(reviewMonth(map));
  if (state.reviewMode === 'search') wrap.append(reviewSearch(all));
  return wrap;
}

function rangeKeys(start, n) { return Array.from({ length: n }, (_, i) => addDays(start, i)); }
function catAverages(keys, map) {
  const res = {};
  for (const c of S().categories) {
    const vals = keys.map((k) => map.get(k)?.ratings?.[c.id]).filter((v) => typeof v === 'number');
    res[c.id] = avg(vals);
  }
  return res;
}
function sportMinutes(e) { return (e?.sport || []).reduce((a, b) => a + (Number(b.minutes) || 0), 0); }

function navHead(title, sub, onPrev, onNext, nextDisabled) {
  return h('header', { class: 'day-head' },
    h('button', { class: 'icon-btn', onclick: onPrev }, '‹'),
    h('div', { class: 'day-title' }, h('span', { class: 'eyebrow' }, sub), h('span', { class: 'date-big' }, title)),
    h('button', { class: 'icon-btn', onclick: onNext, disabled: nextDisabled }, '›'));
}

function avgBars(cur, prev) {
  const card = h('section', { class: 'card' }, h('h2', null, 'Zufriedenheit im Schnitt'));
  let any = false;
  for (const c of active(S().categories)) {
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
  if (!any) card.append(h('p', { class: 'muted' }, 'Noch keine Bewertungen in diesem Zeitraum.'));
  return card;
}

function highlightList(keys, map, title = 'Highlights') {
  const items = keys.filter((k) => (map.get(k)?.texts?.highlight || '').trim());
  const card = h('section', { class: 'card' }, h('h2', null, title));
  if (!items.length) card.append(h('p', { class: 'muted' }, 'Noch keine Highlights eingetragen.'));
  for (const k of items) card.append(h('button', { class: 'hl-item', onclick: () => go('today', { date: k }) },
    h('span', { class: 'hl-date' }, fmtShort(k)), h('span', null, map.get(k).texts.highlight)));
  return card;
}

function reviewWeek(map) {
  const mon = mondayOf(state.reviewAnchor);
  const keys = rangeKeys(mon, 7);
  const prevKeys = rangeKeys(addDays(mon, -7), 7);
  const wrap = h('div');
  wrap.append(navHead(`${fmt(keys[0], { day: 'numeric', month: 'short' })} – ${fmt(keys[6], { day: 'numeric', month: 'short' })}`, `KW ${isoWeek(mon)}`,
    () => { state.reviewAnchor = addDays(mon, -7); render(); },
    () => { state.reviewAnchor = addDays(mon, 7); render(); }, addDays(mon, 7) > todayKey()));

  const written = keys.filter((k) => map.has(k)).length;
  const mins = keys.map((k) => sportMinutes(map.get(k)));
  const totalMin = mins.reduce((a, b) => a + b, 0);
  const sportDays = mins.filter((m) => m > 0).length;
  wrap.append(h('div', { class: 'tiles' },
    tile(`${written}/7`, 'Tage geschrieben'), tile(totalMin ? minutes(totalMin) : '0', 'Sport'), tile(`${sportDays}`, 'Sporttage')));

  // Sport-Balken
  const max = Math.max(60, ...mins);
  const bars = h('div', { class: 'week-bars' }, keys.map((k, i) => {
    const b = h('div', { class: 'wb-bar' }); b.style.height = `${(mins[i] / max) * 100}%`;
    return h('button', { class: 'wb', onclick: () => go('today', { date: k }) },
      h('span', { class: 'wb-val' }, mins[i] ? mins[i] : ''), h('div', { class: 'wb-track' }, b), h('span', { class: 'wb-lbl' }, WD[i]));
  }));
  wrap.append(h('section', { class: 'card' }, h('h2', null, 'Sport pro Tag ', h('span', { class: 'h-meta' }, 'Minuten')), bars));
  wrap.append(avgBars(catAverages(keys, map), catAverages(prevKeys, map)));
  wrap.append(highlightList(keys, map, 'Highlights der Woche'));
  return wrap;
}

function reviewMonth(map) {
  const a = dateOf(state.reviewAnchor);
  const first = keyOf(new Date(a.getFullYear(), a.getMonth(), 1));
  const nDays = new Date(a.getFullYear(), a.getMonth() + 1, 0).getDate();
  const keys = rangeKeys(first, nDays);
  const pf = new Date(a.getFullYear(), a.getMonth() - 1, 1);
  const prevKeys = rangeKeys(keyOf(pf), new Date(pf.getFullYear(), pf.getMonth() + 1, 0).getDate());
  const nextFirst = keyOf(new Date(a.getFullYear(), a.getMonth() + 1, 1));
  const wrap = h('div');
  wrap.append(navHead(fmt(first, { month: 'long' }), fmt(first, { year: 'numeric' }),
    () => { state.reviewAnchor = keyOf(pf); render(); },
    () => { state.reviewAnchor = nextFirst; render(); }, nextFirst > todayKey()));

  const written = keys.filter((k) => map.has(k)).length;
  const totalMin = keys.reduce((s, k) => s + sportMinutes(map.get(k)), 0);
  const dayAvg = catAverages(keys, map).tag;
  wrap.append(h('div', { class: 'tiles' }, tile(`${written}`, 'Tage geschrieben'), tile(totalMin ? minutes(totalMin) : '0', 'Sport'), tile(fmtNum(dayAvg), 'Ø Tag insgesamt')));

  // Kalender-Heatmap
  const cats = active(S().categories);
  if (!cats.find((c) => c.id === state.monthCat) && state.monthCat !== '__written') state.monthCat = cats[0]?.id || '__written';
  const chipRow = h('div', { class: 'chips scroll' },
    [...cats.map((c) => [c.id, `${c.emoji || ''} ${c.label}`]), ['__written', '✍️ Geschrieben'], ['__sport', '🏃 Sportminuten']].map(([id, l]) =>
      h('button', { class: `chip ${state.monthCat === id ? 'on' : ''}`, onclick: () => { state.monthCat = id; render(); } }, l)));
  const offset = (dateOf(first).getDay() + 6) % 7;
  const grid = h('div', { class: 'cal' }, WD.map((w) => h('span', { class: 'cal-wd' }, w)),
    Array.from({ length: offset }, () => h('span')),
    keys.map((k) => {
      const e = map.get(k);
      let cls = '';
      if (state.monthCat === '__written') cls = e ? 'r4' : '';
      else if (state.monthCat === '__sport') { const m = sportMinutes(e); cls = m ? (m >= 60 ? 'r5' : m >= 30 ? 'r4' : 'r3') : ''; }
      else { const v = e?.ratings?.[state.monthCat]; cls = v ? `r${v}` : ''; }
      return h('button', { class: `cal-day ${cls} ${k === todayKey() ? 'today' : ''} ${e ? 'has' : ''}`, disabled: k > todayKey(), onclick: () => go('today', { date: k }) }, dateOf(k).getDate());
    }));
  wrap.append(h('section', { class: 'card' }, h('h2', null, 'Kalender'), chipRow, grid,
    h('div', { class: 'legend' }, h('span', null, 'schlecht'), [1, 2, 3, 4, 5].map((v) => h('span', { class: `lg r${v}` })), h('span', null, 'super'))));

  wrap.append(avgBars(catAverages(keys, map), catAverages(prevKeys, map)));

  // Sport nach Art
  const byType = new Map();
  for (const k of keys) for (const s of map.get(k)?.sport || []) byType.set(s.type, (byType.get(s.type) || 0) + (Number(s.minutes) || 0));
  const types = new Map(S().sportTypes.map((t) => [t.id, t.label]));
  const sportCard = h('section', { class: 'card' }, h('h2', null, 'Sport nach Art'));
  if (!byType.size) sportCard.append(h('p', { class: 'muted' }, 'Kein Sport eingetragen.'));
  [...byType.entries()].sort((x, y) => y[1] - x[1]).forEach(([t, m]) => sportCard.append(h('div', { class: 'kv-row' }, h('span', null, types.get(t) || t), h('b', null, minutes(m)))));
  wrap.append(sportCard);

  wrap.append(highlightList(keys, map, 'Highlights des Monats'));
  return wrap;
}

function tile(v, l) { return h('div', { class: 'tile' }, h('span', { class: 'tile-v' }, v), h('span', { class: 'tile-l' }, l)); }

function reviewSearch(all) {
  const wrap = h('div');
  const results = h('div');
  const fields = new Map(S().fields.map((f) => [f.id, f.label]));
  const run = () => {
    const q = state.search.trim().toLowerCase();
    results.replaceChildren();
    if (q.length < 2) { results.append(h('p', { class: 'muted center' }, `${all.length} Einträge insgesamt. Gib mindestens 2 Buchstaben ein.`)); return; }
    const hits = [];
    for (const e of [...all].sort((a, b) => b.date.localeCompare(a.date))) {
      for (const [fid, t] of Object.entries(e.texts || {})) {
        const i = (t || '').toLowerCase().indexOf(q);
        if (i >= 0) hits.push({ date: e.date, field: fields.get(fid) || fid, text: t, i });
      }
      for (const s of e.sport || []) if ((s.note || '').toLowerCase().includes(q)) hits.push({ date: e.date, field: 'Sport', text: s.note, i: s.note.toLowerCase().indexOf(q) });
    }
    if (!hits.length) results.append(h('p', { class: 'muted center' }, 'Nichts gefunden.'));
    for (const r of hits.slice(0, 200)) {
      const start = Math.max(0, r.i - 60);
      const snippet = (start ? '… ' : '') + r.text.slice(start, r.i) ;
      results.append(h('button', { class: 'hl-item', onclick: () => go('today', { date: r.date }) },
        h('span', { class: 'hl-date' }, `${fmtShort(r.date)} · ${r.field}`),
        h('span', null, snippet, h('mark', null, r.text.slice(r.i, r.i + q.length)), r.text.slice(r.i + q.length, r.i + q.length + 80) + (r.text.length > r.i + q.length + 80 ? ' …' : ''))));
    }
  };
  wrap.append(h('input', { type: 'search', class: 'search', placeholder: 'In allen Einträgen suchen …', value: state.search,
    oninput: (ev) => { state.search = ev.target.value; run(); } }));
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
    h('button', { class: 'btn small', onclick: async () => { await flushSave(); await store.snapshot('Manuell'); toast('Sicherungspunkt angelegt'); render(); } }, '+ Jetzt Sicherungspunkt anlegen'));
  const snapList = h('div', { class: 'snap-list' });
  for (const sn of snaps.slice(0, 10)) {
    snapList.append(h('div', { class: 'kv-row' },
      h('span', null, h('b', null, new Date(sn.createdAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })), h('br'), h('span', { class: 'muted small' }, `${sn.reason} · ${sn.count} Einträge`)),
      h('button', { class: 'btn small', onclick: async () => {
        if (!(await confirmDlg('Wiederherstellen?', `Alle Daten werden auf den Stand vom ${new Date(sn.createdAt).toLocaleString('de-DE')} zurückgesetzt. Der aktuelle Stand wird vorher als Sicherungspunkt gespeichert.`, 'Wiederherstellen'))) return;
        await flushSave();
        await store.restoreSnapshot(sn.id);
        await afterDataChange('Wiederhergestellt ✓');
      } }, 'Zurück')));
  }
  if (snaps.length > 10) snapList.append(h('p', { class: 'muted small' }, `… und ${snaps.length - 10} ältere`));
  snapCard.append(snapList);
  wrap.append(snapCard);

  // ---- Anpassbare Listen ----
  wrap.append(listEditor({ key: 'categories', title: 'Kategorien (1–5 Bewertung)', addLabel: '+ Kategorie', emoji: true, prefix: 'c' }));
  wrap.append(listEditor({ key: 'fields', title: 'Textfelder', addLabel: '+ Textfeld', hint: true, quickToggle: true, prefix: 'f' }));
  wrap.append(listEditor({ key: 'sportTypes', title: 'Sportarten', addLabel: '+ Sportart', prefix: 'sp' }));

  // ---- Fragen des Tages ----
  wrap.append(h('section', { class: 'card' },
    h('h2', null, 'Fragen des Tages'),
    h('p', { class: 'muted small' }, 'Eine Frage pro Zeile. Jeden Tag wird eine davon über „Freie Gedanken“ angezeigt.'),
    h('textarea', { class: 'big', rows: 8, value: S().prompts.join('\n'), oninput: (ev) => { S().prompts = ev.target.value.split('\n').map((x) => x.trim()).filter(Boolean); saveSettingsSoon(); } })));

  // ---- Über ----
  wrap.append(h('section', { class: 'card' },
    h('h2', null, 'Über'),
    h('div', { class: 'kv-row' }, h('span', null, 'App-Version'), h('b', null, APP_VERSION)),
    h('div', { class: 'kv-row' }, h('span', null, 'Datenformat'), h('b', null, `Schema ${SCHEMA_VERSION}`)),
    h('p', { class: 'muted small' }, 'Tipp zum Diktieren: Tippe in ein Textfeld und dann auf das Mikrofon unten rechts auf der Tastatur.'),
    h('p', { class: 'muted small' }, 'Tipp zur Erinnerung: Lege in der Erinnerungen-App eine tägliche Erinnerung (z. B. 21:30) an.')));
  return wrap;
}

function listEditor({ key, title, addLabel, emoji, hint, quickToggle, prefix }) {
  const card = h('section', { class: 'card' });
  const draw = () => {
    const list = S()[key];
    card.replaceChildren(h('h2', null, title));
    list.forEach((item, i) => {
      const row = h('div', { class: `edit-row ${item.archived ? 'archived' : ''}` },
        h('div', { class: 'edit-main' },
          emoji ? h('input', { class: 'emoji-in', value: item.emoji || '', maxlength: 4, 'aria-label': 'Emoji', oninput: (ev) => { item.emoji = ev.target.value; saveSettingsSoon(); } }) : null,
          h('input', { class: 'label-in', value: item.label, 'aria-label': 'Bezeichnung', oninput: (ev) => { item.label = ev.target.value; saveSettingsSoon(); } }),
          h('button', { class: 'icon-btn small', disabled: i === 0, 'aria-label': 'Nach oben', onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; saveSettingsSoon(); draw(); } }, '↑'),
          h('button', { class: 'icon-btn small', disabled: i === list.length - 1, 'aria-label': 'Nach unten', onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; saveSettingsSoon(); draw(); } }, '↓')),
        hint ? h('input', { class: 'hint-in', placeholder: 'Hinweistext (optional)', value: item.hint || '', oninput: (ev) => { item.hint = ev.target.value; saveSettingsSoon(); } }) : null,
        h('div', { class: 'edit-opts' },
          quickToggle ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!item.quick, onchange: (ev) => { item.quick = ev.target.checked; saveSettingsSoon(); } }), 'im Schnell-Modus') : null,
          quickToggle ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!item.big, onchange: (ev) => { item.big = ev.target.checked; saveSettingsSoon(); } }), 'großes Feld') : null,
          h('button', { class: 'link-btn', onclick: () => { item.archived = !item.archived; saveSettingsSoon(); draw(); } }, item.archived ? 'Wieder einblenden' : 'Ausblenden')));
      card.append(row);
    });
    card.append(h('p', { class: 'muted small' }, 'Ausgeblendete Einträge behalten alle bisherigen Daten – nichts wird gelöscht. Umbenennen ist jederzeit sicher.'));
    card.append(h('button', { class: 'btn small', onclick: () => {
      list.push({ id: newId(prefix), label: 'Neu', ...(emoji ? { emoji: '⭐' } : {}) });
      saveSettingsSoon(); draw();
      const ins = card.querySelectorAll('.label-in'); const last = ins[ins.length - 1]; last.focus(); last.select();
    } }, addLabel));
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
  await flushSave();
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
      await flushSave();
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
  await loadEntry(state.date);
  toast(msg);
  render();
}

async function markdownExport() {
  await flushSave();
  const data = await store.exportData();
  const s = data.settings;
  const cats = new Map(s.categories.map((c) => [c.id, c]));
  const fields = new Map(s.fields.map((f) => [f.id, f]));
  const sports = new Map(s.sportTypes.map((t) => [t.id, t.label]));
  const lines = ['# Mein Tagebuch', '', `Exportiert am ${new Date().toLocaleString('de-DE')} · ${data.entries.length} Einträge`, ''];
  for (const e of [...data.entries].sort((a, b) => a.date.localeCompare(b.date))) {
    lines.push(`## ${fmt(e.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`, '');
    const r = Object.entries(e.ratings || {}).map(([id, v]) => `${cats.get(id)?.label || id}: ${v}/5`);
    if (r.length) lines.push(`**Zufriedenheit:** ${r.join(' · ')}`, '');
    if ((e.sport || []).length) lines.push(`**Sport:** ${e.sport.map((x) => `${sports.get(x.type) || x.type} ${x.minutes} min${x.note ? ` (${x.note})` : ''}`).join(', ')}`, '');
    for (const [fid, t] of Object.entries(e.texts || {})) if ((t || '').trim()) lines.push(`**${fields.get(fid)?.label || fid}**`, '', t.trim(), '');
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
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!refreshing) { refreshing = true; location.reload(); } });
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
  await store.dailySnapshot(todayKey());
  await loadEntry(todayKey());

  for (const b of document.querySelectorAll('.tabbar button')) b.addEventListener('click', () => {
    if (b.dataset.view === 'today' && state.view === 'today') return go('today', { date: todayKey() });
    go(b.dataset.view);
  });

  // Beim Verlassen/Wegwischen sofort speichern
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
    else if (state.view === 'today' && state.date !== todayKey() && !state.dirty && state.lastSeenDay && state.lastSeenDay !== todayKey()) go('today', { date: todayKey() });
    state.lastSeenDay = todayKey();
  });
  window.addEventListener('pagehide', flushSave);
  state.lastSeenDay = todayKey();

  render();
  started = true;
  registerSW();
}

start().catch((e) => fatal(e, 'Start'));
