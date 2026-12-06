// Klassisches (Nicht-Modul-)Skript, das vor der App läuft.
// Zeigt Fehler an, falls die App selbst gar nicht erst starten kann
// (z. B. Datei fehlt beim Hochladen oder der Browser versteht den Code nicht).
(function () {
  function show(text) {
    if (window.__tagebuchReady) return;
    var main = document.getElementById('main');
    if (!main) return;
    var box = document.createElement('div');
    box.className = 'card fatal';
    var h = document.createElement('h2'); h.textContent = '⚠️ Die App konnte nicht starten';
    var p = document.createElement('p'); p.textContent = 'Schick Claude einen Screenshot dieser Meldung. Häufige Ursache: Beim Hochladen auf GitHub fehlt eine Datei – alle Dateien müssen direkt im Hauptordner liegen.';
    var pre = document.createElement('pre'); pre.textContent = text + '\n' + location.href + '\n' + navigator.userAgent;
    box.appendChild(h); box.appendChild(p); box.appendChild(pre);
    main.innerHTML = '';
    main.appendChild(box);
  }
  window.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) show('Datei nicht gefunden: ' + (t.src || t.href));
    else show('Fehler: ' + (e.message || e.error) + (e.filename ? ' (' + e.filename + ':' + e.lineno + ')' : ''));
  }, true);
  if (location.protocol === 'file:') {
    document.addEventListener('DOMContentLoaded', function () {
      show('Die Datei wurde direkt geöffnet (file://). Die App funktioniert nur über ihre Internetadresse in Safari, z. B. https://DEINNAME.github.io/tagebuch/');
    });
  }
})();
