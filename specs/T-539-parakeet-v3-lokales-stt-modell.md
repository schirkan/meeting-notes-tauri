# T-539: Parakeet-Familie als lokales STT-Modell mit Download bei Bedarf

## Kontext
Status: geplant (5 Punkte offen)
Prioritaet: mittel
Datum: 11.12.2026, ergaenzt 11.12.2026 (Laufzeit- und Live-Alternativen)
Abhaengigkeiten: [T-523: Provider-Vertrag](./T-523-native-windows-stt-provider.md), [T-525: Batch und lokale Aufnahme](./T-525-batch-transkription-und-lokale-aufnahme.md), [T-201: JSON-Lines-Protokoll](./T-201-json-lines-protokoll-tauri-zu-sidecar.md), [T-306: Proxy-Transport](./T-306-proxy-aware-azure-transport.md), [T-504: Portable](./T-504-portable-build.md), [T-512: Single-File-Sidecar](./T-512-sidecar-targetframeworks-und-single-file.md)

Messungen und Abnahmen stehen in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md). Diese Spec beschreibt Modell, Download, Bedienung, Laufzeit-Alternativen und Einstiegspunkte; implementiert ist nichts.

## Ziel

Ein lokales Transkriptionsmodell aus der NVIDIA-Parakeet-Familie wird ein weiteres Modell neben Windows SAPI und Web Speech: Live-Transkription und Datei- bzw. Aufnahmetranskription ohne Azure-Zugangsdaten und ohne Netzwerk zur Laufzeit. Das Modell liegt **nicht** im Portable-ZIP, sondern wird einmalig und ausdruecklich vom Nutzer heruntergeladen. Kein automatischer Download, kein stiller Fallback auf ein anderes Modell.

**Live ist nicht mit jedem Modell der Familie moeglich.** Parakeet TDT v3 ist ein Offline-Modell; echtes Streaming gibt es nur bei den Unified- und Nemotron-Varianten.

**Entschieden am 12.12.2026:** `nemotron-labs-unified-asr-0.6b` (Q8_0, GGUF) mit `transcribe-cpp` 0.6.0 in einem eigenen Worker-Prozess; siehe [T-541](./T-541-stt-worker-transcribe-cpp-prozess.md) und [Messbericht](../context/parakeet-streaming-report.md). Parakeet TDT v3 bleibt die genauere Offline-Alternative.

## Modelle (Stand 11.12.2026, live geprueft)

| Modell | Sprachen | Lizenz | Groesse | Streaming | Deutsch-WER (FLEURS) |
|---|---|---|---|---|---|
| `nvidia/parakeet-tdt-0.6b-v3` | 25 europaeische, automatisch erkannt | CC-BY-4.0 | GGUF Q8_0 740 MB, ONNX int8 rund 670 MB | nein, offline | 5,04 Prozent (Model Card) |
| `nvidia/nemotron-labs-unified-asr-0.6b` | 25 europaeische, Sprache waehlbar oder automatisch | OpenMDW-1.1 | GGUF Q8_0 740 MB | ja, buffered, Lookahead 160 ms bis 2,08 s | 5,32 Prozent (Q8_0) |
| `nvidia/nemotron-3.5-asr-streaming-0.6b` | 32 Locales, darunter de-DE | OpenMDW-1.1 | GGUF Q8_0 751 MB, sherpa int8 rund 630 MB | ja, cache-aware, Chunk 1120 ms | 10,33 Prozent (Q8_0) |
| `nvidia/parakeet-unified-en-0.6b` | Englisch | NVIDIA Open Model License | GGUF Q8_0 731 MB | ja, buffered | nur Englisch |
| `nvidia/multitalker-parakeet-streaming-0.6b-v1` | Englisch | NVIDIA Open Model License | GGUF Q8_0 873 MB | ja, cache-aware, mit Diarization | nur Englisch |

Gemeinsam: FastConformer-Encoder, 16 kHz mono, Interpunktion und Grossschreibung, keine Uebersetzung. Die Modelle melden nicht, welche Sprache sie gehoert haben. `parakeet-tdt-0.6b-v3` liefert im NeMo-Pfad Wort-, Segment- und Zeichen-Timestamps, im ONNX- und GGUF-Pfad nur Token-Timestamps.

Nicht Teil dieser Spec: `parakeet-tdt-0.6b-v2` (nur Englisch), `moondream/parakeet-ultra` und `parakeet-primeline` (bessere v3-Ableitungen), `parakeet_realtime_eou_120m-v1` und die LiteRT-Variante von v3 (keine Windows-Laufzeit mit Streaming nachgewiesen).

