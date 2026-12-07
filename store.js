// =====================================================================
//  store.js – die Datenschicht des Tagebuchs
//  Alles hier dreht sich um eine Frage: Wie gehen keine Daten verloren?
//  - Speicherung lokal in IndexedDB (verlässt nie das Gerät)
//  - Versioniertes Datenformat + Migrationen (Umbauen ohne Datenverlust)
//  - Automatische Sicherungspunkte im Gerät (Schutz vor Bugs/Fehlbedienung)
//  - Export/Import als (optional verschlüsselte) Backup-Datei
// =====================================================================

export const APP_VERSION = '1.1.0';     // bei jeder Änderung erhöhen (auch in sw.js!)
export const SCHEMA_VERSION = 2;        // nur erhöhen, wenn sich die Datenstruktur ändert

const DB_NAME = 'tagebuch';
const DB_VERSION = 2;                   // IndexedDB-Struktur (Stores), selten ändern
const MAX_SNAPSHOTS = 30;
const PBKDF2_ITERATIONS = 600000;

// ---------------------------------------------------------------------
//  Standard-Einstellungen. Alles, was du später anpassen willst
//  (Kategorien, Gewohnheiten, Textfelder, Sportarten, Fragen), ist DATEN.
//  IDs sind dauerhaft – Bezeichnungen dürfen sich jederzeit ändern.
//  categories.group: 'state' = täglicher Zustand, 'area' = Lebensbereich
// ---------------------------------------------------------------------
export function defaultSettings() {
  return {
    categories: [
      { id: 'tag',        label: 'Stimmung',        emoji: '🙂', group: 'state' },
      { id: 'energie',    label: 'Energie',         emoji: '⚡', group: 'state' },
      { id: 'schlafq',    label: 'Schlafqualität',  emoji: '😴', group: 'state' },
      { id: 'ruhe',       label: 'Gelassenheit',    emoji: '🧘', group: 'state', hint: '5 = entspannt · 1 = sehr gestresst' },
      { id: 'arbeit',     label: 'Arbeit',          emoji: '💼', group: 'area' },
      { id: 'uni',        label: 'Uni',             emoji: '🎓', group: 'area' },
      { id: 'beziehung',  label: 'Beziehung',       emoji: '❤️', group: 'area' },
      { id: 'freunde',    label: 'Freundschaft',    emoji: '🤝', group: 'area' },
      { id: 'familie',    label: 'Familie',         emoji: '🏡', group: 'area' },
      { id: 'gesundheit', label: 'Gesundheit',      emoji: '🌿', group: 'area' },
    ],
    habits: [
      { id: 'draussen',  label: 'Draußen gewesen',          emoji: '🌳' },
      { id: 'lesen',     label: 'Gelesen',                  emoji: '📖' },
      { id: 'handyfrei', label: 'Kein Handy vorm Schlafen', emoji: '📵' },
      { id: 'metime',    label: 'Zeit für mich',            emoji: '☕' },
    ],
    numbers: [
      { id: 'schlafh', label: 'Schlaf letzte Nacht', emoji: '🛏️', unit: 'h', step: 0.5, start: 7, min: 0, max: 16 },
    ],
    fields: [
      { id: 'highlight', label: 'Highlight des Tages', hint: 'Ein Moment, ein Gedanke – was hat dich heute bewegt?', quick: true },
      { id: 'gut',       label: 'Was lief gut / was nehme ich mit?', hint: '' },
      { id: 'schlecht',  label: 'Was lief nicht so gut?',     hint: '' },
      { id: 'besser',    label: 'Was willst du besser machen?', hint: '' },
      { id: 'dankbar',   label: 'Dankbar für …',              hint: 'Auch Kleinigkeiten zählen' },
      { id: 'morgen',    label: 'Morgen will ich …',          hint: 'Ein kleiner Vorsatz – morgen fragt dich die App danach', intention: true },
      { id: 'frei',      label: 'Freie Gedanken', hint: 'Erzähl einfach drauflos – Tipp: Mikrofon auf der Tastatur zum Diktieren', big: true },
    ],
    sportTypes: [
      { id: 'laufen',   label: 'Laufen' },
      { id: 'kraft',    label: 'Gym / Kraft' },
      { id: 'rad',      label: 'Rad' },
      { id: 'schwimmen',label: 'Schwimmen' },
      { id: 'yoga',     label: 'Yoga / Dehnen' },
      { id: 'ball',     label: 'Ballsport' },
      { id: 'gehen',    label: 'Spazieren / Wandern' },
      { id: 'sonst',    label: 'Sonstiges' },
    ],
    tagSuggestions: ['Uni', 'Prüfung', 'Wochenende', 'Urlaub', 'Reise', 'krank', 'Party', 'Familie besucht'],
    prompts: [
      'Wofür bist du heute dankbar?',
      'Was hat dich heute zum Lachen gebracht?',
      'Welchen Moment von heute würdest du gern nochmal erleben?',
      'Was hat dich heute Energie gekostet – und was hat dir welche gegeben?',
      'Mit wem hast du heute gern Zeit verbracht?',
      'Worauf bist du heute ein bisschen stolz?',
      'Was hast du heute gelernt – über die Welt oder über dich?',
      'Was würdest du deinem Ich von heute Morgen sagen?',
      'Was beschäftigt dich gerade am meisten?',
      'Worauf freust du dich morgen?',
      'Was hast du heute für deinen Körper getan?',
      'Welcher Gedanke ist dir heute nicht aus dem Kopf gegangen?',
    ],
    ui: { mode: 'quick' },
  };
}

