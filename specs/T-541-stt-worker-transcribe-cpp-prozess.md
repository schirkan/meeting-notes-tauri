# T-541: STT-Worker - transcribe.cpp in eigenem Prozess

## Kontext
Status: teils umgesetzt (4 Punkte offen; Live-Kette im Code, App-Lauf steht aus)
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

**Sidecar im Modus `local-stt`:** `--recognition-provider local-stt` nimmt Mic und Speaker-Loopback wie sonst auf, rechnet aber nicht selbst. Jedes Frame geht als `{"type":"audio","payload":{"stream":"mic","pcm16_base64":"..."}}` an den Tauri-Main, der es an den Worker weiterreicht. Der Modus braucht keinen Azure-Key, keinen Sapi-Recognizer und keine Internetverbindung; Pause und Resume entsprechen den uebrigen Betriebsarten. Beleg: `sidecar/LocalAudioForwarder.cs`, Validierung `sidecar/Validation/LocalSttValidation.cs` (8 Zusicherungen gegen das veroeffentlichte Single-File-Binary am 12.12.2026).

**Die Frames sind 100 ms gross (3.200 Byte).** Die Aufnahme liefert kleinere WASAPI-Pakete; unveraendert weitergereicht laeuft die Warteschlange des Workers ueber (64 Chunks sind dann nur 0,64 s Audio) und der Stream bricht mit `AUDIO_BACKLOG` ab. Der Sidecar buendelt deshalb auf 100 ms. Der Rest des letzten Blocks geht beim Stop noch raus, damit er im Endtranskript steht; beim Pausieren wird er verworfen, weil der Worker den Stream zuruecksetzt.

## Aufsicht und Grenzen

- Timeouts fuer `load`, `stream-begin` und `stream-finalize`; ein Timeout ist ein Fehler, kein stiller Weiterbetrieb. Die Zeitlimits liegen in der App (`stt_worker.rs`: 15 s Handshake, 300 s Load, 30 s Stream-Begin, 120 s Finalize), der Worker meldet nur Fehler.
- **Ein Timeout nennt seinen Grund.** Der Worker schreibt seine Diagnose nach `stderr`; die App haengt die letzten Zeilen an die Fehlermeldung und schreibt sie ins Debug-Log. Vor dem Start prueft die App zudem, ob die Modelldatei lesbar ist, und nennt den Pfad, wenn sie es nicht ist. Damit ist ein stilles Scheitern beim Laden ausgeschlossen.
- Der Modell-Download nutzt den konfigurierten Proxy der App und sonst eine direkte Verbindung; Umgebungs-Proxies werden nicht geerbt, HTTP 407 ist ein eigener Fehler, Zugangsdaten stehen in keiner Meldung.
- Die Audio-Warteschlange ist begrenzt: 32 Chunks im Stream-Thread und 64 im Kommando-Loop, zusammen rund zehn Sekunden Audio. Der Kommando-Loop blockiert nie auf dem Stream, damit `cancel` und `shutdown` sofort ankommen. Läuft der Puffer über, meldet der Worker `AUDIO_BACKLOG` und beendet den Stream, statt Samples still zu verwerfen; die App entscheidet über groessere Geometrie oder Transkription nach dem Stop.
- **Die Warteschlange des Workers muss zur Geometrie passen.** Der Worker puffert Linkskontext, Block und Rechtskontext, bevor er Text liefert; bei der Standardgeometrie (2800/4160/2080 ms) sind das rund sieben Sekunden Audio. Die Warteschlangen des Workers (64 Chunks im Kommando-Loop, 32 im Stream-Thread) passen nur, wenn die Frames 100 ms gross sind. Mit kleineren Frames stirbt der Stream nach wenigen Sekunden.
- **Rueckstau im Worker beendet den Strom.** Kommt das Audio schneller an, als der Worker verarbeitet, laeuft die Warteschlange ueber, der Worker beendet den Stream und meldet die folgenden Frames mit `UNKNOWN_STREAM`; ein `final` kommt dann nicht mehr. Gemessen am 13.12.2026: der Rauch-WAV (29 s Audio, ohne Echtzeit-Taktung) laesst den Strom so abbrechen, mit Echtzeit-Taktung laeuft derselbe Weg durch (0,68x bis 1,7x Echtzeit je nach Ausschnitt). In der App kommt das Audio in Echtzeit vom Mikrofon, aber auf dem N97 ist der Worker nicht in jedem Abschnitt schneller als Echtzeit - der Verlust muss als Fehler sichtbar werden, nicht als leeres Transkript.
- `cancel` bricht auch einen laufenden `feed`-Aufruf im nativen Decoder ab; der Worker meldet danach `CANCELLED`. `stream-finalize` und `stream-reset` stehen hinter dem wartenden Audio und gehen nicht verloren.
- Der Worker beendet sich geordnet bei `shutdown` und bei EOF auf `stdin`.
- `language` ist optional. Die Automatik war auf den Referenz-WAVs mindestens so gut wie die Vorgabe (`german.wav` war ohne Vorgabe besser); die App sollte die Sprache nicht erzwingen, solange das nicht gegengeprueft ist.
- Kein Roh-Audio und keine Transkriptinhalte in Diagnoseprotokollen.

