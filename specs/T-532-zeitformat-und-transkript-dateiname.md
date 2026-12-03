# T-532: Zeitformat und Meeting-Titel im Transkript-Dateinamen

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-506, T-530

Das Transkript zeigte die Uhrzeit fest im 12-Stunden-Format mit AM/PM, ohne
Möglichkeit der Wahl. Der Dateiname des Markdown-Exports lautete
"<Titel>-<Zeitstempel>.md" und war damit weder lesbar noch mit dem gewuenschten
Format "yyyy-MM-dd hhmmss <title>.md" vereinbar.

**Ziel:** Der Nutzer waehlt unter **Settings > General** zwischen 12 und 24
Stunden, und der Export schreibt den Dateinamen im geforderten Format - als
Vorgabe im Speichern-Dialog des Export-Knopfes und im automatischen Export.

**Abgrenzung:** Die Uhrzeit im laufenden Transkript wird geaendert, nicht der
Inhalt. Der Markdown-Export behaelt seine eigene Zeitangabe im Frontmatter.

## Anforderungen
- [x] **Einstellung im Bereich General**: Unter **Settings > General** steht eine Auswahl "Time format" mit "12-hour (AM/PM)" und "24-hour". Sie wird mit den uebrigen Benutzereinstellungen gespeichert und ueberlebt einen Neustart. - **Beleg:** `src/shared/config-contract.ts` (`TimeFormat`, `UserSettings.timeFormat`, `normalizeUserSettings`), `src/renderer/src/components/SettingsPanel.tsx`, `src-tauri/src/settings.rs` (`TimeFormat`, `UserSettings.time_format`).
- [x] **Anzeige im Transkript**: Die Uhrzeit jeder Zeile folgt der Einstellung. Ohne Einstellung gilt die 24-Stunden-Uhr ohne AM/PM (T-536); gespeicherte Werte bleiben unveraendert. - **Beleg:** `src/shared/time-format.ts` (`formatClockTime`), `src/renderer/src/components/TranscriptPanel.tsx`, `src/renderer/src/use-app-state.ts` (Startzeit im Timer-Tooltip).
- [x] **Dateiname**: Der Export schreibt "<yyyy-MM-dd> <hhmmss> <Titel>.md" mit lokaler Zeit. Ohne Titel bleibt es bei "transcript". - **Beleg:** `src-tauri/src/settings.rs` (`transcript_file_name_at`, `transcript_file_stamp`), Rust-Tests `the_transcript_file_name_carries_the_timestamp_and_the_title` und `the_transcript_file_name_without_a_title_stays_readable`.
- [x] **Windows-tauglicher Titel**: Der Titel im Dateinamen enthaelt keine fuer Windows unzulaessigen Zeichen (`\`/`:`*`?"<>|`), keine Steuerzeichen, keine abschliessenden Punkte oder Leerzeichen und keine reservierten Geraetenamen (CON, PRN, AUX, NUL, COM1-9, LPT1-9). Er ist auf 60 Zeichen gekuerzt. - **Beleg:** `src-tauri/src/settings.rs` (`transcript_file_stem`, `RESERVED_FILE_STEMS`), Rust-Test `a_reserved_windows_name_is_not_used_as_a_file_name`.
- [x] **Vorgabe im Speichern-Dialog**: Der Export-Knopf schlaegt denselben Dateinamen als Vorgabe vor; der automatische Export (nach der Aufnahme und beim Beenden) nutzt ihn ebenfalls. - **Beleg:** `src-tauri/src/commands.rs` (`save_transcript_markdown_as` nutzt `settings::transcript_file_name`), `src-tauri/src/settings.rs` (`write_transcript_markdown`).
- [x] **Breiteres Titelfeld**: Das Eingabefeld fuer den Meeting-Titel in der zweiten Toolbar ist doppelt so breit und traegt keine Beschriftung mehr links; die Screenreader-Beschriftung "Meeting title" bleibt erhalten. - **Beleg:** `src/renderer/src/components/HeroStatusCard.tsx`, `src/renderer/src/styles.css` (`.meeting-title-field input`), UI-Test "the meeting title field has no visible label and is twice as wide".

## Approach
- **Eine Formatfunktion**: `formatClockTime` in `src/shared/time-format.ts` formatiert die Uhrzeit; Renderer und Tests nutzen dieselbe Stelle. Die Einstellung wirkt nur auf die Anzeige.
- **Der Dateiname entsteht im Backend**: Rust kennt die Windows-Regeln und die lokale Zeit. Der Renderer uebergibt nur den Titel - es gibt keinen zweiten Dateinamen-Pfad im Frontend.
- **Reservierte Geraetenamen mitfuehren**: "CON.md" ist auf Windows ebenfalls unzulaessig. Solche Titel bekommen ein fuehrendes "_" und bleiben damit lesbar.
- **Ohne Label, mit aria-label**: Das Feld bleibt ueber `aria-label` benannt; die sichtbare Beschriftung waere nur eine zweite, schmalere Zeile in derselben Toolbar.

## Grenzen
- Die Einstellung gilt fuer das laufende Transkript und die Startzeit-Anzeige. Bereits geschriebene Markdown-Dateien behalten ihre Zeitangaben.
- Die Voreinstellung ist die 24-Stunden-Uhr (T-536). Eine bereits gespeicherte 12-Stunden-Einstellung bleibt erhalten.
- Der Titel wird im Dateinamen zu einer Kurzform mit Bindestrichen (Leerzeichen ersetzt). Das haelt den Namen portabel und lesbar; Sonderzeichen wie `?` oder `:` fallen weg.
- Die Erkennung des Fenstertitels bleibt unveraendert; die Regeln stehen in [T-530](./T-530-automatische-meeting-titel-erkennung.md).

## Verifikation
- `npm run test:unit` - 158 Node- und UI-Tests, davon zwei neue Faelle ("the time format in the settings switches the clock in the transcript", "the meeting title field has no visible label and is twice as wide")
- `cargo test` - 71 Rust-Tests, davon vier neue (Dateiname, Dateiname ohne Titel, reservierte Namen, Zeitformat)
- `npm run test:sidecar` - 800 Sidecar-Assertions gegen die Quellen, 812 gegen das publizierte Binary

Nachschlag vom 03.12.2026: Die Voreinstellung ist jetzt die 24-Stunden-Uhr (T-536); `npm run verify` ist gruen (Typecheck, 158 Node-/UI-Tests, 800 C#-Assertions, Spec-Konsistenz).
- `npm run typecheck`, `npm run lint`, `cargo fmt --check`, `cargo clippy -- -D warnings`, `dotnet format --verify-no-changes`, `npm run check:specs`

Nachschlag vom 02.12.2026: `npm run verify` ist gruen (Typecheck, 156 Node-/UI-Tests, 799 C#-Assertions, Spec-Konsistenz).
