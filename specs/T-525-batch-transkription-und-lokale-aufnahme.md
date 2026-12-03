# T-525: Batch-Transkription und lokale Meeting-Aufnahme

## Kontext
Status: teils umgesetzt (1 Punkt offen)
Abhaengigkeiten: [T-509](./T-509-audio-capture-auf-wasapirecorderbuilder-umstellen.md), [T-523](./T-523-native-windows-stt-provider.md), [T-524](./T-524-native-windows-stt-machbarkeit.md)

## Bedienung und Daten

- Die Startseite zeigt **Record a meeting** links und **Transcribe audio files** rechts. Links stehen Geraete vor der Live-Modellwahl; **Record for later** braucht kein Modell. Bei vorhandenem Transkript wechselt **Home** zur Startseite, ohne das Transkript zu loeschen. Web Speech ist ausschliesslich Live. Bestehende Einstellungen bleiben Live; nur `user.transcription.mode: "batch"` schaltet um.
- Die Startseite speichert Aenderungen sofort. Datei-Modell, Sprache, automatische Spracherkennung und Sprechererkennung liegen separat unter `user.fileTranscription` und werden fuer den Dateiauftrag verwendet. Aeltere Konfigurationen uebernehmen bis zur ersten Aenderung die bisher gemeinsam genutzten Sprach-/Sprecherwerte und Azure Standard als Dateimodell. WAV-Pfade und Startzeiten sind keine Defaults.
- Start und Meeting-Auto-Start nehmen im Batch-Modus nur lokal auf. Azure-Zugangsdaten oder ein verfuegbares Erkennungsmodell sind dafuer nicht erforderlich. Auto-Stop finalisiert die Aufnahme; Pause wird nicht angeboten. Die bisherigen Grenzen fuer automatisches **Live**-Starten aendern sich nicht.
- Neue Aufnahmen liegen im selben Zielordner wie der Markdown-Export (standardmaessig neben der App), auch wenn der automatische Export aus ist. Alte WAVs werden nicht verschoben. Mikrofon und Speaker Loopback werden separat als PCM WAV (16 kHz, 16 Bit, Mono) gespeichert. Der Klick bzw. der Auto-Start-Ausloesezeitpunkt ist auf beiden Spuren Sekunde 0. Anfaenglich fehlende Pakete werden als Stille abgebildet. Die Dateinamen tragen den lokalen Aufnahmezeitstempel, die Audioquelle und den Meeting-Titel: `<yyyy-MM-dd> <hhmmss> mic <Titel>.wav` bzw. `... speaker <Titel>.wav`; ohne Titel endet der Name nach der Quelle. Eine GUID im Dateinamen gibt es nicht mehr ([T-534](./T-534-wav-dateiname-ohne-guid.md)). Neue Aufnahmen schreiben kein `recording.json`. Erst ein erfolgreicher Stop nach Finalisierung fuellt die Spuren und den gemeinsamen Start ins Batch-Formular ein. WAVs bleiben lokal, bis sie manuell entfernt werden, und lassen sich spaeter erneut importieren.
- Im Dateibereich eine oder zwei WAVs explizit Mikrofon/Speaker zuordnen. Der Start stammt aus dem App-Dateinamen oder wird anhand eines Dateisystemzeitstempels geschaetzt. Neu eingegebene Zeiten werden vor dem Auftrag in UTC umgerechnet. Mehrdeutige Ortszeiten duerfen nicht still auf den frueheren Zeitpunkt fallen; fuer die Unterscheidung ist der UTC-Offset massgeblich. Unveraenderte Zeitstempel behalten ihre Zeitzone und Millisekunden. Segmentzeiten sind Spurstart plus Offset und werden quellenuebergreifend sortiert; der gemeinsame bzw. frueheste Aufnahmestart bleibt im Markdown unabhaengig vom ersten gesprochenen Segment erhalten. Azure Standard, Azure MAI und SAPI koennen zwei Spuren liefern.
- Nur eine ausdruecklich gestartete und bestaetigte Azure-Dateitranskription uebertraegt Audio an die konfigurierte Azure-Speech-Ressource; Windows SAPI liest die WAV lokal und bietet keine Sprechererkennung. Kein automatischer Providerwechsel und kein automatischer Modell-Download. Dateien bleiben auch bei Transkriptionsfehlern erhalten.
- Im Dateibereich bleiben **Sprechererkennung** und **Auto-detect** fuer beide Azure-Modelle aktiv: MAI-Transcribe-2 unterstuetzt in der Fast-Transcription-API `diarization.enabled` und die automatische Spracherkennung, solange `locales` fehlt. Nur Windows SAPI deaktiviert beide Controls. Das Live-Modell MAI trennt keine Sprecher; dort bleibt das Live-Control deaktiviert. Beleg: Microsoft Learn "MAI-Transcribe-2" und "Fast transcription API", gelesen am 01.12.2026; `sidecar/BatchTranscription.cs` (`AzureDefinition`), `src/renderer/src/components/BatchAudioPanel.tsx`.
- Azure-Dateitranskription verwendet `azure.batchEndpoint` (**Settings → Azure → Resource endpoint**), alternativ einen bereits passenden Ressourcen-Endpunkt aus `azure.endpoint`. Regionale Live-Endpunkte sind dafuer nicht geeignet. Region, Key und ein gueltiger Datei-Endpunkt lassen sich ohne Live-Endpunkt speichern; erst Azure Standard Live verlangt seinen eigenen Endpunkt. Das Debug-Log zeigt Modell, Spur und Ergebnis; SAPI meldet auch abgelehnte Erkennungen und den gemeldeten Eingangspegel. Keine Zugangsdaten, Dateipfade oder Transkriptinhalte im Batch-Log.