Fehlercodes: `HANDSHAKE_REQUIRED`, `UNKNOWN_COMMAND`, `MODEL_REQUIRED`, `MODEL_LOAD_FAILED`, `BUSY`, `UNKNOWN_STREAM`, `STREAM_CLOSED`, `STREAM_FAILED`, `UNSUPPORTED_RATE`, `INVALID_AUDIO`, `AUDIO_BACKLOG`, `CANCELLED`, `FILE_FAILED`.

## Live-Betrieb

- `local-stt` ist ein Live-Provider ohne Cloud-Rueckfall: kein Azure-Key, kein Sapi-Recognizer, keine Internetverbindung noetig.
- Reihenfolge beim Start: Modell pruefen (fehlt es, startet die Aufnahme nicht), Worker starten und Modell laden, dann den Sidecar mit `--recognition-provider local-stt` starten.
- **Genau eine Quelle zur Zeit.** Der Worker fuehrt einen Stream pro Prozess, also rechnet das lokale Modell entweder das Mikrofon **oder** den Speaker-Loopback - nicht beides. Die Auswahl trifft der Nutzer im Einstellungsdialog (`Audio devices`); die App setzt daraus den Stream-Namen (`mic` oder `speaker`), den der Sidecar im Frame meldet und den der Worker oeffnet. Das Quellenlabel im Transkript folgt der Wahl (`Mic` oder `Speaker`).
- Die Audioframes des Sidecars gehen im Tauri-Main direkt an den Worker; rohes PCM verlaesst den Tauri-Prozess nicht nach aussen und erreicht den Renderer nie.
- Pause verwirft den gepufferten Ton im Worker (`stream-reset`), damit er nach dem Fortsetzen nicht weiterlaeuft.
- Beim Stop wird der Sidecar zuerst beendet, danach `stream-finalize` gesendet, damit der letzte Puffer noch im Ergebnis steht; der Worker meldet `final` mit Segmenten und Zeiten, die als Abschluss-Segment an den Renderer gehen.
- Fehler und Abbrueche beenden den Worker geordnet (`cancel`, `shutdown`); ein Absturz des Workers beendet die Aufnahme mit einer Fehlermeldung, ein Neustart erfolgt nicht automatisch.

## Einstiegspunkte im Code

- `stt-worker/src/main.rs` (Einstieg, Kommandoschleife), `protocol.rs` (Nachrichten), `engine.rs` (Modell, Session, Stream), `audio.rs` (PCM16 nach f32).
- `src-tauri/src/stt_worker.rs` (Spawn, Handshake, Leser, Schreiber, Timeouts, Ereignisse) und `src-tauri/src/stt_model.rs` (Manifest, Download mit Proxy, Resume, SHA256, Aktivierung) sind geschrieben.
- `sidecar/`: PCM-Weiterleitung statt eigener Erkennung fuer diesen Provider.

