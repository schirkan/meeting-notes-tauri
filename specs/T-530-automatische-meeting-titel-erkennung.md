# T-530: Automatische Meeting-Titel-Erkennung aus dem Fenstertitel

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-513, T-506, T-201

Jedes Transkript heisst heute "Meeting Notes <Datum>". Nach einem Meeting-
tag mit fuenf Gespraechen liegen fuenf Dateien mit demselben Namen im Export-
ordner. Welche Datei zu welchem Gespraech gehoert, laesst sich nur am Inhalt
erkennen.

**Ziel:** Die App benennt das Meeting selbst - aus dem Fenstertitel der
Meeting-Anwendung (Teams, Zoom, ...). Der Name erscheint in der Oberflaeche,
im Markdown-Export (Frontmatter `title`) und im Dateinamen des Exports.
Ohne Kalender, ohne Cloud, ohne zusaetzliche Berechtigung: gelesen wird nur
die Titelzeile des Fensters, das die Audiositzung des erkannten Meetings
gehoert.

**Abgrenzung:** Der Titel ist ein *Name*, kein Kalendertermin. Es gibt
keinen Ort, kein Datum, keine Teilnehmerliste aus dem Kalender - die Daten
bleiben lokal in der App und im Export.

## Done When
- [x] **Titel im Sidecar aufloesen**: Der Erkennungsprozess liest den Fenstertitel des erkannten Meeting-Prozesses ueber die Win32-API (`EnumWindows`, `GetWindowThreadProcessId`, `GetWindowTextW`, `IsWindowVisible`) und liefert ihn als optionales Feld `title` im Ereignis `meeting_detected`. - **Beleg:** `sidecar/WindowTitleResolver.cs` (`ResolveForProcess`, P/Invoke ohne NuGet-Paket), `sidecar/MeetingDetectedPayload.cs` (Feld `title` mit `JsonIgnore(WhenWritingNull)`), `sidecar/Program.cs` reicht den Titel im `--detect-only`-Pfad weiter.
- [x] **Keine neue Abhaengigkeit**: Die Aufloesung passiert als P/Invoke im vorhandenen .NET-Sidecar (`sidecar/WindowTitleResolver.cs`), ohne neue NuGet-Pakete und ohne neue Rust-Crate. - **Beleg:** `sidecar/MeetingNotes.Sidecar.csproj` und `src-tauri/Cargo.toml` ohne neue Abhaengigkeit.
- [x] **Titelregeln**: Der Rohtitel wird bereinigt: App-Suffixe wie "Microsoft Teams", "Zoom Meeting" oder "Slack" (mit Trennzeichen davor) entfallen, fuehrende und folgende Trennzeichen und Leerraum werden entfernt, generische Namen ("Microsoft Teams", "Zoom Meeting", "Chat", "Meeting") gelten als "kein Titel", Steuerzeichen werden entfernt, die Laenge ist auf 120 Zeichen begrenzt. Der Beitritts-Prompt von Teams ("Besprechung beitreten |", englisch "Join meeting |") wird zusammen mit seinem Trennzeichen entfernt; das endgueltige Besprechungsfenster fuehrt ihn nicht mehr. - **Beleg:** `sidecar/Validation/WindowTitleValidation.cs` mit 46 neuen Assertions (Suffix, Prefix, generische Namen, Steuerzeichen, Laenge, Wire-Format).
- [x] **Prozesssuche statt fester PID**: Bevorzugt wird das Fenster der erkannten Prozess-ID. Hat es keinen brauchbaren Titel, werden die Fenster anderer Prozesse mit demselben Programmnamen geprueft (Teams verteilt seine Fenster auf mehrere Prozesse). - **Beleg:** `WindowTitleResolver.ResolveForProcess` sammelt zuerst die Fenster der Prozess-ID und danach die Fenster gleichen Programmnamens; `WindowTitleValidation` prueft beide Wege.
- [x] **Rust uebernimmt den Titel**: `MeetingDetectedPayload` erhaelt ein optionales `title: Option<String>`; der Wert wird als Meeting-Kontext gehalten und ueber das bestehende Ereignis `transcript:meeting-detected` an den Renderer weitergereicht. Ein Sidecar ohne Titel liefert `None` - kein Protokoll-Bump, weil das Feld optional ist. - **Beleg:** `src-tauri/src/sidecar.rs` und `src-tauri/src/autostart.rs`; Rust-Test `parse_meeting_detected` mit und ohne Titel, das Protokoll bleibt 2.0.0.
- [x] **Titel im UI**: Die Oberflaeche zeigt den erkannten Titel der laufenden Sitzung und nennt die Quelle im Debug-Log. Das Eingabefeld ist doppelt so breit und traegt keine Beschriftung mehr links; die Screenreader-Beschriftung "Meeting title" bleibt erhalten. - **Beleg:** zweite Toolbar auf der Transkriptseite (`src/renderer/src/components/HeroStatusCard.tsx`, `.console-toolbar`) mit dem Eingabefeld "Meeting title"; der Renderer uebernimmt den Titel aus `transcript:meeting-detected` (`src/renderer/src/use-app-state.ts`); UI-Test "the meeting title field has no visible label and is twice as wide".
- [x] **Titel im Export**: Das Frontmatter `title` des Markdown-Exports traegt den erkannten Titel; ohne Titel bleibt es bei "Meeting Notes <Datum>". Der Dateiname lautet `<yyyy-MM-dd> <hhmmss> <Titel-Kurzform>.md`; die Kurzform ist auf 60 Zeichen gekuerzt und enthaelt keine fuer Windows unzulaessigen Zeichen. Derselbe Name ist die Vorgabe im Speichern-Dialog des Export-Knopfes. Ohne Titel bleibt der Dateiname bei `<Zeitstempel> transcript.md`. - **Beleg:** `src/shared/transcript-markdown.ts`, `src-tauri/src/settings.rs` und `src-tauri/src/commands.rs` mit Rust-Tests fuer Frontmatter und Dateinamen; Details in [T-532](./T-532-zeitformat-und-transkript-dateiname.md).
- [x] **Manueller Start nutzt den Kontext**: Startet der Nutzer die Aufnahme selbst, greift der zuletzt erkannte Meeting-Kontext, solange das Meeting laeuft; danach greift der Titel der naechsten Erkennung. Ohne Kontext bleibt der Fallback. Dafuer laeuft der Erkennungsprozess auch ohne aktivierten Auto-Start - er beobachtet nur (Core Audio, keine Aufnahme, kein Azure), die Startentscheidung bleibt in Rust. - **Beleg:** `src-tauri/src/autostart.rs` startet die Erkennung auch ohne aktivierten Auto-Start; die doppelte Meldung beim Aufnahmestart ist entfernt.
- [x] **Tests**: Die Sidecar-Validierung prueft die Titelregeln an Beispielen (Suffix, Prefix, generischer Name, Laenge, Steuerzeichen), ein Rust-Test prueft das optionale Payload-Feld und die Dateinamens-Kurzform, ein UI-Test prueft den Titel im Export. - **Beleg:** 800 Sidecar-Assertions gegen die Quellen (`npm run test:sidecar`) und 812 gegen das publizierte Binary, 71 Rust-Tests, Node-/UI-Tests (`npm run test:unit`) mit dem Fall "a detected meeting fills the meeting title and the copy uses it".

