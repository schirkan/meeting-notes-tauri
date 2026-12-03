# T-536: 24-Stunden-Uhr als Voreinstellung

## Kontext
Status: umgesetzt
Prioritaet: low
Abhaengigkeiten: T-532

Mit dem Zeitformat unter **Settings > General** war auch die Wahl der
Voreinstellung offen. Die bisherige Darstellung war die 12-Stunden-Uhr mit
AM/PM; der Nutzer waehlt sie nicht.

**Ziel:** Neue Installationen starten mit der 24-Stunden-Uhr ohne AM/PM.

**Abgrenzung:** Bereits gespeicherte Einstellungen bleiben unveraendert -
wer 12 Stunden gewaehlt hat, behaelt sie.

## Anforderungen
- [x] **Voreinstellung im Backend**: Ohne gespeichertes `timeFormat` gilt `24h`. - **Beleg:** `src-tauri/src/settings.rs` (`TimeFormat` mit `#[default]` auf `TwentyFourHour`, `default_time_format`), Rust-Test `the_time_format_falls_back_to_the_twenty_four_hour_clock`.
- [x] **Voreinstellung im Frontend**: `DEFAULT_USER_SETTINGS.timeFormat` ist `24h`, und die Normalisierung faellt bei unbekannten oder fehlenden Werten auf `24h` zurueck. - **Beleg:** `src/shared/config-contract.ts` (`DEFAULT_USER_SETTINGS`, `normalizeUserSettings`), Test `the time format defaults to the 24-hour clock and keeps an explicit 12-hour clock` in `tests/config-utils.test.mjs`.
- [x] **Anzeige folgt der Einstellung**: Die Transkriptuhr zeigt damit standardmaessig die 24-Stunden-Uhr; die Wahl `12h` wirkt sofort. - **Beleg:** UI-Test `the time format in the settings switches the clock in the transcript` in `tests/startup-ui.test.mjs`.

## Approach
- **Eine Aenderung an zwei Stellen**: Rust-Default und Frontend-Default. Beide Stellen nutzen dieselbe Benennung (`24h`/`12h`), damit die Konfiguration nicht uebersetzt werden muss.
- **Keine Migration**: Gespeicherte Werte werden unveraendert gelesen. Der Wechsel betrifft nur Nutzer ohne eigene Auswahl.

## Grenzen
- Bereits gespeicherte `12h` bleibt bestehen; der Wechsel auf 24 Stunden erfolgt bewusst in den Einstellungen.
- Die Markdown-Datei fuehrt eigene Zeitangaben im Frontmatter; sie folgen der Einstellung nicht ([T-532](./T-532-zeitformat-und-transkript-dateiname.md)).

## Verifikation
- `npm run test:unit` - 158 Node- und UI-Tests
- `cargo test` - 71 Rust-Tests
- `npm run typecheck`, `npm run lint`, `npm run check:specs`
