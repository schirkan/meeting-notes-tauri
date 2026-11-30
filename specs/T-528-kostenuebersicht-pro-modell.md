# T-528: Kostenuebersicht pro Modell im Startdialog

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-523, T-516

Die Startseite zeigt die verfuegbaren Modelle, aber nirgends steht, was sie
kosten. Die Frage "was kostet das?" laesst sich aus der App heraus nicht
beantworten, obwohl genau diese Frage vor dem ersten Meeting gestellt wird.

**Entscheidung:** Keine festen Preise im Code. Preise haengen von Region,
Azure-Vertrag und aktuellen Aktionen ab; die App kennt davon nichts. Der Dialog
sagt deshalb, **was** abgerechnet wird und **was nicht**, und verweist auf die
offizielle Azure-Preisliste. Ein Link auf die Startseite macht die
Kostenfrage einen Klick entfernt.

## Done When
- [x] **Dialog "Cost per model"**: Ein kleiner Dialog listet die vier Modelle untereinander, jeweils mit Modellname, einer kurzen Aussage zur Abrechnung und einer Liste der Extras. Beleg: `src/renderer/src/components/CostDialog.tsx` mit `COST_ENTRIES` (standard, mai-transcribe-2-streaming, windows-sapi, web-speech); Screenshot `temp/cost-dialog.png` zeigt die Karten untereinander.
- [x] **Link auf der Startseite**: Der Dialog ist von der Startseite aus erreichbar, ohne Umweg ueber die Einstellungen. Beleg: `src/renderer/src/App.tsx`, Link "Cost per model" neben den Modelloptionen; Renderer-Test `tests/startup-ui.test.mjs` prueft den Klickpfad.
- [x] **Keine festen Preise**: Im Code steht kein Preis, kein Preis pro Stunde und keine Waehrung. Beleg: `Select-String -Path src/renderer/src/components/CostDialog.tsx -Pattern 'EUR|USD|\$|\u20ac'` findet keinen Betrag; die Aussagen beschreiben nur die Abrechnungsgrundlage.
- [x] **Link zur offiziellen Preisliste**: Der Button "Open Azure pricing" oeffnet die feste Azure-Speech-Preisliste. Beleg: `src-tauri/src/commands.rs` mit `AZURE_SPEECH_PRICING_URL` und `open_azure_pricing`; die URL ist im Rust-Teil fest verdrahtet, damit der Renderer keine beliebigen Adressen oeffnen kann.
- [x] **Test**: Der Renderer-Test prueft die vier Modellkarten, die Stapelung, die Extras, den Aufruf der Preisliste und das Schliessen mit Escape. Beleg: `tests/startup-ui.test.mjs`, Test "Cost per model dialog"; `npm test` laeuft mit 137 Tests gruen.
- [x] **Doku**: `README.md`, `CHANGELOG.md`, `SPEC.md` und `AGENTS.md` beschreiben den Dialog und seine Grenzen. Beleg: `README.md` (Abschnitt "Cost per model"), `CHANGELOG.md` (Unreleased/Added), `SPEC.md` (Abschnitt 5.6 und Spec-Index), `AGENTS.md` (Produktstand).

## Approach
- **Kein Preis im Code**: Eine veraltete Zahl im Dialog waere schlimmer als
  keine Zahl. Die Preisliste aendert sich ohne Vorwarnung, und zwar auch
  regional. Der Dialog beschreibt die Abrechnungsgrundlage (Audiohoehe,
  Gesamt, Preview) und laesst die Zahl der Preisliste.
- **Pro Modell eine Karte**: Untereinander statt in einer Tabelle, weil die
  Extras unterschiedlich lang sind und die Dialogbreite nicht von der
  Tabellenbreite abhaengt. Jede Karte traegt Name, Abrechnung und Extras.
- **Ein Dialog, ein Aufruf**: Die Preisliste laeuft ueber einen Tauri-Befehl
  mit der im Rust-Teil fest verdrahteten URL - dasselbe Muster wie beim
  Repository-Link, aber ohne frei uebergebene Adresse.
- **Wiederverwendung statt Sonderfall**: Der Dialog nutzt `SettingsDialog` und
  dessen Fokus-, Inert- und Escape-Verhalten. Kein zweiter Modal-Mechanismus.
- **Sprache Englisch**: Die Oberflaeche ist englisch (T-516), die Specs sind
  deutsch. Die Screenshots zeigen deshalb die englischen Labels.

## Grenzen
- Der Dialog nennt keine Preise und keine Quote. Das ist Absicht: die App
  kennt weder Region noch Vertrag des Nutzers.
- Die Aussage "Microphone and speaker loopback are separate streams, so
  recording both counts the meeting twice" beschreibt die Abrechnungsgrundlage
  der Azure-Nutzung, nicht eine Zusage ueber die Rechnung des Nutzers.
- Web Speech API kann Mikrofonaudio an den Browserdienst senden, ohne dass
  Azure-Azure-Nutzung entsteht. Der Dialog weist darauf hin, weil "lokal" hier
  nicht zutrifft.

## Verifikation
- `npm run typecheck` - ohne Fehler
- `npm run lint` (Biome) - ohne Befund
- `npm test` - 137 Tests gruen (Node/UI, inklusive Cost-Dialog-Test)
- `cargo clippy --all-targets -- -D warnings` - ohne Befund
- `cargo test` - 65 Tests gruen
- `npm run check:specs` - Spec-Konsistenz OK
- GitHub-Actions-Lauf `46375731776` (30.11.2026, `4d6691c`) ist gruen: TypeScript, Rust, C#-Build und C#-Sidecar-Validierung.
