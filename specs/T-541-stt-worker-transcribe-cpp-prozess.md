# T-541: STT-Worker - transcribe.cpp in eigenem Prozess

## Kontext
Status: geplant (3 Punkte offen)
Prioritaet: high
Datum: 12.12.2026
Abhaengigkeiten: [T-539: Parakeet-Familie als lokales STT-Modell](./T-539-parakeet-v3-lokales-stt-modell.md), [T-540: Machbarkeit und Abnahme](./T-540-parakeet-v3-machbarkeit-und-abnahme.md), [T-201: JSON-Lines-Protokoll](./T-201-json-lines-protokoll-tauri-zu-sidecar.md), [T-301: Sidecar-Spawn](./T-301-sidecar-spawn-via-shell-plugin.md), [T-504: Portable](./T-504-portable-build.md)

Diese Spec beschreibt die Trennung zwischen Tauri-Main und transcribe.cpp sowie das Protokoll des Worker-Prozesses. Modellwahl, Download und Bedienung stehen in [T-539](./T-539-parakeet-v3-lokales-stt-modell.md).

## Trennung vom Tauri-Main

- **Der Tauri-Main linkt transcribe-cpp nicht.** Er nutzt hoechstens `transcribe-cpp-types` (reines Rust, keine native Abhaengigkeit), um Ergebnis-Typen zu teilen, ohne die Engine zu bauen.
- **Die Inferenz laeuft in `MeetingNotes.Stt.exe`** (Crate `stt-worker`), einem eigenen Prozess. Transport sind JSON-Lines ueber `stdin` und `stdout`, Diagnose geht nach `stderr`.
- **Gruende:** die native ggml-Bibliothek gehoert nicht in den UI-Prozess; ein Absturz oder Haenger im Decoder reisst die Oberflaeche nicht mit; die CPU-lastige Inferenz blockiert nicht die Tokio-Runtime; der Worker hat einen eigenen Lebenszyklus, eigenen Build und eine eigene CI-Lane; das Modell wird nur im Worker geladen.
- **Ein Worker pro Audioquelle.** Die Bibliothek erlaubt pro Modell nur einen aktiven Stream; waehrend einer laufenden Stream-Sitzung melden andere Laeufe `Busy`. Mic und Speaker brauchen deshalb zwei Modellinstanzen. Auf dem Zielrechner (Intel N97, 4 Kerne) kommen zwei parallele Worker nicht mit (0,55x bis 0,74x Echtzeit, siehe [Messbericht](../context/parakeet-streaming-report.md)); die Strategie dafuer ist offen.
- **Kein automatischer Neustart waehrend einer Aufnahme**, wie beim Sidecar in [T-201](./T-201-json-lines-protokoll-tauri-zu-sidecar.md). Ein Absturz wird als Fehler gemeldet; die naechste Aufnahme startet einen neuen Worker.

## Protokoll 1.0.0

Ein JSON-Objekt pro Zeile, UTF-8, Newline-getrennt; `stdout` traegt ausschliesslich Protokollzeilen.

**App an Worker (`stdin`):**

| Kommando | Felder | Zweck |
|---|---|---|
| `handshake-ack` | - | Handshake bestaetigen |
| `load` | `model_path`, `threads` | Modell laden, Faehigkeiten melden |
| `stream-begin` | `stream_id`, `language`, `left_ms`, `chunk_ms`, `right_ms` | Stream-Sitzung eroeffnen |
| `audio` | `stream_id`, `sample_rate`, `pcm16_base64` | PCM16 little endian, 16 kHz mono |
| `stream-finalize` | `stream_id` | Stream abschliessen, finales Ergebnis |
| `stream-reset` | `stream_id` | Puffer verwerfen (Pause und Resume) |
| `transcribe-file` | `job_id`, `path`, `language` | WAV-Datei lokal transkribieren |
| `cancel` | `stream_id` oder `job_id` | Lauf abbrechen |
| `shutdown` | - | geordnetes Ende |

**Worker an App (`stdout`):**