## Done When
- [x] Spike belegt: der Worker laedt das Modell, transkribiert eine WAV offline und streamt dieselbe Datei mit stabilem Prefix. Beleg: `stt-worker/src/main.rs`, Lauf am 12.12.2026 auf Intel N97 (4 Kerne); Offline 2,05x bis 4,02x Echtzeit, Streaming 1,20x bis 1,40x bei Geometrie 2800/2080/2080 ms, erster Text nach 4.160 ms; siehe [Messbericht](../context/parakeet-streaming-report.md).
- [ ] Chunk-Geometrie fuer den Live-Betrieb festgelegt: `left_ms`, `chunk_ms`, `right_ms`. - **offen**: der Default steht (`stt-worker/src/engine.rs`, 2800/4160/2080 ms, 1,70x bis 1,99x Echtzeit auf den Referenz-WAVs, erster Text nach rund 6,3 s), die Bestaetigung mit echter Meeting-Last und WASAPI-Capture steht aus. Die Geometrien des Trainingsmenus (L=70 Frames) erreichen auf dem N97 nur 0,40x bis 0,64x und tragen nicht; 2800/2080/2080 ms bleibt die Alternative mit weniger Latenz, hat aber auf `german.wav` keine Reserve.
- [ ] Verhalten bei Rueckstau festgelegt: Geometrie vergroessern, zweite Quelle zurueckstellen oder nach dem Stop transkribieren. - **offen**: zwei parallele Worker erreichen auf dem Zielrechner nur 0,55x bis 0,74x Echtzeit. Das Verhalten des Workers bei ueberlasteter Zufuhr ist gemessen (14.12.2026): kommen die Chunks schneller als der Decoder sie verarbeitet, meldet der Worker `AUDIO_BACKLOG` (64 Chunks in der Kommando-Warteschlange) und beendet den Stream; in Echtzeit-Zufuhr bleibt die Luecke aus.
- [ ] Grenze der Audio-Warteschlange und die Timeouts festgelegt. - **offen** (teilweise erledigt): die Warteschlange steht (32 Chunks im Stream-Thread, 64 im Kommando-Loop, `AUDIO_BACKLOG` bei Ueberlauf) und die Timeouts der App sind gesetzt (15 s Handshake, 300 s Load, 30 s Stream-Begin, 120 s Finalize). Zusaetzlich begrenzt die Live-Bridge ihre eigene Warteschlange auf 200 Frames (rund 20 s) und zaehlt verworfene Frames; die App meldet die Luecke als Warnung. Offen bleibt die Bestätigung der Grenzwerte mit echtem Meeting-Ton.
- [x] Akustische Abnahme des Modells mit deutschen Aufnahmen: zehn Saetze aus dem Tatoeba-Testbestand (16 kHz, mono, PCM16) ueber `transcribe-file` transkribiert - mittlere Wortgenauigkeit 100 %, rund 1,5 bis 1,8 s je Datei bei 3,5 bis 5,3 s Audio. Der Live-Pfad (Stream in Echtzeit, 21,4 s in fuenf Saetzen) liefert vier Zwischenereignisse und einen wortgleichen Enddruck. Beleg: [Testdatensatz](../context/german-test-set.md), Skript `scripts/test-stt-german.mjs`.
- [ ] Tauri-Seite angebunden: Worker spawnen, Modell laden, Audio weiterleiten, Ereignisse an den Renderer. - **offen** (Code steht, App-Lauf fehlt): `src-tauri/src/stt_worker.rs` (Spawn, Handshake mit Versionspruefung, `load`, `stream-begin`, `audio`, `stream-reset`, `stream-finalize`, `transcribe-file`, `cancel`, `shutdown`, Timeouts) und `src-tauri/src/stt_model.rs` (Manifest mit gepinnter Revision, Download ueber den konfigurierten Proxy, `Range`-Resume, Groesse und SHA256 vor der Aktivierung, `.part`-Datei, Abbruch, Entfernen) stehen mit Unit-Tests. Die Modellverwaltung ist als Commands verdrahtet (`get_stt_model_state`, `download_stt_model`, `cancel_stt_model_download`, `remove_stt_model` in `src-tauri/src/stt_commands.rs`), der Fortschritt laeuft als Bridge-Event `stt:model-progress`; Modellordner ist der App-Datenordner mit `models/`. Fuer Dateien gibt es `transcribe_local_file`: der Worker wird fuer den Auftrag gestartet, laedt das Modell, transkribiert die WAV und liefert Text, Segmente mit Zeiten und Tokenzahl. Der Sidecar liefert das PCM (`--recognition-provider local-stt`, `sidecar/LocalAudioForwarder.cs`); die Weitergabe im Tauri-Main (`src-tauri/src/stt_live.rs`, `src-tauri/src/commands.rs`) und die Bedienung im Renderer (`src/renderer/src/components/LocalModelPanel.tsx`, `use-app-state.ts`) sind fertig, der Worker liegt im Portable-Build (`scripts/dist-portable.mjs`). Die Transkription selbst ist mit deutschen Testaufnahmen akustisch belegt (siehe unten); offen bleibt der App-Lauf mit echtem Geraet (Sidecar -> Tauri -> Worker in einem Lauf).

