# T-540: Parakeet-Familie - Machbarkeit, Messung und Abnahme

## Kontext
Status: geplant (10 Punkte offen)
Prioritaet: mittel
Datum: 11.12.2026, ergaenzt 11.12.2026 (Streaming-Kandidaten)
Abhaengigkeiten: [T-539: Parakeet-Familie als lokales STT-Modell](./T-539-parakeet-v3-lokales-stt-modell.md), [T-500: Qualitaetssicherung](./T-500-qualitaetssicherung-und-akzeptanztests.md), [T-502: Latenzmessung](./T-502-latency-messung.md), [T-510: Clean Machine](./T-510-clean-machine-deployment-windows-11.md), [T-512: Single-File-Sidecar](./T-512-sidecar-targetframeworks-und-single-file.md)

Diese Spec sammelt die Nachweise, die nur auf echter Hardware und mit echten Meeting-Aufnahmen entstehen koennen. Sie ersetzt keine Unit-Tests: kein Renderer-Screenshot und kein C#-Validierungslauf gilt als Abnahme. Die Messungen entscheiden ueber die offenen Punkte in [T-539](./T-539-parakeet-v3-lokales-stt-modell.md).

## Ausgangslage (11.12.2026, live geprueft)

- **Parakeet TDT v3 streamt nicht:** sherpa-onnx behandelt es als Offline-Transducer; transcribe.cpp fuehrt es ebenfalls als offline mit Token-Timestamps. Live geht nur VAD-Chunking. Quellen: [Issue 2918](https://github.com/k2-fsa/sherpa-onnx/issues/2918), [Parakeet-Doku](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/parakeet.md).
- **Streaming-Kandidaten:** `nemotron-labs-unified-asr-0.6b` (buffered, Lookahead 160 ms bis 2,08 s, FLEURS de 5,32 Prozent) und `nemotron-3.5-asr-streaming-0.6b` (cache-aware, Chunk 1120 ms, FLEURS de 10,33 Prozent). Quelle: [transcribe.cpp Modell-Dokumente](https://github.com/handy-computer/transcribe.cpp/tree/main/docs/models).
- **Rechenzeit als Richtwert:** nemotron-labs-unified erreicht auf einem Ryzen 7 4750U etwa 1,5-fache Echtzeit bei der Geometrie (70, 7, 7) und 2,5-fache bei (70, 13, 13). Das ist kein Wert fuer unsere Zielhardware.
- **Chunking ist Pflicht, wenn offline dekodiert wird:** Der sherpa-Exporteur empfiehlt Teilung an Sprechpausen in 15- bis 20-Sekunden-Chunks. Stresstest mit 184,6 s Clip: am Stueck 66,50 Prozent WER und rund 1.645 MB RSS zusaetzlich, in 15-Sekunden-Chunks 14,91 Prozent WER und rund 142 MB. Quelle: [int8-Export, Abschnitt Limitations](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8).
- **Referenzwerte v3:** Open-ASR-Durchschnitt 6,34 Prozent WER; Deutsch FLEURS 5,04 Prozent, CoVoST2 4,84 Prozent. Die sherpa-Eigenmessung (300 Clips je Sprache) meldet fuer int8 Deutsch 6,84 Prozent, Englisch 11,16 Prozent; v2 erreicht auf Englisch 6,48 Prozent, Parakeet Ultra auf Deutsch 5,20 Prozent.
- **Speicher:** die Model Card nennt mindestens 2 GB RAM fuer das Laden.
- **Frontend-Risiko:** Sehr leise Eingaben lieferten mit dem bisherigen sherpa-onnx-Frontend ein leeres Transkript; [PR 4024](https://github.com/k2-fsa/sherpa-onnx/pull/4024) gleicht das Frontend an NeMo an.
- **Zeitstempel:** Im ONNX- und GGUF-Pfad gibt es Token-Timestamps; Wortgrenzen muessen abgeleitet werden.

## Messstand 12.12.2026

Der erste Spike des Worker-Crates ist gelaufen; die Zahlen stehen in `context/parakeet-streaming-report.md` (lokal, nicht im Repo). Auf dem Zielrechner (Intel N97, 4 Kerne) traegt ein einzelner Stream mit der Geometrie 2800/2080/2080 ms 1,20x bis 1,40x Echtzeit, der erste Text erscheint nach 4.160 ms. Offline liegt der Faktor bei 2,05x bis 4,02x. Zwei parallele Worker kommen auf 0,55x bis 0,74x. Die Checkboxen unten bleiben offen, weil sie echte Meetings, WASAPI-Capture und eine Clean Machine verlangen.

**Ergaenzung 12.12.2026 (Protokoll-Worker, `temp/spike/geometry.mjs`):** Die Geometrien des Trainingsmenus tragen auf dem N97 nicht (5600/1040/1040 ms: 0,64x, 5600/560/560 ms: 0,40x). Der Durchsatz haengt vor allem an `chunk_ms`: 2800/4160/2080 ms erreicht 1,70x bis 1,99x auf `jfk.wav`, `german.wav` und `whole-earth.wav` und liefert die Zeichensetzung des Offline-Ergebnisses; 2800/2080/2080 ms kommt auf `german.wav` nur auf 0,98x. Der erste Text erscheint bei 2800/4160/2080 ms nach rund 6,3 s statt 4,2 s. Die Messung fuettert die Datei ohne Echtzeit-Taktung, der Faktor ist also eine Obergrenze der Rechenzeit.

## Messverfahren

1. Referenzmaterial: vorhandene Meeting-WAVs aus dem Zielordner (16 kHz, PCM16, mono, Mic und Speaker getrennt) sowie ein 30-Minuten-Lauf mit echter Meeting-App.
2. Je Messung protokollieren: Windows-Build, CPU, RAM, Laufzeit und Version, Modell und Revision, Chunk-Geometrie, Thread-Anzahl.
3. WER gegen eine manuelle Referenztranskription, nicht gegen ein anderes Modell; Segmentzeiten gegen die Audiospur pruefen.
4. Messwerte in `context/` ablegen und in dieser Spec verlinken, statt sie hier zu duplizieren.

## Done When
- [ ] Gewaehlte Laufzeit laeuft im getrimmten, komprimierten Single-File-Sidecar oder im Tauri-Main: Modell laedt, Erkennung liefert Text, keine Trimming-Warnung, keine fehlende native DLL. - **offen**: erfordert Publish und Lauf auf dem Zielrechner, und die Laufzeit ist noch nicht gewaehlt.
- [ ] RTF, CPU und RAM im Live-Betrieb ueber mindestens 30 Minuten parallel zur WASAPI-Aufnahme mit Mic und Loopback gemessen. - **offen**: echte Audio-Endpunkte und ein reales Meeting erforderlich.
- [ ] Streaming-Latenz und Chunk-Geometrie gemessen: Lookahead, Zeit bis zum ersten Text, Rueckstau bei schnellem Sprechen. - **offen**: die Richtwerte stammen von fremder Hardware und sind nicht unsere Zielumgebung.
- [ ] Deutsch-WER der Kandidaten auf eigenen Meeting-Aufnahmen verglichen: nemotron-labs-unified, nemotron-3.5 und Parakeet TDT v3. - **offen**: FLEURS-Werte sind Laborwerte und sagen wenig ueber Meetings mit Ueberlappung und Fachbegriffen.
- [ ] Chunking an Sprechpausen fuer den Offline-Pfad bewertet: WER, Wortgrenzen an Chunk-Naehten, abgebrochene Saetze, Wiederholungen. - **offen**: die 15- bis 20-Sekunden-Empfehlung stammt aus einem synthetischen Stresstest.
- [ ] Interim-Texte und Commit-Verhalten im Streaming bewertet: Textstabilitaet, Korrekturen, Flackern, Kosten bei langen Inseln. - **offen**: entscheidet ueber den offenen Punkt in [T-539](./T-539-parakeet-v3-lokales-stt-modell.md).
- [ ] Verhalten bei leisen Eingaben geprueft und festgestellt, ob der Frontend-Abgleich aus PR 4024 in der gepinnten Version enthalten ist. - **offen**: sonst ist eine Gain-Normalisierung vor dem Modell noetig.
- [ ] Verhalten bei deutsch-englisch gemischten Meetings dokumentiert. - **offen**: die Sprache wird automatisch erkannt oder pro Aufruf gesetzt; ein erzwungenes Umschalten ist nicht Teil des Modells.
- [ ] Wort- und Segmentzeiten aus Token-Timestamps abgeleitet und gegen die Audiospur geprueft, damit Transkriptuhr und Markdown-Export stimmen. - **offen**: nur Token-Timestamps verfuegbar, Qualitaet ungemessen.
- [ ] Clean-Machine-Nachweis: Download mit Resume und Pruefsumme, Offline-Betrieb ohne Netz, Entfernen des Modells, kein Azure-Konto und kein Key. - **offen**: erfordert ein frisches Windows 11 mit WebView2.

## Grenzen

- Kein Nachweis durch Unit-Tests, C#-Validierung oder Renderer-Screenshots.
- Diese Spec trifft keine Entscheidung ueber Modell, Laufzeit, Download-Zielordner, Protokollversion oder Interim-Texte; das steht in [T-539](./T-539-parakeet-v3-lokales-stt-modell.md).
- GPU-Messungen sind nicht Teil des Auftrags; CPU ist der Lieferpfad.

## Verifikation

- `npm run docs:specs` und `npm run check:specs` nach Aenderungen an dieser Spec.
- Messprotokolle als Datei unter `context/` ablegen und hier verlinken.

## Quellen (11.12.2026)
- NVIDIA: [parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), [nemotron-labs-unified-asr-0.6b](https://huggingface.co/nvidia/nemotron-labs-unified-asr-0.6b), [nemotron-3.5-asr-streaming-0.6b](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b).
- transcribe.cpp: [Parakeet-Familie](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/parakeet.md), [nemotron-labs-unified](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/nemotron-labs-unified-asr-0.6b.md), [nemotron-3.5](https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/nemotron-3.5-asr-streaming-0.6b.md).
- sherpa-onnx: [int8-Export mit Evaluation und Limitations](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8), [Offline-Transducer-Modelle](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html), [Issue 2918](https://github.com/k2-fsa/sherpa-onnx/issues/2918), [PR 4024](https://github.com/k2-fsa/sherpa-onnx/pull/4024).
