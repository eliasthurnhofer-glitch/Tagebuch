# Tagebuch – Einrichtung (ca. 10 Minuten, am MacBook)

Deine Einträge bleiben **nur auf deinem iPhone**. Online liegt nur der Programmcode, und der enthält keine Daten.
Die App kann technisch nichts an fremde Server schicken (Sicherheitsregel in `index.html`).

## 1. Online stellen (kostenlos über GitHub Pages)

1. Auf **github.com** ein kostenloses Konto anlegen (falls noch keins da ist).
2. Oben rechts **+ → New repository**. Name: `tagebuch`. Sichtbarkeit: **Public** (für das kostenlose Pages nötig; öffentlich ist nur der Code, nie deine Einträge). Dann **Create repository**.
3. Auf der neuen Seite: **uploading an existing file** anklicken. **Alle 12 Dateien** aus dem entpackten Ordner markieren und hineinziehen (es gibt keine Unterordner). Dann **Commit changes**.
4. Im Repository: **Settings → Pages**. Bei *Source*: **Deploy from a branch**, Branch **main**, Ordner **/ (root)**, dann **Save**.
5. Nach 1–2 Minuten steht dort deine Adresse, z. B. `https://DEINNAME.github.io/tagebuch/`.

## 2. Aufs iPhone holen

1. Die Adresse in **Safari** öffnen.
2. **Teilen-Symbol → „Zum Home-Bildschirm“**, „Als Web-App öffnen“ eingeschaltet lassen, dann **Hinzufügen**.
3. Das Tagebuch **ab jetzt nur noch über das Symbol auf dem Home-Bildschirm öffnen**. Der Safari-Tab hat einen eigenen, getrennten Speicher.

## 3. Datensicherheit einrichten (einmal, dann wöchentlich)

- **Einstellungen → 🔒 Verschlüsseltes Backup speichern → In Dateien sichern →** einen Ordner in iCloud Drive wählen (z. B. „Tagebuch-Backups“).
- Das Passwort gut aufbewahren (z. B. im iPhone-Passwort-Manager). Ohne Passwort ist das Backup nicht zu öffnen.
- Die App erinnert dich, wenn das letzte Backup älter als 7 Tage ist.
- Zusätzlich legt die App **automatisch Sicherungspunkte** auf dem Gerät an: täglich und vor jedem Update oder Import.

## 4. Tägliche Gewohnheit

- **Erinnerungen-App:** neue Erinnerung „Tagebuch ✍️“, täglich z. B. 21:30 – und eine für Sonntagabend „Wochenrückblick 📅“.
- **Diktieren:** ins Textfeld tippen und dann auf das 🎤 unten rechts auf der Tastatur.
- **Schnell-Modus** (~60 Sek.: Zustand, Schlaf, Gewohnheiten, Highlight) für müde Tage, **Ausführlich** für Reflexion, Lebensbereiche, Vorsatz für morgen und Tags.
- **Sonntags** erinnert dich die App an den Wochenrückblick, am Monatsende an „Der Monat in einem Satz“.

## 5. Updates / neue Funktionen

1. Mit Claude die Änderung bauen lassen (siehe `CLAUDE.md`).
2. Vorher in der App ein Backup machen.
3. Die geänderten Dateien auf GitHub hochladen (gleiche Stelle, „Add file → Upload files“, überschreibt die alten). Alle Dateien liegen direkt im Hauptordner.
4. Die App auf dem iPhone öffnen. Es erscheint „Neue Version verfügbar → Aktualisieren“. Deine Daten bleiben dabei unberührt.