## Approach
- **Im Sidecar, nicht in Rust**: Der Erkennungsprozess kennt die Prozess-ID des
  erkannten Meetings bereits (Core-Audio-Sitzung, T-513). .NET kann die
  Win32-Funktionen per P/Invoke aufrufen; in Rust waere dafuer eine neue
  Windows-Krate noetig. Der Weg mit der kleinsten Aenderung ist der Weg
  im Sidecar.
- **Ein Feld, kein neuer Befehl**: Der Titel reist im vorhandenen Ereignis
  `meeting_detected` mit. Kein neues Kommando, keine Abfrage, kein zweiter
  Kanal zwischen Sidecar und App.
- **Optionales Feld, kein Protokoll-Bump**: Das Feld fehlt in aelteren
  Sidecars. Der Rust-Parser liest es nur, wenn es da ist - die App laeuft
  weiter mit Protokoll 2.0.0.
- **Einmal pro Sitzung**: Der Titel wird beim Start der Sitzung aus dem
  Meeting-Kontext uebernommen und waehrend der Sitzung nicht mehr geaendert.
  Fenstertitel von Teams wechseln waehrend des Meetings (Chat-Fenster,
  Benachrichtigungen) - der Titel im Moment der Erkennung ist der
  Meeting-Name.
- **Fallback immer vorhanden**: Kein Titel ist kein Fehler. Export und UI
  verhalten sich wie heute, ohne Hinweisdialog und ohne Abbruch.