## Laufzeit-Alternativen (11.12.2026)

| Laufzeit | Sprache | Lizenz | Parakeet v3 | Echtes Streaming | Windows x64 |
|---|---|---|---|---|---|
| `transcribe-cpp` 0.6.0 (Rust-Bindings fuer transcribe.cpp auf ggml, GGUF) | Rust | MIT | ja, offline | ja: `Stream`, `StreamText` mit committed und tentative, `ParakeetBufferedStreamOptions`, `ParakeetStreamOptions`, VAD- und Diarization-Sessions | ja, CPU, Vulkan, CUDA |
| transcribe.cpp als C-Bibliothek | C, per P/Invoke aus C# | MIT | ja, offline | ja: `transcribe_stream_begin`, `feed`, `finalize`, `reset`, `get_text` | ja |
| `org.k2fsa.sherpa.onnx` 2.0.4 (NuGet, ONNX) | C# | Apache-2.0 | ja, offline | ja ueber `OnlineRecognizer`, aber nur fuer Nemotron- und Unified-Streaming-Exporte | ja, `runtime.win-x64` |
| `parakeet-rs` 0.5.0 | Rust | MIT oder Apache-2.0 | ja, offline | ja fuer EOU, Nemotron und Unified | nicht explizit geprueft |

`sherpa-onnx` hat fuer Parakeet TDT v3 **kein** Streaming (Issue 2918). Die Streaming-Exporte von Nemotron unterstuetzen dort bisher nur `greedy_search`.

## Referenz: Handy (cjpais/Handy)

Handy ist eine MIT-lizenzierte Tauri-2-Anwendung in Rust (Version 0.10.3, Windows unterstuetzt) und die einzige gepruefte Anwendung, die dieselbe Modellfamilie produktiv mit Live-Streaming betreibt.

- **Laufzeit:** alle Modelle laufen ueber `transcribe-cpp` 0.6.0 mit GGUF-Modellen aus `handy-computer/*-gguf`. Windows x64 linkt `dynamic-backends` und `vulkan`.
- **Live-Strategie:** `policy.rs` waehlt pro Modell: kann es streamen, geht PCM direkt in den Stream; sonst VAD-Chunking waehrend der Aufnahme; sonst Batch nach dem Stop. Parakeet TDT v3 ist im Katalog als **nicht** streaming-faehig markiert, `parakeet-unified-en-0.6b` und `nemotron-3.5-asr-streaming-0.6b` schon.
- **Streaming-Protokoll:** `StreamBegin`, `Feed`, `Finalize`, `StreamReset`; die UI bekommt `StreamTextEvent` mit stabilem Prefix und fluechtigem Suffix.
- **Audio:** Mikrofon ueber `handy-recorder` 0.1.2, VAD wahlweise Silero oder Earshot, Chunking schneidet an Pausen.
- **Download:** `catalog.json` pinnt Repository und Revision und fuehrt je Datei Name, Groesse und SHA256; geladen wird ueber einen `hf-hub`-Fork mit abbrechbaren, fortsetzbaren Downloads und `.partial`-Dateien; Mirror-Downloads werden gegen die SHA256 geprueft. Modellordner ist `%APPDATA%\com.pais.handy\models`.

## Download bei Bedarf

Das Vorgehen folgt dem Handy-Katalog und bleibt unabhaengig von der gewaehlten Laufzeit:

- **Quelle:** Hugging Face, Repository und Revision gepinnt. Fuer GGUF `handy-computer/<modell>-gguf`, fuer sherpa-onnx `csukuangfj/...` beziehungsweise `csukuangfj2/...`.
- **Metadaten:** Dateiname, Groesse und SHA256 aus der Hub-API `https://huggingface.co/api/models/<repo>/tree/<revision>?recursive=true`; die LFS-OID ist der SHA256 der Datei.
- **Mechanik:** anonym ladbar, `Accept-Ranges: bytes`, also Resume und Range-Requests. Jede Datei wird als `<name>.part` geladen, nach SHA256-Pruefung umbenannt und erst dann freigeschaltet. Pruefsummenfehler verwerfen die Datei; ein abgebrochener Lauf laesst sich fortsetzen.
- **Manifest:** `manifest.json` im Modellordner mit Repository, Revision, Dateiliste, Groessen, SHA256 und Lizenzangabe.
- **Proxy:** der Proxy aus `azure.proxy` gilt wie fuer die HTTPS-Diagnose ([T-306](./T-306-proxy-aware-azure-transport.md)).
- **Kein stiller Fallback:** fehlt das Modell oder ist es unvollstaendig, blockiert der Start mit einer klaren Meldung. **Entfernen** loescht den Modellordner samt Manifest. Nach dem Download ist kein Netzwerkzugriff mehr noetig.
- **Lizenz und Attribution:** CC-BY-4.0 verlangt Namensnennung, OpenMDW-1.1 und die NVIDIA Open Model License haben eigene Bedingungen. Der Modellordner enthaelt den Lizenztext; About-Dialog und README nennen Modell, Urheber, Lizenz und Laufzeit.

