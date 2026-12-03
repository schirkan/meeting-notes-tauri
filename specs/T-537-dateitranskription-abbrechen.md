# T-537: Dateitranskription abbrechen

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-525, T-535

Die Dateitranskription lief ohne Rueckweg: der Sidecar-Prozess durfte bis zu
30 Minuten laufen, und die Oberflaeche zeigte waehrenddessen nur eine
Ladeanzeige. Bei einer langen Datei oder einem schlechten Netzwerk konnte der
Nutzer den Vorgang weder beenden noch den Weg zum naechsten Schritt finden.

**Ziel:** Der Nutzer bricht eine laufende Dateitranskription ab. Der Vorgang
endet sofort, die WAV-Dateien und das bisherige Transkript bleiben unveraendert.

**Abgrenzung:** Es geht um die Dateitranskription, nicht um die Live-Aufnahme.
Die Live-Aufnahme hat mit **Stop** bereits einen eigenen Weg.

## Anforderungen
- [x] **Abbruch-Knopf**: Waehrend der Transkription zeigt der Dateibereich einen Knopf **Cancel**, der den Lauf beendet. - **Beleg:** `src/renderer/src/components/BatchAudioPanel.tsx`, UI-Test `a running file transcription can be cancelled`.
- [x] **Der Prozess stirbt mit dem Lauf**: Der Sidecar-Prozess wird beim Abbruch beendet; er laeuft nicht im Hintergrund weiter. - **Beleg:** `src-tauri/src/batch.rs` (`child.kill()`), Rust-Test `a cancel_request_ends_a_running_file_transcription`.
- [x] **Kein Fehler, sondern eine Info**: Der Abbruch meldet eine Info, keinen Fehler. Die WAV-Dateien bleiben gewaehlt, das bisherige Transkript bleibt stehen. - **Beleg:** `src/renderer/src/use-app-state.ts` (`BATCH_CANCELLED_MESSAGE`), UI-Test `a running file transcription can be cancelled`.
- [x] **Ein Abbruch gilt fuer den ganzen Lauf**: Bei zwei Spuren bricht der Abbruch beide ab, nicht nur die erste. - **Beleg:** `src-tauri/src/batch.rs` (`baseline` vor der Schleife, `wait_after` je Spur).
- [x] **Kein Signal geht verloren**: Ein Abbruch, der vor dem Beginn eines Laufs angefordert wurde, stoert den naechsten Lauf nicht. - **Beleg:** `src-tauri/src/batch.rs` (`BatchCancel.baseline`), Rust-Test `a cancel_request_ends_a_running_file_transcription`.

## Approach
- **Ein Zaehler statt eines Merkers**: `BatchCancel` zaehlt die Abbruchwuensche. Jeder Lauf merkt sich den Stand zu seinem Beginn. So kann ein alter Abbruch keinen neuen Lauf abbrechen, und kein Signal geht zwischen Pruefung und Warten verloren.
- **Der Prozess bleibt killbar**: `wait_with_output` wuerde den Kindprozess uebernehmen. Stattdessen laeuft die Ausgabe in eigenen Tasks, damit `child.kill()` moeglich bleibt.
- **Eine Meldung als Konstante**: `CANCELLED_MESSAGE` in Rust und `BATCH_CANCELLED_MESSAGE` in der Oberflaeche nennen denselben Text. Die Oberflaeche erkennt den Abbruch daran und zeigt eine Info statt eines Fehlers.

## Grenzen
- Der Abbruch beendet die Transkription der gewaehlten Datei. Ein bereits fertiges Teilergebnis gibt es nicht - die Transkription liefert ihr Ergebnis am Ende.
- Die Live-Aufnahme hat ihren eigenen Stop-Knopf; dieser Spec aendert daran nichts.
- Die Pruefung der Abbruchmeldung im Oberflaechen-Test nutzt einen simulierten Sidecar.

## Verifikation
- `npm run test:unit` - 160 Node- und UI-Tests, davon zwei neue Faelle ("a running file transcription can be cancelled", "the settings dialog stays open when the mouse is released outside after a click inside")
- `cargo test` - 72 Tests, davon einer neuer Fall ("a cancel_request_ends_a_running_file_transcription")
- `npm run typecheck`, `npm run lint`, `npm run check:specs`
