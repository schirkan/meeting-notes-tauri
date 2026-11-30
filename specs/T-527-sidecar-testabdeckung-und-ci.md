# T-527: Sidecar-Testabdeckung und ihre Durchsetzung in der CI

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-515, T-526

Die Review-Frage "Gibt es keine Tests fuer das Sidecar?" war berechtigt: Es gab
sie, aber niemand konnte sie im CI-Lauf sehen. Drei Ebenen existieren, keine
davon lief in `ci.yml` oder im Release-Workflow:

| Ebene | Ort | Umfang |
|---|---|---|
| C#-Validierungslauf | `sidecar/Validation/` (10 Dateien, eigener `Check()`-Mechanismus statt xUnit/NUnit) | 746 Assertions gegen die Quellen, 759 gegen das publizierte, getrimmte Single-File-Binary |
| Rust-Tests | `src-tauri/src/sidecar.rs` (Teil der 65 Rust-Tests) | Tauri-Seite des Protokolls: Handshake, Argument-Weitergabe, portable Layouts, Stereo, Tray |
| Node/UI-Tests | `tests/*.test.mjs` (Teil der 136 Tests) | Sidecar-Integration: Portable-Build, Cleanup, Latenz |

**Entscheidung:** Kein neues Test-Framework. Der vorhandene Validierungslauf ist
der beste Deckel fuer die Sidecar-Logik, weil er das echte Binary startet und das
JSON-Lines-Protokoll prueft - genau die Schnittstelle, an der die App haengt.
Neu war nur die Durchsetzung: ein eigener CI-Job und ein Release-Schritt.

**Hindernis fuer die CI:** Zwei Proben brauchen ein echtes Mikrofon (Erkennungsmodus
mit fremder Capture-Sitzung, bestehende Session). GitHub-Runner haben kein
Aufnahmegeraet, der Lauf wäre dort rot geworden. Der Harness ueberspringt diese
Proben jetzt, wenn kein Capture-Endpoint existiert - ein objektives Kriterium, kein
pauschales "gruen", und lokal mit Mikrofon aendert sich nichts.

## Done When
- [x] **Bestandsaufnahme**: Die drei Testebenen sind benannt und ihre Umfaenge gemessen. Beleg: `sidecar/Validation/` mit `Program.cs` und neun Validierungsdateien; `npm run test:sidecar` meldet "PASS: 746 sidecar assertions", `npm run test:sidecar:published` meldet "PASS: 759 sidecar assertions"; beide Laeufe enden mit Exitcode 0.
- [x] **Geraeteproben sind optional**: Fehlt ein Capture-Endpoint, ueberspringt der Lauf die Mikrofonproben mit einer SKIPPED-Meldung, statt fehlzuschlagen. Beleg: `sidecar/Validation/Program.cs` mit `HasCaptureDevice()`; simulierter Lauf ohne Geraet: "PASS: 730 sidecar assertions (local proxy; microphone-session probes skipped (no capture endpoint))", Exitcode 0; mit Mikrofon unveraendert 746 Assertions.
- [x] **CI-Job**: `ci.yml` prueft das Sidecar bei jedem Push auf `main` und jedem Pull Request - einmal gegen die Quellen, einmal gegen das publizierte Binary. Beleg: `.github/workflows/ci.yml`, Job `sidecar` mit den Schritten "Sidecar validation (source)", "Publish the sidecar", "Sidecar validation (published binary)"; GitHub-Actions-Lauf `46365362719` vom 30.11.2026 ist gruen (2m27s fuer den Job).
- [x] **Release-Gatter**: Das Sidecar-Binary, das im ZIP landet, wird vor der Veroeffentlichung gegen dieselben Assertions geprueft. Beleg: `.github/workflows/release.yml`, Schritt "Sidecar validation (published binary)" direkt nach dem Tauri-Build; der Job `sidecar` im CI-Lauf `46365362719` fuehrt denselben Befehl gegen das publizierte Binary aus.
- [x] **Doku**: Der Testbestand und seine Grenzen sind in `README.md`, `AGENTS.md` und `CHANGELOG.md` beschrieben. Beleg: `README.md` (Abschnitt "Releases and CI"), `AGENTS.md` (Produktstand, Befehlstabelle, CI/CD), `CHANGELOG.md` (Unreleased).

## Approach
- **Kein xUnit/NUnit/MSTest**: Ein Test-Framework haette eine zweite Abhaengigkeit
  und eine zweite Projektstruktur eingefuehrt. Der Validierungslauf beweist mehr,
  weil er das gepackte Binary startet und dessen JSON-Lines-Ereignisse liest.
- **Ein Skip, kein Fail**: Nur die Mikrofonproben werden uebersprungen, und nur
  wenn das Betriebssystem keinen Capture-Endpoint meldet. Der Resampler-Probe
  folge bereits derselben Regel (MediaFoundation antwortet nicht).
- **Quelle und Binary getrennt pruefen**: Der Lauf gegen die Quellen faengt
  Logikfehler, der Lauf gegen das Binary Fehler beim Trimmen und bei der
  Self-Contained-Veroeffentlichung. Beide gehoeren in den CI.
- **Release vor dem ZIP**: Der Release-Workflow publiziert den Sidecar ueber
  `build.rs`. Der Validierungsschritt sitzt direkt danach und prueft genau die
  Datei, die spaeter im ZIP liegt.
- **Ein Job mehr, nicht eine Matrix**: `ci.yml` bekommt einen vierten Job
  `sidecar`. Die vier Jobs laufen parallel auf `windows-latest`, weil der
  Sidecar eine Windows-Runtime braucht.
- **Der Testlauf selbst muss stabil sein**: Mit dem vierten Job war der Runner
  starker belastet, und der Silence-Countdown-Test im Renderer schlug deshalb
  zeitweise fehl - er las den Text nach dem naechsten Sekundentick. Der Test
  friert jetzt die Basisuhr ein; der angezeigte Wert ist damit unabhaengig von
  der Last des Runners.
- **Die Uhr muss vor dem Mount eingefroren sein**: Ein spaeteres Einfrieren
  genuegt nicht. Die App merkt sich den Zeitpunkt der letzten Audioaktivitaet
  vor dem Freeze; die Countdown-Frist entsteht dann aus zwei verschiedenen
  Uhren und zeigt 59 s oder 61 s statt 60 s. Der Freeze gehoert deshalb in
  das Init-Script des Testharness, also vor dem Start der App. Beleg:
  `tests/startup-ui.test.mjs`, `freezeSilenceClock` im Init-Script; CI-Lauf
  `46376155980` (30.11.2026) zeigte genau diesen Fehler mit "61s", nach dem
  Fix laufen beide Silence-Tests wiederholt gruen.

## Verifikation
- `npm run test:sidecar` - 746 Assertions, Exitcode 0
- `npm run test:sidecar:published` - 759 Assertions, Exitcode 0
- `npm run publish:sidecar` - Exitcode 0, publiziert nach `src-tauri/target/sidecar-publish`
- `dotnet format sidecar/Validation/MeetingNotes.Sidecar.Validation.csproj --verify-no-changes` - ohne Befund
- `npm run check:specs` - Spec-Konsistenz OK
