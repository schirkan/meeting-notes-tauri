# T-539: Parakeet V3 als lokales STT-Modell mit Download bei Bedarf

## Kontext
Status: geplant (4 Punkte offen)
Prioritaet: mittel
Datum: 11.12.2026
Abhaengigkeiten: [T-523: Provider-Vertrag](./T-523-native-windows-stt-provider.md), [T-525: Batch und lokale Aufnahme](./T-525-batch-transkription-und-lokale-aufnahme.md), [T-201: JSON-Lines-Protokoll](./T-201-json-lines-protokoll-tauri-zu-sidecar.md), [T-306: Proxy-Transport](./T-306-proxy-aware-azure-transport.md), [T-504: Portable](./T-504-portable-build.md), [T-512: Single-File-Sidecar](./T-512-sidecar-targetframeworks-und-single-file.md)

Messungen und Abnahmen stehen in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md). Diese Spec beschreibt Modell, Download, Bedienung und Einstiegspunkte; implementiert ist nichts.

## Ziel

**Parakeet V3** (`nvidia/parakeet-tdt-0.6b-v3`) wird ein weiteres lokales Transkriptionsmodell neben Windows SAPI und Web Speech: Live-Transkription und Datei- bzw. Aufnahmetranskription ohne Azure-Zugangsdaten und ohne Netzwerk zur Laufzeit. Das Modell liegt **nicht** im Portable-ZIP, sondern wird einmalig und ausdruecklich vom Nutzer heruntergeladen. Kein automatischer Download, kein stiller Fallback auf ein anderes Modell.

## Modell (Stand 11.12.2026, live geprueft)

| Merkmal | Wert |
|---|---|
| Repository | `nvidia/parakeet-tdt-0.6b-v3` |
| Architektur | FastConformer-Encoder mit TDT-Decoder, 600 Mio. Parameter |
| Sprachen | 25 europaeische Sprachen, darunter Deutsch; Sprache wird automatisch erkannt, kein Prompting |
| Lizenz | CC-BY-4.0, kommerziell und nicht-kommerziell nutzbar, Namensnennung Pflicht |
| Zugang | nicht gated, kein Token, anonym ladbar |
| Eingabe | 16 kHz, mono - passt direkt zum vorhandenen PCM16-Capture |
| Ausgabe | Text mit Interpunktion und Grossschreibung; im NeMo-Pfad Wort-, Segment- und Zeichen-Timestamps, im ONNX-Pfad nur Token-Timestamps |
| Laenge | bis 24 Minuten mit voller Attention, bis 3 Stunden mit lokaler Attention |
| Sprechererkennung | keine |
| Sprachausgabe | keine; das Modell transkribiert, meldet aber nicht, welche Sprache es gehoert hat |

Verwandte Modelle sind bewusst nicht Teil dieser Spec: `nvidia/parakeet-tdt-0.6b-v2` (nur Englisch), `moondream/parakeet-ultra`, `nvidia/parakeet_realtime_eou_120m-v1` und `nvidia/nemotron-3.5-asr-streaming-0.6b` (echtes Streaming). Ein Vergleich mit v2 und Ultra gehoert zur Abnahme in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md).

## Download bei Bedarf

**Quelle:** Hugging Face `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` (ONNX-Export des sherpa-onnx-Projekts, CC-BY-4.0, nicht gated). Geprueft am 11.12.2026:

| Datei | Groesse (Bytes) | SHA256 (LFS-OID) |
|---|---|---|
| `encoder.int8.onnx` | 652.282.294 | `1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479` |
| `decoder.int8.onnx` | 11.845.274 | `0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5` |
| `joiner.int8.onnx` | 6.355.277 | `cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98` |
| `tokens.txt` | 93.939 | ohne LFS |

Summe rund 670 MB. Alternativen, die **nicht** angeboten werden: fp32-Export (rund 2,5 GB, `encoder.weights` als externe Datei), Original-`model.safetensors` und `.nemo` (je rund 2,5 GB), GGUF `q8_0` (713.975.456 Bytes, braucht die separate Laufzeit NeMo-Speech.cpp) sowie das GitHub-Release-Asset `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2` (487.211.443 Bytes) - letzteres ohne veroeffentlichte Pruefsumme.

