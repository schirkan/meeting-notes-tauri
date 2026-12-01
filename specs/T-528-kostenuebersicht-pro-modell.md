# T-528: Kostenuebersicht pro Modell im Startdialog

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-523, T-516

Die Startseite zeigt die verfuegbaren Modelle, aber nirgends steht, was sie
kosten. Die Frage "was kostet das?" laesst sich aus der App heraus nicht
beantworten, obwohl genau diese Frage vor dem ersten Meeting gestellt wird.

**Entscheidung (zweite Fassung, 30.11.2026):** Der Dialog nennt echte
Azure-Listenpreise in Euro pro Audiostream fuer die Region **Sweden
Central**, gelesen von der offiziellen Azure-Preisliste am 30.11.2026. Die
erste Fassung enthielt bewusst keine Preise - Martin hat danach explizit
gefordert: echte Preise, Region Sweden Central. Die Preise stehen deshalb im
Code, mit Region und Stand in der Fusszeile, und der Button **Open Azure
pricing** verweist auf die Preisliste fuer die eigene Region.

**Grenze:** Listenpreise sind keine Rechnung. Region, Azure-Vertrag, Rabatte
und freie Kontingente aendern den Preis. Der Dialog sagt das im Fusszeilentext
und verlinkt die Quelle.

**Nachschlag (01.12.2026):** Der "free"-Hinweis bei Azure Speech ist
entfernt. Der Dialog nennt stattdessen die bezahlten Add-ons des
Live-Modells: Sprechererkennung und automatische Spracherkennung, jeweils
+€0.270/h je Audiostream und Merkmal ("per hour per feature" laut
Preisliste), zusammen live €1.438/h. Fuer Dateien sind beide Add-ons im
Dateipreis enthalten (Fussnote 2 der Preisliste: "Continuous Language
Identification and Diarization add-on features included with batch speech
to text"). Fuer MAI stimmt die Aussage zur Sprechererkennung jetzt:
MAI-Transcribe-2 trennt Sprecher fuer Dateien (Fast Transcription), nicht
im Live-Modell.

## Done When
- [x] **Dialog "Cost per model"**: Ein kleiner Dialog listet die vier Modelle untereinander, jeweils mit Modellname, einer Preiszeile und einer Liste der Extras. Beleg: `src/renderer/src/components/CostDialog.tsx` mit `COST_ENTRIES`; Screenshot `temp/cost-dialog.png`.
- [x] **Link auf der Startseite**: Der Dialog ist von der Startseite aus erreichbar, ohne Umweg ueber die Einstellungen. Beleg: `src/renderer/src/App.tsx`, Link "Cost per model" neben den Modelloptionen; Renderer-Test `tests/startup-ui.test.mjs` prueft den Klickpfad.
- [x] **Echte Preise in Euro fuer Sweden Central**: Die Preise stammen aus der offiziellen Azure-Preisliste, nicht aus Schaetzungen. Beleg: `CostDialog.tsx`: Live €0.898/h (Real-time Transcription), Files €0.324/h (Fast Transcription), Speaker recognition +€0.270/h (Diarization), Azure MAI Transcribe €0.090/h (MAI Transcribe-2, Aktionspreis bis 31.12.2026), SAPI und Web Speech €0.00/h. Die Extras nennen zusaetzlich die beiden bezahlten Add-ons des Live-Modells (Sprechererkennung und automatische Spracherkennung, je +€0.270/h, zusammen live €1.438/h); ein "free"-Hinweis bei Azure Speech ist nicht mehr enthalten.
- [x] **Quelle, Region und Stand sichtbar**: Der Fusszeilentext nennt Region und Datum. Beleg: `CostDialog.tsx`, Fusszeile "Azure list prices, Sweden Central, 30.11.2026. Your contract may differ."; Renderer-Test prueft die Preise und die Regionsangabe.
- [x] **Kurze Texte**: Die Texte sind auf Preis, Extras und eine Fusszeile reduziert. Beleg: `CostDialog.tsx` - je Modell eine Preiszeile und drei kurze Extras.
- [x] **Link zur offiziellen Preisliste**: Der Button "Open Azure pricing" oeffnet die feste Azure-Speech-Preisliste. Beleg: `src-tauri/src/commands.rs` mit `AZURE_SPEECH_PRICING_URL` und `open_azure_pricing`; die URL ist im Rust-Teil fest verdrahtet, damit der Renderer keine beliebigen Adressen oeffnen kann.
- [x] **Test**: Der Renderer-Test prueft die vier Modellkarten, die Stapelung, die Extras, die Preise, den Aufruf der Preisliste und das Schliessen mit Escape. Beleg: `tests/startup-ui.test.mjs`, Test "Cost per model shows every model with its extras and opens the Azure pricing page".
- [x] **Doku**: `README.md`, `CHANGELOG.md`, `SPEC.md` und `AGENTS.md` beschreiben den Dialog, die Preise und ihre Grenzen. Beleg: `README.md` (Abschnitt "Cost per model"), `CHANGELOG.md` (Unreleased/Added), `SPEC.md` (Abschnitt 5 und Spec-Index), `AGENTS.md` (Produktstand).

## Approach
- **Preise aus einer Quelle, nicht geschaetzt**: Gelesen wurde die offizielle
  Preisliste mit Region "sweden-central" und Waehrung EUR. Die Seite liefert
  je Meter eine Preiskarte pro Region; der Dialog uebernimmt daraus die
  Werte fuer Sweden Central.
- **Region und Stand in die Fusszeile**: Ohne diese Angaben waere eine Zahl
  irrefuehrend. Deshalb stehen Region, Waehrung und Datum direkt am Preis.
- **Pro Modell eine Karte**: Untereinander statt in einer Tabelle, weil die
  Extras unterschiedlich lang sind und die Dialogbreite nicht von der
  Tabellenbreite abhaengt.
- **Ein Dialog, ein Aufruf**: Die Preisliste laeuft ueber einen Tauri-Befehl
  mit der im Rust-Teil fest verdrahteten URL - dasselbe Muster wie beim
  Repository-Link, aber ohne frei uebergebene Adresse.
- **Wiederverwendung statt Sonderfall**: Der Dialog nutzt `SettingsDialog` und
  dessen Fokus-, Inert- und Escape-Verhalten. Kein zweiter Modal-Mechanismus.
- **Sprache Englisch**: Die Oberflaeche ist englisch (T-516), die Specs sind
  deutsch.

## Preistabelle (Quelle: Azure-Preisliste, 30.11.2026, Sweden Central, EUR)

| Meter | Preis |
|---|---|
| Real-time Transcription (Live, Standard) | €0.898 / h |
| Fast Transcription (Dateien, Standard) | €0.324 / h |
| MAI Transcribe-2 (Live und Dateien) | €0.090 / h (Aktionspreis bis 31.12.2026) |
| MAI Transcribe-1.5 | €0.324 / h |
| Batch Transcription | €0.162 / h |
| Diarization / Language ID / Pronunciation Assessment | €0.270 / h je Add-on (live) |
| Azure Speech live mit beiden Add-ons | €1.438 / h |
| Windows SAPI, Web Speech API | 0 € |

## Grenzen
- Listenpreis, nicht Rechnung: Vertrag, Rabatt und Freikontingent koennen
  abweichen. Die Preisliste bleibt die Quelle.
- Die Add-ons gelten fuer das Live-Modell. Bei Dateitranskription sind
  Sprechererkennung und automatische Spracherkennung im Dateipreis enthalten
  (Preislisten-Fussnote 2).
- Die Preise gelten fuer **Sweden Central**. In einer anderen Region gelten
  andere Werte; der Link oeffnet die Preisliste mit der Regionsauswahl.
- Der MAI-Preis von €0.090/h ist ein Aktionspreis bis 31.12.2026 und kann
  danach steigen.
- MAI-Transcribe-2 unterstuetzt Sprechererkennung (`diarization.enabled`) und
  automatische Spracherkennung (ohne `locales`) in der Fast-Transcription-API
  fuer Dateien. Im Live-Modell gibt es keine Sprechertrennung; dort bleibt das
  Control deaktiviert. Beleg: Microsoft Learn "MAI-Transcribe-2", Parameter
  `diarization.enabled` und `locales`, gelesen am 01.12.2026.
- Web Speech API faellt unter Azure nicht, kann aber Mikrofonaudio an den
  Browserdienst senden - der Dialog weist darauf hin.

## Verifikation
- `npm run typecheck` - ohne Fehler
- `npm run lint` (Biome) - ohne Befund
- `npm run test:unit` - gruen (142 Tests, inklusive Cost-Dialog-Test und Test fuer die MAI-Dateifunktionen)
- `npm run check:specs` - Spec-Konsistenz OK
- GitHub-Actions-Lauf `46379200662` (30.11.2026, `e119bf9`) ist gruen: TypeScript, Rust, C#-Build und C#-Sidecar-Validierung.
- Nachschlag vom 01.12.2026: `npm run typecheck`, `npm run lint` und `npm run test:unit` (142 Tests) gruen; GitHub-Actions-Lauf `46635959417` (01.12.2026, `6caea29`) ist gruen: TypeScript, Rust, C#-Build und C#-Sidecar-Validierung. Nach der Add-on-Korrektur ist Lauf `46638920822` (`0801990`) ebenfalls gruen.
- Preisquelle: Azure-Preisliste "Speech Model Prices", Region Sweden Central,
  Waehrung EUR, gelesen am 30.11.2026 (Preiskarten der Seite je Region).
