# T-535: Ladeanzeige bei Dateiauswahl und Transkription

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-525

Der Dateibereich der Startseite zeigte waehrend der Auswahl einer WAV-Datei
und waehrend der Transkription keinen Fortschritt: die Controls waren
blockiert, der Knopf trug lediglich den Text `Transcribing…`. Bei langsamen
Netzwerken oder grossen Dateien ist nicht erkennbar, ob die App arbeitet.

**Ziel:** Beide langlaufenden Schritte der Dateitranskription zeigen eine
Ladeanzeige.

**Abgrenzung:** Die Anzeige ersetzt keine Fehlermeldung und keine
Bestaetigung. Sie aendert den Ablauf nicht.

## Anforderungen
- [x] **Ladeanzeige beim Auswaehlen**: Solange der Dateidialog offen ist, zeigt der Knopf der betroffenen Quelle eine Ladeanzeige mit der Bezeichnung der Quelle ("Loading the microphone WAV"). - **Beleg:** `src/renderer/src/components/BatchAudioPanel.tsx`, `src/renderer/src/components/Spinner.tsx`, `src/renderer/src/use-app-state.ts` (`batchAction`), UI-Test `the file workflow shows a loading animation while a WAV is selected and transcribed`.
- [x] **Ladeanzeige beim Transkribieren**: Waehrend der Transkription zeigt der Hauptknopf eine Ladeanzeige ("Transcribing the selected audio"), zusaetzlich steht ein kurzer Hinweis mit eigener Ladeanzeige in der Aktionszeile. - **Beleg:** `src/renderer/src/components/BatchAudioPanel.tsx`, UI-Test `the file workflow shows a loading animation while a WAV is selected and transcribed`.
- [x] **Eine Quelle zur Zeit**: Die Ladeanzeige benennt die Quelle, die gerade geladen wird; die zweite Quelle bleibt ruhig. - **Beleg:** `src/renderer/src/batch-audio.ts` (`BatchAction`), `src/renderer/src/use-app-state.ts` (`onPickBatchAudio`).
- [x] **Zugänglich**: Die Ladeanzeige traegt eine Screenreader-Bezeichnung (`role="status"` mit `aria-label`). Bewegungsreduktion wird beachtet: statt der Rotation pulsiert die Anzeige. - **Beleg:** `src/renderer/src/components/Spinner.tsx`, `src/renderer/src/styles.css` (`.spinner`, `@keyframes spinner-rotate`, `prefers-reduced-motion`).
- [x] **Kein Flackern**: Die Anzeige aendert die Bedienbarkeit nicht; die Controls bleiben wie vorher blockiert, waehrend die Aktion laeuft. - **Beleg:** `src/renderer/src/App.tsx` (`batchBusy`, `controlsDisabled`), `src/renderer/src/components/BatchAudioPanel.tsx`.

## Approach
- **Eine kleine Komponente**: `Spinner` in `src/renderer/src/components/Spinner.tsx` rendert nur die Anzeige mit Bezeichnung; die Aufrufer bestimmen den Text.
- **Der Zustand nennt die Quelle**: `batchAction` ist jetzt `'pick-mic' | 'pick-speaker' | 'transcribe'` statt `'pick' | 'transcribe'`. Damit weiss der Dateibereich, welche Quelle laedet.
- **Eine CSS-Regel**: Die Animation liegt in `styles.css` neben den uebrigen Komponenten. `prefers-reduced-motion` ersetzt die Rotation durch ein Pulsieren.

## Grenzen
- Die Anzeige meldet keinen Fortschrittsanteil; die Transkription liefert ihr Ergebnis am Ende.
- Die Live-Aufnahme zeigt keine eigene Ladeanzeige; dort meldet der Stop-Knopf den Zustand.
- Die Bezeichnungen der Ladeanzeigen sind englisch, weil die gesamte Oberflaeche englisch ist ([T-516](./T-516-englische-oberflaeche-und-oeffentliche-doku.md)).

## Verifikation
- `npm run test:unit` - 158 Node- und UI-Tests, davon ein neuer Fall ("the file workflow shows a loading animation while a WAV is selected and transcribed")
- `npm run typecheck`, `npm run lint`, `npm run check:specs`
