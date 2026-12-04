# Schichtwerk

Persönliches Logbuch für Baumaschinen als Web-App (PWA) fürs Handy:
Tagesbericht mit Abfahrtskontrolle, Wochenansicht, Tanken (HVO 100 / AdBlue),
Wartungs-Erinnerungen und Arbeitszeit – für mehrere Geräte.

- Läuft offline und lässt sich über „Zum Home-Bildschirm“ installieren.
- Alle Einträge bleiben auf dem Gerät (localStorage). Nichts wird an einen Server gesendet.
- Sicherung als JSON-Datei, z. B. in iCloud Drive („Verlauf“ → „Sicherung speichern“).
- Optionale App-Sperre mit PIN (PBKDF2-Hash, nur auf dem Gerät gespeichert).

Bei Änderungen an der App in `sw.js` die `VERSION` hochzählen, damit Handys die neue Version laden.