## Abnahme

- [x] Live bleibt Default; Web Speech ist kein Dateimodell. Seine gespeicherte Live-Auswahl hindert die lokale Batch-Aufnahme nicht. Beleg: `src/shared/speech-models.ts`, `src-tauri/src/batch.rs`, `tests/startup-ui.test.mjs`.
- [x] Batch-Auto-Start und -Stop steuern den lokalen Audiorecorder, nicht einen STT-Dienst. Beleg: `src-tauri/src/commands.rs`, `sidecar/BatchAudioRecorder.cs`.
- [x] Dateierkennung fuer die drei Batch-Modelle und Uebergabe an die bestehende Transkriptansicht. Beleg: [BatchTranscription.cs](../sidecar/BatchTranscription.cs), [use-app-state.ts](../src/renderer/src/use-app-state.ts).
- [x] Modelleigenes Verhalten der Dateioptionen geprueft: MAI erlaubt Sprechererkennung und automatische Spracherkennung, SAPI nicht. Beleg: `tests/startup-ui.test.mjs` ("the file panel keeps speaker recognition and automatic language detection for the MAI model"), `src/renderer/src/components/BatchAudioPanel.tsx`.
- [x] Die Aufnahme bleibt stetig: die Geraeteuhr verankert die Spur, das Audio selbst
  laeuft ohne Luecke von Paket zu Paket. Beleg: `sidecar/BatchAudioRecorder.cs`
  (`WaveTrack.Anchor`), `sidecar/Validation/BatchAudioValidation.cs` ("A device clock
  that drifts against the sample count leaves the recording seamless"). Messung am
  03.12.2026 mit 440-Hz-Ton ueber den Loopback (8 s, echter Sidecar-Lauf): vor der
  Aenderung 527 Spruenge im Speaker-WAV, danach 2 - das ist der Tonansatz aus der
  Stille. Keine Luecken mehr im Signal.
- [ ] Reales Mikrofon und Loopback zusammen aufnehmen; Synchronitaet und automatisches Stoppen am Meeting-Ende messen. - **offen**: erfordert freigegebene Audioquellen und eine interaktive Meeting-App.
- [x] Bestaetigten WAV-Upload mit Azure Standard und Azure MAI an einer geeigneten Ressource geprueft. Beleg: Nutzerabnahme vom 28.11.2026.

Workboard: `440e6921-7d49-4702-b849-2fb43e36d1f4`, `1e4f4251-fa49-4649-8fa0-2a8aaafef632`.