**Mechanik:**
- Datei-URL: `https://huggingface.co/<repo>/resolve/<revision>/<datei>`; anonymer Zugriff liefert HTTP 200, `Accept-Ranges: bytes` und korrekte `Content-Length` - Resume und Range-Requests sind moeglich.
- Dateiliste, Groessen und SHA256 kommen aus der Hub-API `https://huggingface.co/api/models/<repo>/tree/<revision>?recursive=true`; die LFS-OID ist der SHA256 der Datei.
- Die **Revision wird gepinnt** und im Manifest festgehalten. Sonst kann sich der Download unbemerkt aendern; die Community-Exporte sind keine NVIDIA-Artefakte.
- Ablauf: Nutzeraktion, Dateiliste laden, `manifest.json` schreiben, jede Datei als `<name>.part` mit Range-Resume laden, SHA256 pruefen, erst danach umbenennen und das Modell freischalten. Pruefsummenfehler verwerfen die Datei und melden den Fehler; ein abgebrochener Lauf laesst sich fortsetzen.
- Der Proxy aus `azure.proxy` gilt fuer den Download genauso wie fuer die HTTPS-Diagnose ([T-306](./T-306-proxy-aware-azure-transport.md)).
- Fehlt das Modell oder ist es unvollstaendig, blockiert der Start mit einer klaren Meldung. Es wird weder automatisch geladen noch ein anderes Modell gestartet.
- **Entfernen** loescht den Modellordner samt Manifest. Nach dem Download ist kein Netzwerkzugriff mehr noetig.

**Lizenz und Attribution:** CC-BY-4.0 verlangt Namensnennung. Der Modellordner enthaelt den Lizenzvolltext; About-Dialog und README nennen Modell, Urheber NVIDIA, Lizenz CC-BY-4.0 und den ONNX-Export durch das sherpa-onnx-Projekt (Apache-2.0) mit dem Hinweis, dass NVIDIA dieses Paket nicht unterstuetzt.

## Laufzeit

- **sherpa-onnx** als NuGet `org.k2fsa.sherpa.onnx` 2.0.4 mit `org.k2fsa.sherpa.onnx.runtime.win-x64` (Zielframework passt zu `net10.0-windows`). Parakeet v3 laeuft dort als Offline-Transducer (`nemo_transducer`, Encoder, Decoder, Joiner) auf CPU.
- Kein Python, kein GPU-Zwang. Die Model Card nennt mindestens 2 GB RAM fuer das Laden.
- Das Doku-Beispiel meldet RTF 0,325 bei zwei Threads; die Hardware ist dort nicht angegeben. Eigene Messung in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md).
- Die native Laufzeit-DLL muss in den getrimmten, komprimierten Single-File-Sidecar passen ([T-512](./T-512-sidecar-targetframeworks-und-single-file.md)); Nachweis in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md).

## Live-Betrieb

Parakeet v3 ist ein **Offline-Modell**; sherpa-onnx unterstuetzt dafuer kein echtes Streaming (Issue 2918). Live laeuft es deshalb als VAD-gestuetztes simuliertes Streaming:

- Silero-VAD segmentiert den PCM-Strom in Sprachinseln; jede Insel geht als Offline-Clip an den Recognizer und liefert ein finales Segment mit Token-Timestamps.
- Getrennt wird an **Sprechpausen** in Inseln von etwa 15 bis 20 Sekunden, nie in festen Fenstern. Der Stresstest des Exporters (184,6 s Clip, 0,2 s Pausen): am Stueck dekodiert 66,50 Prozent WER und rund 1.645 MB RSS ueber dem Grundbedarf, in 15-Sekunden-Chunks 14,91 Prozent WER und rund 142 MB.
- Mic und Loopback laufen wie bei Windows SAPI als getrennte Mono-Streams; kein Roh-Audio ueber IPC.
- Sprache wird automatisch erkannt, ein Sprachwaehler entfaellt. Sprechererkennung gibt es nicht.
- Pause und Resume verwerfen alte Puffer und behalten die Sitzungs-ID, wie bei SAPI.
- Auto-Start ist nur moeglich, wenn das Modell vollstaendig vorhanden ist; sonst endet der Start mit einer Meldung.

## Datei- und Aufnahmebetrieb

Wie in [T-525](./T-525-batch-transkription-und-lokale-aufnahme.md): eine oder zwei WAV-Spuren (16 kHz, PCM16, mono), Zuordnung Mic und Speaker, gemeinsame Zeitachse. Parakeet liest die WAV lokal, laedt nichts hoch und wird wie im Live-Betrieb an Sprechpausen segmentiert. Die Dateioptionen **Sprechererkennung** und **Auto-detect** sind deaktiviert; die Sprache erkennt das Modell selbst.