// =====================================================================
//  MIGRATIONEN
//  Wenn sich die Datenstruktur ändert: SCHEMA_VERSION erhöhen und hier
//  eine Funktion eintragen, die die Daten von Version n-1 auf n bringt.
//  Migrationen arbeiten auf dem kompletten Datenobjekt
//  { settings, entries, periods } und dürfen NIE Daten wegwerfen.
//  Vor jeder Migration wird automatisch ein Sicherungspunkt angelegt.
// =====================================================================
const MIGRATIONS = {
  // Schema 2: Zustand vs. Lebensbereiche, Gewohnheiten, Zahlen, Tags,
  // Vorsatz für morgen, Wochen-/Monatsrückblicke (periods).
  // Einträge bleiben unverändert – nur die Einstellungen werden ergänzt.
  2: (data) => {
    const d = defaultSettings();
    const s = data.settings && typeof data.settings === 'object' ? data.settings : {};
    const cats = Array.isArray(s.categories) ? s.categories : [];
    for (const c of cats) {
      if (c.group) continue;
      if (c.id === 'tag') {
        c.group = 'state';
        if (c.label === 'Tag insgesamt') { c.label = 'Stimmung'; c.emoji = '🙂'; }
      } else {
        c.group = 'area';
      }
      // alte Standard-Kategorien, die jetzt anders abgebildet werden, nur AUSBLENDEN (Daten bleiben)
      if ((c.id === 'pflichten' && c.label === 'Sonstige Pflichten') || (c.id === 'sport' && c.label === 'Sport')) c.archived = true;
    }
    const ids = new Set(cats.map((c) => c.id));
    const newStates = d.categories.filter((c) => c.group === 'state' && !ids.has(c.id));
    const tagIdx = cats.findIndex((c) => c.id === 'tag');
    cats.splice(tagIdx >= 0 ? tagIdx + 1 : 0, 0, ...newStates);
    for (const c of d.categories) if (c.group === 'area' && !ids.has(c.id)) cats.push(c);
    s.categories = cats;

    const fields = Array.isArray(s.fields) ? s.fields : d.fields;
    const gut = fields.find((f) => f.id === 'gut');
    if (gut && gut.label === 'Was lief gut?') gut.label = 'Was lief gut / was nehme ich mit?';
    const fids = new Set(fields.map((f) => f.id));
    for (const f of d.fields) {
      if (fids.has(f.id)) continue;
      const freiIdx = fields.findIndex((x) => x.id === 'frei');
      fields.splice(freiIdx >= 0 ? freiIdx : fields.length, 0, f);
    }
    s.fields = fields;
    if (!Array.isArray(s.habits)) s.habits = d.habits;
    if (!Array.isArray(s.numbers)) s.numbers = d.numbers;
    if (!Array.isArray(s.tagSuggestions)) s.tagSuggestions = d.tagSuggestions;
    data.settings = s;
    if (!Array.isArray(data.periods)) data.periods = [];
    return data;
  },
};