## Live-Betrieb

- **Mit Streaming-Modell:** PCM geht laufend in den Stream, die UI zeigt stabilen Text plus fluechtigen Suffix. Chunk-Geometrie und Lookahead sind Konfiguration, nicht Architektur.
- **Mit Parakeet TDT v3 (offline):** VAD segmentiert den Strom in Sprachinseln, jede Insel geht als Offline-Clip an den Recognizer. Getrennt wird an **Sprechpausen** in Inseln von etwa 15 bis 20 Sekunden, nie in festen Fenstern. Der Stresstest des sherpa-Exporters (184,6 s Clip, 0,2 s Pausen): am Stueck dekodiert 66,50 Prozent WER und rund 1.645 MB RSS ueber dem Grundbedarf, in 15-Sekunden-Chunks 14,91 Prozent WER und rund 142 MB.
- Mic und Loopback laufen wie bei Windows SAPI als getrennte Mono-Streams; kein Roh-Audio ueber IPC.
- Sprache wird automatisch erkannt oder pro Aufruf gesetzt; ein Sprachwaehler entfaellt, solange das Modell keine Sprache meldet.
- Pause und Resume verwerfen alte Puffer und behalten die Sitzungs-ID, wie bei SAPI.
- Auto-Start ist nur moeglich, wenn das Modell vollstaendig vorhanden ist; sonst endet der Start mit einer Meldung.

## Datei- und Aufnahmebetrieb

Wie in [T-525](./T-525-batch-transkription-und-lokale-aufnahme.md): eine oder zwei WAV-Spuren (16 kHz, PCM16, mono), Zuordnung Mic und Speaker, gemeinsame Zeitachse. Das Modell liest die WAV lokal, laedt nichts hoch und wird wie im Live-Betrieb segmentiert. Die Dateioptionen **Sprechererkennung** und **Auto-detect** sind deaktiviert; die Sprache erkennt das Modell selbst.

## Einstiegspunkte im Code

- `src/shared/config-contract.ts`: `RecognitionProvider` um den neuen Wert erweitern, `normalizeUserSettings` anpassen; `FileTranscriptionSettings.model` schliesst das Modell ein, weil es ein Dateimodell ist.
- `src/shared/speech-models.ts`: Eintrag in `LIVE_MODELS` und `BATCH_MODELS`; `language: 'automatic'`, `diarization: false`, `speakerLoopback: true`, `selectDevices: true`, `autoStart: true`, `pause: true`, `test: 'native'`.
- `src-tauri/src/settings.rs`: neue Variante in `RecognitionProvider`, `parse_provider`, `supports_batch`.
- `src-tauri/src/commands.rs`: `recording_options` (Modellordner statt Azure-Feldern), Modellstatus, Download starten, fortsetzen, abbrechen, entfernen.
- `src-tauri/src/batch.rs` und `src-tauri/src/sidecar.rs`: Provider-Argument und Modellordner an den Sidecar.
- `sidecar/Program.cs`, `sidecar/BatchTranscription.cs`: `--recognition-provider` und `--model-dir`; neue Dateien fuer Recognizer, VAD-Segmentierung und Modellpruefung neben `sidecar/WindowsSapi.cs`.
- `src/renderer/src/components/LiveModelPanel.tsx`, `BatchAudioPanel.tsx`, `AboutDialog.tsx`, `use-app-state.ts`: Modellauswahl, Download-Fortschritt, Attribution.

## Grenzen

- Das Modell ist nicht Teil des Portable-ZIP; die ZIP-Groesse aendert sich nicht.
- Angeboten wird genau eine quantisierte Variante des gewaehlten Modells. Keine fp32-, Original- oder Mehr-Quant-Auswahl.
- Keine Sprechererkennung, kein Sprachwaehler, keine Sprachausgabe, kein GPU-Zwang.
- Kein echtes Streaming mit Parakeet TDT v3. Streaming gibt es nur mit den Unified- und Nemotron-Varianten.
- Keine weiteren Modelle in dieser Spec.