## Kettenpruefung (13.12.2026)

- Sidecar (`local-stt`) und STT-Worker wurden headless gekoppelt: der Sidecar liefert seine 100-ms-Frames, der Test reicht sie als `audio`-Kommandos an den Worker, und der Worker liefert `text`/`final`. Ergebnis: 238 Frames in rund 24 s ohne `AUDIO_BACKLOG` und ohne weiteren Fehler, der `final`-Ereignis kam an.
- Der akustische Teil liess sich auf diesem Rechner nicht belegen: das Mikrofon (`Microphone (USB Audio and HID)`) liefert nur Stille (-96,7 dBFS, Spitze 0). Der Beweis fuer Sprache im Transkript steht damit weiterhin aus.
- Zwei Fehler sind dabei aufgefallen und behoben: der Sidecar stuerzte mit einer NullReference ab, sobald nur das Mikrofon (kein Loopback) lief; und die Frames kamen in WASAPI-Paketgroesse statt 100 ms.

## Akustische Abnahme (14.12.2026)

- Deutsche Testdateien aus dem Tatoeba-Bestand bezogen, nach 16 kHz mono PCM16 gewandelt und mit dem Worker transkribiert: mittlere Wortgenauigkeit 100 % ueber zehn Saetze (`scripts/test-stt-german.mjs`, Solltexte in `tests/fixtures/german-sentences.json`). Herleitung, Quellen und Grenzen: [Testdatensatz](../context/german-test-set.md).
- Der Live-Pfad hat denselben Text geliefert: 21,4 s Audio in fuenf Saetzen, vier `text`-Ereignisse, Enddruck wortgleich (`scripts/test-stt-worker.mjs --realtime`).
- Beim schnellen Zufahren des Audios (ohne `--realtime`) laeuft die Warteschlange des Workers ueber: der Worker meldet `AUDIO_BACKLOG` und beendet den Stream. In Echtzeit tritt das nicht auf.
- Ein Fehler ist dabei aufgefallen und behoben: direkt nach `file-result` meldete der Worker fuer den naechsten Auftrag `BUSY`, weil der Job-Thread seinen Abschluss erst nach dem Ereignis meldete. Der Worker wartet jetzt kurz auf das Ende des vorherigen Auftrags, statt den Folgeauftrag abzulehnen (`stt-worker/src/main.rs`).
- Offen bleibt die Abnahme in der laufenden App mit echtem Geraet.

## Verifikation

- `cargo build --release` im Crate `stt-worker`, danach Offline- und Streaming-Lauf gegen eine Referenz-WAV.
- `cargo test --release` im Crate `stt-worker` (Protokoll und PCM-Konvertierung).
- `node scripts/test-stt-worker.mjs --exe stt-worker/target/release/MeetingNotesStt.exe --model <gguf> --wav <wav> [--wav2 <wav>] [--realtime]`: Smoke-Test ueber das Protokoll (Handshake, Modell laden, Live-Stream, BUSY, Fehlerfaelle, Dateiauftrag, Shutdown). Ohne `--realtime` stuertzt der Test das Audio so schnell, dass der Worker den Stream verliert - der Test meldet dann die Worker-Fehler auf stderr. Am 13.12.2026 mit `--realtime` bestanden (Live-Stream, Dateiauftrag, Fehlerfaelle, Shutdown).

## Quellen (12.12.2026)
- transcribe-cpp: [API](https://docs.rs/transcribe-cpp/latest/transcribe_cpp/), Crate-Quellen `lib.rs` (Threading, Stream-Lease), `session.rs`, `streaming.rs`, `transcribe-cpp-types` (`RunOptions`, `StreamOptions`, `ParakeetBufferedStreamOptions`, `Transcript`, `Token`).
- [T-201](./T-201-json-lines-protokoll-tauri-zu-sidecar.md) als Vorbild fuer Handshake, Zeitlimits und Fehlerverhalten.
