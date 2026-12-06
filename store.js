// =====================================================================
//  store.js – die Datenschicht des Tagebuchs
//  Alles hier dreht sich um eine Frage: Wie gehen keine Daten verloren?
//  - Speicherung lokal in IndexedDB (verlässt nie das Gerät)
//  - Versioniertes Datenformat + Migrationen (Umbauen ohne Datenverlust)
//  - Automatische Sicherungspunkte im Gerät (Schutz vor Bugs/Fehlbedienung)
//  - Export/Import als (optional verschlüsselte) Backup-Datei
// =====================================================================

export const APP_VERSION = '1.0.1';    // bei jeder Änderung erhöhen (auch in sw.js!)
export const SCHEMA_VERSION = 1;        // nur erhöhen, wenn sich die Datenstruktur ändert

const DB_NAME = 'tagebuch';
const DB_VERSION = 1;                   // IndexedDB-Struktur (Stores), selten ändern
const MAX_SNAPSHOTS = 30;
const PBKDF2_ITERATIONS = 600000;

// ---------------------------------------------------------------------
//  Standard-Einstellungen. Alles, was du später anpassen willst
//  (Kategorien, Textfelder, Sportarten, Fragen), ist DATEN, kein Code.
//  IDs sind dauerhaft – Bezeichnungen dürfen sich jederzeit ändern.
// ---------------------------------------------------------------------
export function defaultSettings() {
  return {
    categories: [
      { id: 'tag',        label: 'Tag insgesamt',      emoji: '✨' },
      { id: 'arbeit',     label: 'Arbeit',             emoji: '💼' },
      { id: 'uni',        label: 'Uni',                emoji: '🎓' },
      { id: 'beziehung',  label: 'Beziehung',          emoji: '❤️' },
      { id: 'freunde',    label: 'Freundschaft',       emoji: '🤝' },
      { id: 'familie',    label: 'Familie',            emoji: '🏡' },
      { id: 'pflichten',  label: 'Sonstige Pflichten', emoji: '📋' },
      { id: 'sport',      label: 'Sport',              emoji: '🏃' },
    ],
    fields: [
      { id: 'highlight', label: 'Highlight des Tages', hint: 'Ein Moment, ein Gedanke – was hat dich heute bewegt?', quick: true },
      { id: 'gut',       label: 'Was lief gut?',              hint: '' },
      { id: 'schlecht',  label: 'Was lief nicht so gut?',     hint: '' },
      { id: 'besser',    label: 'Was willst du besser machen?', hint: '' },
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
    prompts: [
      'Wofür bist du heute dankbar?',
      'Was hat dich heute zum Lachen gebracht?',
      'Welcher Moment heute würdest du gern nochmal erleben?',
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
//  Migrationen arbeiten auf dem kompletten Datenobjekt { settings, entries }
//  und dürfen NIE Daten wegwerfen, die sie nicht verstehen.
//  Vor jeder Migration wird automatisch ein Sicherungspunkt angelegt.
// =====================================================================
const MIGRATIONS = {
  // Beispiel für die Zukunft:
  // 2: (data) => {
  //   for (const e of data.entries) e.energie ??= null;
  //   return data;
  // },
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
  return data;
}

// Ergänzt fehlende Teile, ohne Vorhandenes zu überschreiben.
export function normalizeSettings(s) {
  const d = defaultSettings();
  s = s && typeof s === 'object' ? s : {};
  for (const key of ['categories', 'fields', 'sportTypes', 'prompts']) {
    if (!Array.isArray(s[key])) s[key] = d[key];
  }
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
    const s = await getOne('kv', 'settings');
    const m = await getOne('kv', 'meta');
    const now = new Date().toISOString();
    this.meta = m?.value || { schemaVersion: SCHEMA_VERSION, createdAt: now, lastBackupAt: null, lastSnapshotDay: null };

    if (!s) {
      this.settings = defaultSettings();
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

  // ---------- Einstellungen & Meta ----------
  saveSettings() { return putOne('kv', { key: 'settings', value: this.settings }); },
  saveMeta() { return putOne('kv', { key: 'meta', value: this.meta }); },

  // ---------- Komplettexport ----------
  async exportData() {
    const entries = await getAll('entries');
    entries.sort((a, b) => a.date.localeCompare(b.date));
    return {
      format: 'tagebuch-backup',
      formatVersion: 1,
      schemaVersion: this.meta.schemaVersion || SCHEMA_VERSION,
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      meta: { createdAt: this.meta.createdAt },
      settings: this.settings,
      entries,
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
    await tx(['entries', 'kv'], 'readwrite', (t) => {
      const es = t.objectStore('entries');
      es.clear();
      for (const e of data.entries || []) if (e && typeof e.date === 'string') es.put(e);
      t.objectStore('kv').put({ key: 'settings', value: data.settings });
      t.objectStore('kv').put({ key: 'meta', value: meta });
    });
    this.settings = normalizeSettings(data.settings);
    this.meta = meta;
  },

  // Führt importierte Daten mit den vorhandenen zusammen.
  // Pro Tag gewinnt die zuletzt geänderte Version. Einstellungen werden vereinigt.
  async mergeIn(data) {
    const current = await getAll('entries');
    const byDate = new Map(current.map((e) => [e.date, e]));
    let added = 0, updated = 0;
    const toWrite = [];
    for (const e of data.entries || []) {
      if (!e || typeof e.date !== 'string') continue;
      const mine = byDate.get(e.date);
      if (!mine) { toWrite.push(e); added++; }
      else if ((e.updatedAt || '') > (mine.updatedAt || '')) { toWrite.push(e); updated++; }
    }
    const s = this.settings;
    for (const key of ['categories', 'fields', 'sportTypes']) {
      const ids = new Set(s[key].map((x) => x.id));
      for (const item of data.settings?.[key] || []) if (item?.id && !ids.has(item.id)) s[key].push(item);
    }
    const prompts = new Set(s.prompts);
    for (const p of data.settings?.prompts || []) if (!prompts.has(p)) s.prompts.push(p);
    await tx(['entries', 'kv'], 'readwrite', (t) => {
      for (const e of toWrite) t.objectStore('entries').put(e);
      t.objectStore('kv').put({ key: 'settings', value: s });
    });
    return { added, updated };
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