export function migrateData(data) {
  let v = data.schemaVersion || 1;
  if (v > SCHEMA_VERSION) {
    throw new Error(`Diese Daten stammen aus einer neueren App-Version (Schema ${v}). Bitte erst die App aktualisieren.`);
  }
  while (v < SCHEMA_VERSION) {
    const step = MIGRATIONS[v + 1];
    if (!step) throw new Error(`Migration auf Schema ${v + 1} fehlt.`);
    data = step(data) || data;
    v += 1;
    data.schemaVersion = v;
  }
  data.settings = normalizeSettings(data.settings);
  if (!Array.isArray(data.periods)) data.periods = [];
  return data;
}

// Ergänzt fehlende Teile, ohne Vorhandenes zu überschreiben.
export function normalizeSettings(s) {
  const d = defaultSettings();
  s = s && typeof s === 'object' ? s : {};
  for (const key of ['categories', 'habits', 'numbers', 'fields', 'sportTypes', 'tagSuggestions', 'prompts']) {
    if (!Array.isArray(s[key])) s[key] = d[key];
  }
  for (const c of s.categories) if (!c.group) c.group = 'area';
  s.ui = { ...d.ui, ...(s.ui || {}) };
  return s;
}

// =====================================================================
//  IndexedDB – kleine Promise-Hülle
// =====================================================================
let db = null;

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function tx(stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaktion abgebrochen'));
    result = fn(t);
  });
}

async function openDB() {
  if (!('indexedDB' in self) || !self.indexedDB) throw new Error('Dieser Browser stellt keinen Datenspeicher (IndexedDB) bereit.');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Der Datenspeicher antwortet nicht (Zeitüberschreitung). Bitte App komplett schließen (hochwischen) und neu öffnen.')), 8000);
    const done = (fn) => (x) => { clearTimeout(timer); fn(x); };
    resolve = done(resolve); reject = done(reject);
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('entries')) d.createObjectStore('entries', { keyPath: 'date' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('snapshots')) d.createObjectStore('snapshots', { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains('periods')) d.createObjectStore('periods', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('Datenbank ist blockiert – bitte andere Tabs der App schließen.'));
  });
}

async function getOne(store, key) {
  const t = db.transaction([store], 'readonly');
  return req(t.objectStore(store).get(key));
}
async function getAll(store) {
  const t = db.transaction([store], 'readonly');
  return req(t.objectStore(store).getAll());
}
async function getAllKeys(store) {
  const t = db.transaction([store], 'readonly');
  return req(t.objectStore(store).getAllKeys());
}
function putOne(store, value) {
  return tx([store], 'readwrite', (t) => { t.objectStore(store).put(value); });
}
function delOne(store, key) {
  return tx([store], 'readwrite', (t) => { t.objectStore(store).delete(key); });
}