- **Nur der Titel des Meeting-Fensters**: Gelesen wird ausschliesslich die
  Titelzeile von Fenstern der erkannten Meeting-Prozesse. Der Fensterinhalt
  wird nie gelesen, fremde Fenster werden nicht angefasst, und es geht
  nichts ueber das Netz.
- **Kein Kalender**: Die Kalenderwege aus T-513 (Graph, Outlook-COM, UWP)
  bleiben draussen. Sie brauchen ein Konto oder eine lokale Outlook-
  Installation und liefern einen Termin, nicht den Fenstertitel.

## Grenzen
- Nur Top-Level-Fenster: Electron-Anwendungen im Vollbild oder ohne
  Titelleiste liefern keinen Titel. Dann gilt der Fallback.
- Der Fenstertitel ist nicht immer der Meeting-Name. Teams zeigt in manchen
  Fenstern "Chat | <Kanal>" oder einen Benachrichtigungstitel. Die
  generischen Namen werden abgefangen, ein falscher Titel kann aber
  durchrutschen - der Nutzer benennt die Datei notfalls um.
- Browser-Meetings (Google Meet im Browser) haben keinen Meeting-Prozess;
  hier greift der Titel nicht.
- Der Titel wird einmal bei der Erkennung gelesen. Aendert sich der
  Fenstertitel spaeter, bleibt der urspruengliche Name stehen.
- Der Titel ist Metadaten des eigenen Meetings. Er erscheint in UI und
  Export, wird aber nicht an Azure uebertragen - nur der Ton geht zum
  Dienst.

## Ergaenzung nach der Umsetzung
- Das in dieser Spec ausgeschlossene Umbenennen des Titels ist doch enthalten:
  die zweite Toolbar der Transkriptseite traegt ein editierbares Feld
  "Meeting title". Der Wert geht in Kopie und Export ein. Die Aktionen
  Copy, Clear und Speakers sowie der Timer stehen in derselben Zeile, damit
  die Transkriptseite eine eigene Werkzeugzeile hat.
- Der Kopf bleibt auf der Transkriptseite fuer Aufnahme, Stop, Einstellungen
  und das Overflow-Menue. Auf der Startseite gibt es keine zweite Toolbar.
- Auch auf der Startseite zeigt der Kopf keine Transkriptaktionen und keinen
  Timer mehr: Copy, Export, Clear, Speakers und die Zeit stehen ausschliesslich
  in der zweiten Toolbar der Transkriptseite. Der Export liegt nicht mehr im
  Overflow-Menue, sondern nur noch in der zweiten Toolbar.
- Das Titelfeld ist niedriger (24 px) und zeigt keinen lila Fokusrahmen; der
  globale Fokusrahmen der anderen Eingabefelder bleibt unveraendert.

## Verifikation
- `npm run test:sidecar` - Sidecar-Validierung mit den neuen Titelfaellen
- `npm run test:unit` - Node- und UI-Tests inklusive Export-Titel
- `npm run typecheck` - ohne Fehler
- `npm run lint` (Biome) - ohne Befund
- `npm run check:specs` - Spec-Konsistenz OK
- GitHub-Actions-Lauf mit gruenen Jobs TypeScript, Rust, C#-Build und
  C#-Sidecar-Validierung
- Manuelle Abnahme: Teams-Meeting beitreten, Titel im Fenster beobachten,
  Auto-Start abwarten, Export oeffnen und Titel in Frontmatter und
  Dateiname pruefen

Nachschlag vom 01.12.2026: `npm run typecheck`, `npm run lint` (Biome), `cargo fmt --check`, `cargo clippy -- -D warnings`, `dotnet format --verify-no-changes` und `npm run check:specs` sind gruen; `npm run test:unit` mit 146 Tests, `cargo test` mit 66 Rust-Tests, `npm run test:sidecar` mit 786 Assertions gegen die Quellen und 799 gegen das publizierte Binary. GitHub-Actions-Lauf `46657458770` (01.12.2026, `1fad52d`) ist gruen: TypeScript, Rust, C#-Build und C#-Sidecar-Validierung.

Offen bleibt die manuelle Abnahme: ein echtes Teams-Meeting mit Titel im
Fenster, Auto-Start und Export. Das braucht ein Windows-Fenster mit Teams.

**Workboard:** Bei der Umsetzung wird eine Karte auf dem Board
`meeting-notes-tauri` angelegt.
