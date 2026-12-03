# T-534: WAV-Dateiname mit Zeitstempel, Audioquelle und Meeting-Titel

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-525, T-530, T-532

Die lokal gespeicherten WAV-Dateien trugen im Dateinamen eine GUID
(`20261127T162500000Z-dcf951b3-c40f-45d7-af7b-47d380df4cd2-mic.wav`). Der
Name ist nicht lesbar, und die Aufnahme laesst sich nicht neben dem
Markdown-Export derselben Sitzung sortieren.

**Ziel:** Der WAV-Dateiname folgt demselben Muster wie der Markdown-Export:
`<yyyy-MM-dd> <hhmmss> <audio source> <meeting title>.wav` - ohne GUID.

**Abgrenzung:** Der Audioinhalt bleibt unveraendert (PCM 16 kHz, mono). Der
Zeitstempel ist der Start der Aufnahme, nicht der Zeitpunkt des Speicherns.
Ohne bekannten Meeting-Titel bleibt der Name bei Zeitstempel und Quelle.

## Anforderungen
- [x] **Dateiname ohne GUID**: Der Name der aufgezeichneten WAV enthaelt keine GUID und keine UUID mehr. - **Beleg:** `src-tauri/src/batch.rs` (`recording_file_name`, `recording_outputs`, `next_free_name`), `sidecar/BatchAudioRecorder.cs` (`ParseRecordingFileName`, `WaveTrack`), Rust-Test `the_recording_file_name_carries_the_timestamp_the_source_and_the_title`.
- [x] **Aufbau**: Der Name ist `<yyyy-MM-dd> <hhmmss> <source> <title>.wav` mit lokaler Zeit des Aufnahmebeginns; `source` ist `mic` oder `speaker`. Ohne Titel endet der Name nach der Quelle. - **Beleg:** `src-tauri/src/batch.rs` (`recording_file_stamp`, `recording_file_name`), Rust-Test `the_recording_file_name_carries_the_timestamp_the_source_and_the_title`.
- [x] **Windows-sicherer Titel**: Der Titel im Dateinamen nutzt dieselbe bereinigte Form wie der Markdown-Export (keine unzulaessigen Zeichen, keine Steuerzeichen, Worte mit Bindestrichen, hoechstens 60 Zeichen). - **Beleg:** `src-tauri/src/settings.rs` (`file_name_title`, `transcript_file_stem`), Rust-Test `the_recording_file_name_carries_the_timestamp_the_source_and_the_title`.
- [x] **Eindeutigkeit**: Zwei Aufnahmen innerhalb derselben Sekunde bekommen unterschiedliche Namen; die zweite erhaelt einen Zaehler (`-2`) statt einer GUID. Bereits vorhandene Dateien und `.partial`-Dateien werden uebersprungen. - **Beleg:** `src-tauri/src/batch.rs` (`next_free_name`), Rust-Test `produces_distinct_wav_names_and_validates_both_tracks`.
- [x] **Titelquelle**: Der Title kommt aus der Meeting-Erkennung: beim automatischen Start aus dem erkannten Meeting, beim manuellen Start aus dem zuletzt erkannten Titel der Oberflaeche. Ohne Titel bleibt der Dateiname beim Quellnamen. - **Beleg:** `src-tauri/src/commands.rs` (`start_recording_with_origin`, `start_recording_for_meeting`, `ExpectedSelection`), `src-tauri/src/batch.rs`, UI-Test `the recording start carries the detected meeting title for the WAV file names`.
- [x] **Protokoll zur Seite**: Das Sidecar bekommt je Quelle den fertigen Dateinamen (`--recording-mic-file`, `--recording-speaker-file`) statt eines Praefixes mit GUID. Das Sidecar prueft die Namen (Endung `.wav`, keine Pfad- oder Sonderzeichen, Laengengrenze) und lehnt eine Quelle ohne Dateinamen ab. - **Beleg:** `src-tauri/src/sidecar.rs` (`start_batch_recorder`), `sidecar/BatchAudioRecorder.cs` (`ParseRecordingFileName`, `RunAsync`), C#-Assertions in `sidecar/Validation/BatchAudioValidation.cs`.
- [x] **Startzeit aus dem Namen**: Beim Import einer eigenen WAV-Datei wird die Startzeit weiterhin aus dem Dateinamen gelesen, jetzt im neuen Format. - **Beleg:** `src-tauri/src/batch.rs` (`filename_start`), Rust-Test `produces_distinct_wav_names_and_validates_both_tracks`.

## Approach
- **Der Dateiname entsteht im Backend**: Rust kennt die Windows-Regeln und die lokale Zeit; der Renderer uebergibt nur den Titel. Es gibt keinen zweiten Dateinamen-Pfad im Frontend und keine Titelbereinigung im Sidecar.
- **Das Sidecar schreibt den Namen, den Rust berechnet hat**: Damit benennen Oberflaeche, Dateipfad und Datei auf der Platte dasselbe - ohne eine zweite Berechnung in C#.
- **Die Eindeutigkeit bleibt im Backend**: Die Aufnahmepfade werden vor dem Start vergeben; das Sidecar darf eine vorhandene Datei nicht ueberschreiben.
- **Die Seitenvereinbarung aendert sich**: Der Aufruf `--recording-prefix` entfaellt. Wie beim Transkript-Dateinamen gilt: App und Sidecar kommen aus demselben ZIP, aeltere Sidecars werden nicht unterstuetzt.

## Grenzen
- Der Titel ist eine Kurzform: Worte werden mit Bindestrichen verbunden, Sonderzeichen fallen weg. Die Aufnahme selbst enthaelt keinen Titel.
- Ohne erkanntes Meeting bleibt der Name `<yyyy-MM-dd> <hhmmss> <source>.wav`. Der Titel laesst sich danach nicht mehr nachtraeglich in den Dateinamen schreiben.
- Die Erkennung des Fenstertitels bleibt unveraendert; die Regeln stehen in [T-530](./T-530-automatische-meeting-titel-erkennung.md).

## Verifikation
- `npm run test:unit` - 158 Node- und UI-Tests, davon zwei neue Faelle ("the file workflow shows a loading animation while a WAV is selected and transcribed", "the recording start carries the detected meeting title for the WAV file names")
- `cargo test` - 71 Rust-Tests, davon ein neuer (`the_recording_file_name_carries_the_timestamp_the_source_and_the_title`)
- `npm run test:sidecar` - 800 Sidecar-Assertions gegen die Quellen
- `npm run typecheck`, `npm run lint`, `cargo fmt --check`, `cargo clippy -- -D warnings`, `dotnet format --verify-no-changes`, `npm run check:specs`