## Einstiegspunkte im Code

- `src/shared/config-contract.ts`: `RecognitionProvider` um `parakeet-v3` erweitern, `normalizeUserSettings` anpassen; `FileTranscriptionSettings.model` schliesst Parakeet ein, weil es ein Dateimodell ist.
- `src/shared/speech-models.ts`: Eintrag in `LIVE_MODELS` und `BATCH_MODELS`; `language: 'automatic'`, `diarization: false`, `speakerLoopback: true`, `selectDevices: true`, `autoStart: true`, `pause: true`, `test: 'native'`.
- `src-tauri/src/settings.rs`: `RecognitionProvider::ParakeetV3`, `parse_provider`, `supports_batch`.
- `src-tauri/src/commands.rs`: `recording_options` (Modellordner statt Azure-Feldern), Modellstatus, Download starten, fortsetzen, abbrechen, entfernen.
- `src-tauri/src/batch.rs` und `src-tauri/src/sidecar.rs`: Provider-Argument und Modellordner an den Sidecar.
- `sidecar/Program.cs`, `sidecar/BatchTranscription.cs`: `--recognition-provider parakeet-v3` und `--model-dir`; neue Dateien fuer Recognizer, VAD-Segmentierung und Modellpruefung neben `sidecar/WindowsSapi.cs`.
- `src/renderer/src/components/LiveModelPanel.tsx`, `BatchAudioPanel.tsx`, `AboutDialog.tsx`, `use-app-state.ts`: Modellauswahl, Download-Fortschritt, Attribution.

## Grenzen

- Das Modell ist nicht Teil des Portable-ZIP; die ZIP-Groesse aendert sich nicht.
- Angeboten wird nur die int8-Variante fuer sherpa-onnx. Keine fp32-, GGUF- oder NeMo-Variante.
- Keine Sprechererkennung, kein Sprachwaehler, keine Sprachausgabe, kein GPU-Pfad.
- Kein echtes Streaming und keine Interim-Texte ohne gesonderte Entscheidung.
- Keine weiteren Modelle (v2, Ultra, Streaming-Modelle) in dieser Spec.

## Done When
- [ ] Zielordner des Modells festgelegt: neben der EXE im Portable-Sinne oder unter `%LOCALAPPDATA%`. - **offen**: Nutzerentscheidung; AppData ist bei Schreibrechten robuster, der Portable-Ordner macht Entfernen und Weitergabe einfacher.
- [ ] Protokollversion zwischen App und Sidecar fuer den neuen Provider festgelegt. - **offen**: [T-201](./T-201-json-lines-protokoll-tauri-zu-sidecar.md) verlangt exakt 2.0.0; entweder bleibt es dabei oder die Version wird bewusst erhoeht.
- [ ] Sprechererkennung bleibt fuer Parakeet deaktiviert. - **offen**: Parakeet v3 trennt keine Sprecher; die naheliegenden Sortformer-Modelle sind teils nicht-kommerziell lizenziert (CC-BY-NC-4.0), das ist eine Lizenzfrage und keine Messfrage.
- [ ] Interim-Texte im Live-Betrieb angeboten oder nicht. - **offen**: haengt an der Messung in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md), weil wiederholtes Dekodieren einer Insel mit deren Laenge teurer wird.

## Verifikation

- `npm run docs:specs` und `npm run check:specs` nach dem Schreiben dieser Spec.
- Alle Laufzeit-, Qualitaets- und Clean-Machine-Nachweise stehen in [T-540](./T-540-parakeet-v3-machbarkeit-und-abnahme.md).

## Quellen (11.12.2026)
- NVIDIA: [Model Card parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), [Hub-API](https://huggingface.co/api/models/nvidia/parakeet-tdt-0.6b-v3), [Technischer Bericht](https://arxiv.org/abs/2509.14128).
- sherpa-onnx: [int8-Export mit Evaluation und Limitations](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8), [Offline-Transducer-Modelle](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html), [Issue 2918: kein echtes Streaming](https://github.com/k2-fsa/sherpa-onnx/issues/2918), [NuGet org.k2fsa.sherpa.onnx](https://www.nuget.org/packages/org.k2fsa.sherpa.onnx), [Release-Asset asr-models](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models).
- Lizenz: [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en).
