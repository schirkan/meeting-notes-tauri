# T-530: Automatische Meeting-Titel-Erkennung aus dem Fenstertitel

## Kontext
Status: geplant (9 Punkte offen)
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
- [ ] **Titel im Sidecar aufloesen**: Der Erkennungsprozess liest den Fenstertitel des erkannten Meeting-Prozesses ueber die Win32-API (`EnumWindows`, `GetWindowThreadProcessId`, `GetWindowTextW`, `IsWindowVisible`) und liefert ihn als optionales Feld `title` im Ereignis `meeting_detected`. - **offen**: Umsetzung steht aus; der Mechanismus ist in T-513 (Fenstertitel als Win32-Baustein) und im Sidecar-Code belegt.
- [ ] **Keine neue Abhaengigkeit**: Die Aufloesung passiert als P/Invoke im vorhandenen .NET-Sidecar (`sidecar/WindowTitleResolver.cs`), ohne neue NuGet-Pakete und ohne neue Rust-Krate. - **offen**: Umsetzung steht aus.
- [ ] **Titelregeln**: Der Rohtitel wird bereinigt: App-Suffixe wie "Microsoft Teams", "Zoom Meeting" oder "Slack" (mit Trennzeichen davor) entfallen, fuehrende und folgende Trennzeichen und Leerraum werden entfernt, generische Namen ("Microsoft Teams", "Zoom Meeting", "Chat", "Meeting") gelten als "kein Titel", Steuerzeichen werden entfernt, die Laenge ist auf 120 Zeichen begrenzt. - **offen**: Regeln sind festgelegt, die Umsetzung steht aus.
- [ ] **Prozesssuche statt fester PID**: Bevorzugt wird das Fenster der erkannten Prozess-ID. Hat es keinen brauchbaren Titel, werden die Fenster anderer Prozesse mit demselben Programmnamen geprueft (Teams verteilt seine Fenster auf mehrere Prozesse). - **offen**: Regel ist festgelegt, die Umsetzung steht aus.
- [ ] **Rust uebernimmt den Titel**: `MeetingDetectedPayload` erhaelt ein optionales `title: Option<String>`; der Wert wird als Meeting-Kontext gehalten und ueber das bestehende Ereignis `transcript:meeting-detected` an den Renderer weitergereicht. Ein Sidecar ohne Titel liefert `None` - kein Protokoll-Bump, weil das Feld optional ist. - **offen**: Umsetzung steht aus.
- [ ] **Titel im UI**: Die Oberflaeche zeigt den erkannten Titel der laufenden Sitzung (Statuskarte) und nennt die Quelle im Debug-Log. - **offen**: Umsetzung steht aus.
- [ ] **Titel im Export**: Das Frontmatter `title` des Markdown-Exports traegt den erkannten Titel; ohne Titel bleibt es bei "Meeting Notes <Datum>". Der Dateiname wird zu `<Titel-Kurzform>-<Zeitstempel>.md`; die Kurzform ist auf 60 Zeichen gekuerzt und enthaelt keine fuer Windows unzulaessigen Zeichen. Ohne Titel bleibt der Dateiname unveraendert. - **offen**: Umsetzung steht aus.
- [ ] **Manueller Start nutzt den Kontext**: Startet der Nutzer die Aufnahme selbst, greift der zuletzt erkannte Meeting-Kontext, solange das Meeting laeuft; danach greift der Titel der naechsten Erkennung. Ohne Kontext bleibt der Fallback. Dafuer laeuft der Erkennungsprozess auch ohne aktivierten Auto-Start - er beobachtet nur (Core Audio, keine Aufnahme, kein Azure), die Startentscheidung bleibt in Rust. - **offen**: Umsetzung steht aus.
- [ ] **Tests**: Die Sidecar-Validierung prueft die Titelregeln an Beispielen (Suffix, generischer Name, Laenge, Steuerzeichen), ein Rust-Test prueft das optionale Payload-Feld und die Dateinamens-Kurzform, ein UI-Test prueft den Titel im Export. - **offen**: Tests stehen aus.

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
- Umbenennen des Titels in der App ist nicht Teil dieses Specs.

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

**Workboard:** Bei der Umsetzung wird eine Karte auf dem Board
`meeting-notes-tauri` angelegt.