| Ereignis | Felder | Zweck |
|---|---|---|
| `handshake` | `protocol_version`, `worker_version`, `capabilities` | erste Zeile, wie beim Sidecar |
| `loaded` | `arch`, `variant`, `backend`, `streaming`, `languages`, `max_audio_ms`, `load_ms` | Modell ist bereit |
| `stream-started` | `stream_id` | Stream steht |
| `text` | `stream_id`, `committed`, `tentative`, `full`, `revision`, `input_received_ms`, `buffered_ms` | laufender Text |
| `final` | `stream_id`, `text`, `language`, `tokens`, `segments` | Endstand mit Zeitstempeln |
| `file-result` | `job_id`, `text`, `language`, `tokens`, `segments`, `timings` | Ergebnis der Dateitranskription |
| `status` | `phase` | `started`, `stopped` |
| `error` | `code`, `message`, `stream_id` oder `job_id` | Fehler ohne Prozessabbruch |

**Audio:** PCM16 little endian, 16 kHz mono, Base64 in der `audio`-Zeile. 100 ms entsprechen 3.200 Byte und rund 4,3 kB Base64; das ist pro Quelle und Sekunde vernachlaessigbar. Roh-Audio verlaesst den Renderer nie; es laeuft Sidecar, Tauri-Main und Worker ueber Prozessgrenzen.

## Aufsicht und Grenzen

- Timeouts fuer `load`, `stream-begin` und `stream-finalize`; ein Timeout ist ein Fehler, kein stiller Weiterbetrieb.
- Die Audio-Warteschlange ist begrenzt. Bei Ueberlauf meldet der Worker einen Fehler statt Samples zu verwerfen.
- Der Worker beendet sich geordnet bei `shutdown` und bei EOF auf `stdin`.
- Kein Roh-Audio und keine Transkriptinhalte in Diagnoseprotokollen.

## Einstiegspunkte im Code

- `stt-worker/src/main.rs` (Einstieg, Kommandoschleife), `protocol.rs` (Nachrichten), `engine.rs` (Modell, Session, Stream), `audio.rs` (PCM16 nach f32).
- `src-tauri/src/stt_worker.rs` (Spawn, Leser, Schreiber, Ereignisse) und `src-tauri/src/stt_model.rs` (Download und Manifest).
- `sidecar/`: PCM-Weiterleitung statt eigener Erkennung fuer diesen Provider.

## Done When
- [x] Spike belegt: der Worker laedt das Modell, transkribiert eine WAV offline und streamt dieselbe Datei mit stabilem Prefix. Beleg: `stt-worker/src/main.rs`, Lauf am 12.12.2026 auf Intel N97 (4 Kerne); Offline 2,05x bis 4,02x Echtzeit, Streaming 1,20x bis 1,40x bei Geometrie 2800/2080/2080 ms, erster Text nach 4.160 ms; siehe [Messbericht](../context/parakeet-streaming-report.md).
- [ ] Chunk-Geometrie fuer den Live-Betrieb festgelegt: `left_ms`, `chunk_ms`, `right_ms`. - **offen**: auf Referenz-WAVs traegt 2800/2080/2080 ms; mit echter Meeting-Last, WASAPI-Capture und zweiter Quelle ist das zu bestaetigen.
- [ ] Verhalten bei Rueckstau festgelegt: Geometrie vergroessern, zweite Quelle zurueckstellen oder nach dem Stop transkribieren. - **offen**: zwei parallele Worker erreichen auf dem Zielrechner nur 0,55x bis 0,74x Echtzeit.
- [ ] Grenze der Audio-Warteschlange und die Timeouts festgelegt. - **offen**: erfordert einen Lauf mit echtem Meeting und absichtlich erzeugtem Rueckstau.

## Verifikation

- `cargo build --release` im Crate `stt-worker`, danach Offline- und Streaming-Lauf gegen eine Referenz-WAV.
- spaeter: Unit-Tests fuer Protokoll und PCM-Konvertierung, CI-Lane fuer den Worker-Build.

## Quellen (12.12.2026)
- transcribe-cpp: [API](https://docs.rs/transcribe-cpp/latest/transcribe_cpp/), Crate-Quellen `lib.rs` (Threading, Stream-Lease), `session.rs`, `streaming.rs`, `transcribe-cpp-types` (`RunOptions`, `StreamOptions`, `ParakeetBufferedStreamOptions`, `Transcript`, `Token`).
- [T-201](./T-201-json-lines-protokoll-tauri-zu-sidecar.md) als Vorbild fuer Handshake, Zeitlimits und Fehlerverhalten.