## Done When
- [x] Modell und Laufzeit gewaehlt: `nemotron-labs-unified-asr-0.6b` (Q8_0, GGUF) mit `transcribe-cpp` 0.6.0. Beleg: Nutzerentscheidung vom 12.12.2026, Spike in `stt-worker/src/main.rs`, [Messbericht](../context/parakeet-streaming-report.md).
- [x] Ort der Inferenz festgelegt: eigener Worker-Prozess `MeetingNotes.Stt.exe`, der Tauri-Main linkt die Engine nicht. Beleg: [T-541](./T-541-stt-worker-transcribe-cpp-prozess.md).
- [x] Interim-Texte werden angeboten; der Worker liefert `committed` pro Chunk, `tentative` blieb im Spike leer. Beleg: Spike-Lauf am 12.12.2026, siehe [Messbericht](../context/parakeet-streaming-report.md).
- [ ] Zwei Audioquellen gleichzeitig im Live-Betrieb: Strategie festgelegt. - **offen**: zwei parallele Worker erreichen auf dem Zielrechner nur 0,55x bis 0,74x Echtzeit; moeglich sind groessere Geometrie, Zurueckstellen der zweiten Quelle oder Transkription nach dem Stop.
- [ ] Lizenz der gewaehlten Modelle geprueft: OpenMDW-1.1 und NVIDIA Open Model License neben CC-BY-4.0. - **offen**: juristische Pruefung, keine Messung und keine Rechtsberatung.
- [ ] Zielordner des Modells festgelegt: neben der EXE im Portable-Sinne oder unter `%LOCALAPPDATA%`. - **offen**: Nutzerentscheidung; AppData ist bei Schreibrechten robuster, der Portable-Ordner macht Entfernen und Weitergabe einfacher.
- [ ] Protokollversion zwischen App und Sidecar fuer den neuen Provider festgelegt. - **offen**: [T-201](./T-201-json-lines-protokoll-tauri-zu-sidecar.md) verlangt exakt 2.0.0; entweder bleibt es dabei oder die Version wird bewusst erhoeht.
- [ ] Sprechererkennung bleibt fuer das Modell deaktiviert. - **offen**: die Parakeet-Varianten trennen keine Sprecher; die naheliegenden Sortformer-Modelle sind teils nicht-kommerziell lizenziert (CC-BY-NC-4.0), das ist eine Lizenzfrage und keine Messfrage.

## Verifikation

- `npm run docs:specs` und `npm run check:specs` nach dem Schreiben dieser Spec.
- Alle Laufzeit-, Qualitaets- und Clean-Machine-Nachweise stehen in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md).

## Quellen (11.12.2026)
- NVIDIA: [parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), [nemotron-labs-unified-asr-0.6b](https://huggingface.co/nvidia/nemotron-labs-unified-asr-0.6b), [nemotron-3.5-asr-streaming-0.6b](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b), [Technischer Bericht Parakeet](https://arxiv.org/abs/2509.14128).
- transcribe.cpp: [Repository](https://github.com/handy-computer/transcribe.cpp), [Parakeet-Familie](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/parakeet.md), [nemotron-labs-unified](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/nemotron-labs-unified-asr-0.6b.md), [nemotron-3.5](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/nemotron-3.5-asr-streaming-0.6b.md), Crate [transcribe-cpp](https://crates.io/crates/transcribe-cpp), [API](https://docs.rs/transcribe-cpp/latest/transcribe_cpp/).
- Handy: [Repository](https://github.com/cjpais/Handy), `src-tauri/Cargo.toml`, `src-tauri/src/managers/transcription/live.rs`, `policy.rs`, `chunked.rs`, `src-tauri/src/engine_supervisor/protocol.rs`, `src-tauri/src/managers/model.rs`, `src-tauri/src/catalog/`.
- sherpa-onnx: [int8-Export v3 mit Evaluation und Limitations](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8), [Offline-Transducer-Modelle](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html), [Nemotron-Streaming](https://k2-fsa.github.io/sherpa/onnx/nemo/nemotron-streaming.html), [Issue 2918](https://github.com/k2-fsa/sherpa-onnx/issues/2918), [NuGet](https://www.nuget.org/packages/org.k2fsa.sherpa.onnx).
- Lizenzen: [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en), OpenMDW-1.1 und NVIDIA Open Model License laut den Model Cards.
