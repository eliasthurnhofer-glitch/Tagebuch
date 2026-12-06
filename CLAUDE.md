# Tagebuch-PWA – Regeln für Änderungen

Privates Tagebuch als PWA für iPhone (Home-Bildschirm-App). Reines HTML/CSS/JS ohne Build-Schritt
und ohne externe Abhängigkeiten. **Alle Dateien liegen flach im Hauptordner (keine Unterordner)**, weil der GitHub-Web-Upload Ordner verliert. Gehostet als statische Seite (GitHub Pages).
Die Daten liegen ausschließlich lokal in IndexedDB. **Oberstes Ziel: niemals Nutzerdaten verlieren.**

## Dateien
- `index.html`: Grundgerüst + Content-Security-Policy (`connect-src 'self'`: keine Daten nach außen)
- `styles.css`: Gestaltung (helles/dunkles Farbschema über CSS-Variablen)
- `store.js`: Datenschicht: IndexedDB, Standard-Einstellungen, **Migrationen**, Sicherungspunkte, Backup-Verschlüsselung
- `app.js`: Oberfläche: Ansichten Heute / Rückblick / Einstellungen, Backup-/Import-Abläufe
- `boot.js`: klassisches Startskript, zeigt Fehler, falls die App gar nicht laden kann
- `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`: App-Symbole
- `sw.js`: Service Worker (Offline-Cache der App-Dateien, fasst Daten nie an)

## Datenmodell (Schema 1)
IndexedDB `tagebuch`, Stores:
- `entries` (keyPath `date`, Format `YYYY-MM-DD`, lokales Datum):
  `{ date, ratings: {kategorieId: 1–5}, sport: [{id, type: sportTypeId, minutes, note}], texts: {feldId: string}, createdAt, updatedAt }`
- `kv`: `settings` (categories, fields, sportTypes, prompts, ui) und `meta` (schemaVersion, createdAt, lastBackupAt, lastSnapshotDay)
- `snapshots`: automatische Sicherungspunkte (Komplettexport), max. 30

## Pflichtregeln
1. **IDs sind heilig.** IDs von Kategorien/Feldern/Sportarten nie ändern oder wiederverwenden. Bezeichnungen dürfen sich ändern.
2. **Nichts löschen, nur ausblenden.** Listen-Elemente bekommen `archived: true`, ihre Daten bleiben erhalten.
3. **Unbekannte Felder nie verwerfen.** Einträge immer als ganzes Objekt weiterreichen und speichern (siehe `isEmptyEntry`).
4. **Strukturänderung = Migration.** Wenn sich die Form gespeicherter Daten ändert: `SCHEMA_VERSION` in `store.js` erhöhen
   und in `MIGRATIONS` eine reine Funktion `(data) => data` für den Schritt n-1 → n ergänzen. Die Migration läuft
   automatisch beim Start (nach einem Sicherungspunkt) und auch beim Import alter Backups.
   Neue *optionale* Felder brauchen keine Migration, wenn der Code mit fehlenden Werten umgehen kann.
5. **Konfigurierbares bleibt Daten.** Neue Kategorien, Fragen und Felder gehören in die Einstellungen (`defaultSettings` +
   `normalizeSettings`), nicht hart in den Code. Neue Standardwerte für bestehende Nutzer über `normalizeSettings` ergänzen.
6. **Bei jeder Veröffentlichung** `APP_VERSION` (store.js) **und** `VERSION` (sw.js) gleich erhöhen. Neue Dateien in `ASSETS` (sw.js) eintragen.
7. **Keine externen Ressourcen** (CDNs, Fonts, Analytics, APIs). Die CSP bleibt streng. Kein `innerHTML` mit Nutzertext:
   der Helfer `h()` nutzt Textknoten. Keine `style="..."`-Attribute (CSP), sondern `el.style` per JS oder Klassen.
8. Das Backup-Format (`format: 'tagebuch-backup'`, `formatVersion`) muss abwärtskompatibel lesbar bleiben.

## Testen vor dem Veröffentlichen
Lokal starten: `python3 -m http.server 8000` im Ordner, dann `http://localhost:8000` öffnen.
Prüfen: Eintrag anlegen, neu laden (bleibt da?), Backup exportieren, Daten löschen, Backup importieren (alles wieder da?),
Konsole frei von Fehlern. Bei Migrationen zusätzlich ein Backup der alten Version importieren.

## Ideen für später
- Lokale KI auf dem MacBook (M1, z. B. Ollama oder Apples Foundation Models auf macOS): Backup-JSON einlesen und Wochen-/Monatsberichte schreiben, ohne dass Daten das eigene Gerät verlassen
- Wochenrückblick-Fragen am Sonntag, Gewohnheits-Tracker, Fotos pro Tag (OPFS), Jahresübersicht
