# T-540: Parakeet V3 - Machbarkeit, Messung und Abnahme

## Kontext
Status: geplant (9 Punkte offen)
Prioritaet: mittel
Datum: 11.12.2026
Abhaengigkeiten: [T-539: Parakeet V3 als lokales STT-Modell](./T-539-parakeet-v3-lokales-stt-modell.md), [T-500: Qualitaetssicherung](./T-500-qualitaetssicherung-und-akzeptanztests.md), [T-502: Latenzmessung](./T-502-latency-messung.md), [T-510: Clean Machine](./T-510-clean-machine-deployment-windows-11.md), [T-512: Single-File-Sidecar](./T-512-sidecar-targetframeworks-und-single-file.md)

Diese Spec sammelt die Nachweise, die nur auf echter Hardware und mit echten Meeting-Aufnahmen entstehen koennen. Sie ersetzt keine Unit-Tests: kein Renderer-Screenshot und kein C#-Validierungslauf gilt als Abnahme.

## Ausgangslage (11.12.2026, live geprueft)

- **Kein echtes Streaming:** sherpa-onnx behandelt Parakeet v3 als Offline-Transducer; nur simuliertes Streaming ueber VAD-Segmente ist moeglich. Quelle: [Issue 2918](https://github.com/k2-fsa/sherpa-onnx/issues/2918).
- **Chunking ist Pflicht:** Der Exporteur empfiehlt Teilung an Sprechpausen in 15- bis 20-Sekunden-Chunks. Stresstest mit 184,6 s Clip: am Stueck 66,50 Prozent WER und rund 1.645 MB RSS zusaetzlich, in 15-Sekunden-Chunks 14,91 Prozent WER und rund 142 MB. Quelle: [int8-Export, Abschnitt Limitations](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8).
- **Referenzwerte:** Open-ASR-Durchschnitt 6,34 Prozent WER; Deutsch FLEURS 5,04 Prozent, CoVoST2 4,84 Prozent. Die sherpa-Eigenmessung (300 Clips je Sprache) meldet fuer int8 Deutsch 6,84 Prozent, Englisch 11,16 Prozent; v2 erreicht auf Englisch 6,48 Prozent, Parakeet Ultra auf Deutsch 5,20 Prozent.
- **Laufzeit:** RTF 0,325 bei zwei Threads im Doku-Beispiel, Hardware nicht angegeben; Model Card nennt mindestens 2 GB RAM.
- **Frontend-Risiko:** Sehr leise Eingaben lieferten mit dem bisherigen sherpa-onnx-Frontend ein leeres Transkript; [PR 4024](https://github.com/k2-fsa/sherpa-onnx/pull/4024) gleicht das Frontend an NeMo an.
- **Zeitstempel:** Im ONNX-Pfad gibt es Token-Timestamps; das Wort-Feld ist leer, Wortgrenzen muessen abgeleitet werden.

## Messverfahren

1. Referenzmaterial: vorhandene Meeting-WAVs aus dem Zielordner (16 kHz, PCM16, mono, Mic und Speaker getrennt) sowie ein 30-Minuten-Lauf mit echter Meeting-App.
2. Je Messung protokollieren: Windows-Build, CPU, RAM, sherpa-onnx-Version, Modellrevision, Chunk-Groesse, Thread-Anzahl.
3. WER gegen eine manuelle Referenztranskription, nicht gegen ein anderes Modell; Segmentzeiten gegen die Audiospur pruefen.
4. Messwerte in `context/` ablegen und in dieser Spec verlinken, statt sie hier zu duplizieren.

## Done When
- [ ] sherpa-onnx laeuft im getrimmten, komprimierten Single-File-Sidecar: Modell laedt, Erkennung liefert Text, keine Trimming-Warnung, keine fehlende native DLL. - **offen**: erfordert Publish und Lauf auf dem Zielrechner.
- [ ] RTF, CPU und RAM im Live-Betrieb ueber mindestens 30 Minuten parallel zur WASAPI-Aufnahme mit Mic und Loopback gemessen. - **offen**: echte Audio-Endpunkte und ein reales Meeting erforderlich.
- [ ] Chunking an Sprechpausen an echten Meetings bewertet: WER, Wortgrenzen an Chunk-Naehten, abgebrochene Saetze, Wiederholungen. - **offen**: die 15- bis 20-Sekunden-Empfehlung stammt aus einem synthetischen Stresstest.
- [ ] Interim-Latenz und maximale Insel-Laenge gemessen, einschliesslich der Kosten des wiederholten Dekodierens. - **offen**: hardwareabhaengig, entscheidet ueber den offenen Punkt in [T-539](./T-539-parakeet-v3-lokales-stt-modell.md).
- [ ] Verhalten bei leisen Eingaben geprueft und festgestellt, ob der Frontend-Abgleich aus PR 4024 in der gepinnten sherpa-onnx-Version enthalten ist. - **offen**: sonst ist eine Gain-Normalisierung vor dem Modell noetig.
- [ ] Verhalten bei deutsch-englisch gemischten Meetings dokumentiert. - **offen**: die Sprache wird automatisch erkannt, eine Zielsprache laesst sich nicht erzwingen.
- [ ] Wort- und Segmentzeiten aus Token-Timestamps abgeleitet und gegen die Audiospur geprueft, damit Transkriptuhr und Markdown-Export stimmen. - **offen**: nur Token-Timestamps verfuegbar, Qualitaet ungemessen.
- [ ] Clean-Machine-Nachweis: Download mit Resume und Pruefsumme, Offline-Betrieb ohne Netz, Entfernen des Modells, kein Azure-Konto und kein Key. - **offen**: erfordert ein frisches Windows 11 mit WebView2.
- [ ] Modellvergleich v3 gegen v2 und Parakeet Ultra mit eigenen Meeting-Aufnahmen entschieden. - **offen**: laut sherpa-Eigenmessung sprachabhaengig; die Empfehlung des Exporters ist keine Messung auf unserem Material.

## Grenzen

- Kein Nachweis durch Unit-Tests, C#-Validierung oder Renderer-Screenshots.
- Diese Spec trifft keine Entscheidung ueber Download-Zielordner, Protokollversion oder Interim-Texte; das steht in [T-539](./T-539-parakeet-v3-lokales-stt-modell.md).
- GPU-Messungen sind nicht Teil des Auftrags; CPU ist der Lieferpfad.

## Verifikation

- `npm run docs:specs` und `npm run check:specs` nach Aenderungen an dieser Spec.
- Messprotokolle als Datei unter `context/` ablegen und hier verlinken.

## Quellen (11.12.2026)
- NVIDIA: [Model Card parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3).
- sherpa-onnx: [int8-Export mit Evaluation und Limitations](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8), [Offline-Transducer-Modelle](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html), [Issue 2918](https://github.com/k2-fsa/sherpa-onnx/issues/2918), [PR 4024](https://github.com/k2-fsa/sherpa-onnx/pull/4024).