// =====================================================================
//  Öffentliche API
// =====================================================================
export const store = {
  settings: null,
  meta: null,

  async init() {
    db = await openDB();
    // Falls eine andere (neuere) Version der App die Datenbank aktualisieren will
    db.onversionchange = () => { db.close(); location.reload(); };
    const s = await getOne('kv', 'settings');
    const m = await getOne('kv', 'meta');
    const now = new Date().toISOString();
    this.meta = m?.value || { schemaVersion: SCHEMA_VERSION, createdAt: now, lastBackupAt: null, lastSnapshotDay: null };

    if (!s) {
      this.settings = defaultSettings();
      this.meta.schemaVersion = SCHEMA_VERSION;
      await this.saveSettings();
      await this.saveMeta();
    } else {
      this.settings = s.value;
    }

    // Migration der gespeicherten Daten, falls die App neuer ist
    if ((this.meta.schemaVersion || 1) < SCHEMA_VERSION) {
      await this.snapshot(`Vor Update auf Schema ${SCHEMA_VERSION}`);
      const data = await this.exportData();
      const migrated = migrateData(data);
      await this.replaceAll(migrated, { keepBackupInfo: true });
    }
    this.settings = normalizeSettings(this.settings);
  },

  // ---------- Speicher dauerhaft anfordern ----------
  async requestPersistence() {
    if (!navigator.storage?.persist) return null;
    const withTimeout = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), 2000))]);
    try {
      if (await withTimeout(navigator.storage.persisted())) return true;
      return await withTimeout(navigator.storage.persist());
    } catch { return null; }
  },
  async estimate() {
    try { return await navigator.storage.estimate(); } catch { return null; }
  },

  // ---------- Einträge ----------
  getEntry: (date) => getOne('entries', date),
  allEntries: () => getAll('entries'),
  entryDates: () => getAllKeys('entries'),
  putEntry: (entry) => putOne('entries', entry),
  deleteEntry: (date) => delOne('entries', date),

  // ---------- Wochen-/Monatsrückblicke (id: 'W:2026-12-07' = Montag, 'M:2026-12') ----------
  getPeriod: (id) => getOne('periods', id),
  allPeriods: () => getAll('periods'),
  putPeriod: (rec) => putOne('periods', rec),
  deletePeriod: (id) => delOne('periods', id),

  // ---------- Einstellungen & Meta ----------
  saveSettings() { return putOne('kv', { key: 'settings', value: this.settings }); },
  saveMeta() { return putOne('kv', { key: 'meta', value: this.meta }); },

  // ---------- Komplettexport ----------
  async exportData() {
    const entries = await getAll('entries');
    entries.sort((a, b) => a.date.localeCompare(b.date));
    let periods = [];
    try { periods = await getAll('periods'); } catch { /* ältere DB ohne periods */ }
    periods.sort((a, b) => a.id.localeCompare(b.id));
    return {
      format: 'tagebuch-backup',
      formatVersion: 1,
      schemaVersion: this.meta.schemaVersion || SCHEMA_VERSION,
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      meta: { createdAt: this.meta.createdAt },
      settings: this.settings,
      entries,
      periods,
    };
  },

  // Ersetzt ALLE Daten atomar (ganz oder gar nicht).
  async replaceAll(data, { keepBackupInfo = true } = {}) {
    const meta = {
      ...this.meta,
      schemaVersion: data.schemaVersion || SCHEMA_VERSION,
      createdAt: data.meta?.createdAt || this.meta.createdAt,
    };
    if (!keepBackupInfo) meta.lastBackupAt = null;
    await tx(['entries', 'kv', 'periods'], 'readwrite', (t) => {
      const es = t.objectStore('entries');
      es.clear();
      for (const e of data.entries || []) if (e && typeof e.date === 'string') es.put(e);
      const ps = t.objectStore('periods');
      ps.clear();
      for (const p of data.periods || []) if (p && typeof p.id === 'string') ps.put(p);
      t.objectStore('kv').put({ key: 'settings', value: data.settings });
      t.objectStore('kv').put({ key: 'meta', value: meta });
    });
    this.settings = normalizeSettings(data.settings);
    this.meta = meta;
  },

  // Führt importierte Daten mit den vorhandenen zusammen.
  // Pro Tag/Woche/Monat gewinnt die zuletzt geänderte Version. Einstellungen werden vereinigt.
  async mergeIn(data) {
    const newer = (a, b) => (a.updatedAt || '') > (b.updatedAt || '');
    const pick = (incoming, current, keyName) => {
      const byKey = new Map(current.map((x) => [x[keyName], x]));
      const out = []; let added = 0, updated = 0;
      for (const x of incoming || []) {
        if (!x || typeof x[keyName] !== 'string') continue;
        const mine = byKey.get(x[keyName]);
        if (!mine) { out.push(x); added++; } else if (newer(x, mine)) { out.push(x); updated++; }
      }
      return { out, added, updated };
    };
    const e = pick(data.entries, await getAll('entries'), 'date');
    const p = pick(data.periods, await getAll('periods'), 'id');
    const s = this.settings;
    for (const key of ['categories', 'habits', 'numbers', 'fields', 'sportTypes']) {
      const ids = new Set(s[key].map((x) => x.id));
      for (const item of data.settings?.[key] || []) if (item?.id && !ids.has(item.id)) s[key].push(item);
    }
    for (const key of ['prompts', 'tagSuggestions']) {
      const have = new Set(s[key]);
      for (const x of data.settings?.[key] || []) if (!have.has(x)) s[key].push(x);
    }
    await tx(['entries', 'kv', 'periods'], 'readwrite', (t) => {
      for (const x of e.out) t.objectStore('entries').put(x);
      for (const x of p.out) t.objectStore('periods').put(x);
      t.objectStore('kv').put({ key: 'settings', value: s });
    });
    return { added: e.added, updated: e.updated + p.added + p.updated };
  },

  // ---------- Sicherungspunkte im Gerät ----------
  async snapshot(reason) {
    const data = await this.exportData();
    await putOne('snapshots', { createdAt: new Date().toISOString(), reason, appVersion: APP_VERSION, count: data.entries.length, data });
    const all = await getAllKeys('snapshots');
    if (all.length > MAX_SNAPSHOTS) {
      const old = all.sort((a, b) => a - b).slice(0, all.length - MAX_SNAPSHOTS);
      await tx(['snapshots'], 'readwrite', (t) => { for (const k of old) t.objectStore('snapshots').delete(k); });
    }
  },
  async listSnapshots() {
    const all = await getAll('snapshots');
    return all.map(({ id, createdAt, reason, count, appVersion }) => ({ id, createdAt, reason, count, appVersion })).sort((a, b) => b.id - a.id);
  },
  async restoreSnapshot(id) {
    const snap = await getOne('snapshots', id);
    if (!snap) throw new Error('Sicherungspunkt nicht gefunden');
    await this.snapshot('Vor Wiederherstellung');
    await this.replaceAll(migrateData(structuredClone(snap.data)));
  },
  async dailySnapshot(todayKey) {
    if (this.meta.lastSnapshotDay === todayKey) return;
    const keys = await getAllKeys('entries');
    if (keys.length) await this.snapshot('Automatisch (täglich)');
    this.meta.lastSnapshotDay = todayKey;
    await this.saveMeta();
  },

  // ---------- Import-Datei prüfen ----------
  parseBackup(obj) {
    if (!obj || obj.format !== 'tagebuch-backup' || !Array.isArray(obj.entries)) {
      throw new Error('Das ist keine gültige Tagebuch-Backup-Datei.');
    }
    return migrateData(obj);
  },
};

// =====================================================================
//  Verschlüsselung (AES-GCM 256, Schlüssel per PBKDF2 aus Passwort)
// =====================================================================
const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}
function fromB64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
async function deriveKey(pass, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBackup(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  return {
    format: 'tagebuch-backup-encrypted',
    formatVersion: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS },
    cipher: 'AES-GCM-256',
    salt: toB64(salt),
    iv: toB64(iv),
    data: toB64(ct),
    createdAt: new Date().toISOString(),
  };
}

export async function decryptBackup(wrapper, pass) {
  const key = await deriveKey(pass, fromB64(wrapper.salt), wrapper.kdf?.iterations || PBKDF2_ITERATIONS);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(wrapper.iv) }, key, fromB64(wrapper.data));
    return JSON.parse(dec.decode(pt));
  } catch {
    throw new Error('Falsches Passwort oder beschädigte Datei.');
  }
}
