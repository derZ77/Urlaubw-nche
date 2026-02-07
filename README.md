# Urlaubsplaner (lokal/offline) — v3.3 (Start leer, hellblaues Theme)

Dieses Paket ist ein **lokaler** Prototyp (Single-User, offlinefähig), der aus Ihrer Excel-Struktur abgeleitet wurde.

## Start (empfohlen)
Service Worker / PWA-Install funktionieren zuverlässig über **localhost**:

```bash
python -m http.server 8080
```

Dann öffnen:
- http://localhost:8080

## Was dieses v3.3 (Start leer, hellblaues Theme) kann
- Stammdaten (Name, Soziale Belange, Urlaubsanspruch) bearbeiten
- Wünsche / Zeiträume je Mitarbeiter erfassen (bis zu 7)
- Plan-Ansicht als Monat oder (breit) Jahr
- KW-Umrechnung wie in Ihrer Excel-Hilfstabelle: **KW = Samstag bis Freitag**
- Lokale Speicherung (IndexedDB)
- Import/Export als JSON (Backup)

## Hinweise / nächste Ausbaustufen
- Direkter XLSX-Import/Export ist noch **nicht** enthalten (für komplett offline ohne externe Bibliotheken).
  Wenn Sie möchten, baue ich als nächsten Schritt:
  - XLSX-Import Ihrer Originaldatei (Sheet „Zeitraumeingabe Mitarbeiter“ + „Daten“)
  - XLSX-Export in kompatibles Format (oder 1:1 Sheet-Struktur)

Viel Spaß beim Testen!
