# T-531: Sprecherauswahl und Sprecherlabel nur mit Information

## Kontext
Status: umgesetzt
Prioritaet: low
Abhaengigkeiten: T-507, T-525, T-530

Jede Zeile des Transkripts traegt links ein Sprecherlabel: den erkannten
Sprecher ("Guest-1") oder, solange kein Sprecher erkannt wurde, den Namen der
Audioquelle ("Mic", "Speaker Loopback"). Die Sprecherauswahl in der zweiten
Toolbar oeffnet die Zuordnung der Sprecher zu Anzeigenamen.

Ohne Sprechererkennung und mit genau einer aktiven Audioquelle trägt beides
keine Information: Jede Zeile zeigt denselben Quellnamen, und die Zuordnung
hat nichts zuzuordnen. Der Knopf "Speakers" bleibt dann deaktiviert, das
Label wird ausgeblendet und die Spaltenueberschrift heisst nur noch "TIME".

**Ziel:** Die Oberflaeche zeigt nur, was Information traegt - ohne neue
Einstellung, ohne Verhalten im Hintergrund.

**Abgrenzung:** Die Erkennung selbst aendert sich nicht. Erkannte Sprecher
bleiben benennbar, auch wenn die Sprechererkennung im laufenden Gespraech
abgeschaltet wird.

## Anforderungen
- [x] **Bedingung**: Das Sprecherlabel und die Sprecherauswahl werden nur dann ausgeblendet bzw. deaktiviert, wenn die Sprechererkennung inaktiv ist **und** genau eine Audioquelle aktiv ist. - **Beleg:** `speakerLabelsVisible` in `src/renderer/src/speaker-utils.ts`; die Regeln stehen an einer Stelle und werden von `App.tsx` fuer Label und Auswahl benutzt.
- [x] **Sprechererkennung inaktiv**: Live zaehlt die wirksame Einstellung (Modell kann Sprechererkennung, Nutzer hat sie eingeschaltet). Im Batch-Modus gilt die Datei-Option; Windows SAPI kann keine Sprecher trennen. - **Beleg:** `src/renderer/src/App.tsx` berechnet `diarizationEnabled` aus `savedFeatures`, `settings.diarization` bzw. `fileDefaults`.
- [x] **Label ausgeblendet**: Die Zeilen zeigen kein Sprecherlabel mehr, die Spaltenueberschrift lautet "TIME" statt "TIME / SPEAKER". Die Zeit und der Text bleiben unveraendert. - **Beleg:** `src/renderer/src/components/TranscriptPanel.tsx` mit der Prop `showSpeakerLabels`.
- [x] **Auswahl deaktiviert**: Der Knopf "Speakers" in der zweiten Toolbar ist deaktiviert und nennt im Tooltip den Grund ("Speaker mapping needs speaker recognition or a second audio source"). - **Beleg:** `src/renderer/src/components/HeroStatusCard.tsx` mit `speakersDisabledReason`; `App.tsx` setzt `canShowSpeakers`.
- [x] **Sicherheitsnetz**: Enthaelt das Transkript bereits erkannte Sprecher, bleiben Label und Auswahl sichtbar - auch wenn die Einstellung inzwischen geaendert wurde. - **Beleg:** `speakerLabelsVisible` gibt bei `identifiedSpeakers > 0` immer `true` zurueck.
- [x] **Zwei Quellen bleiben sichtbar**: Mit Mikrofon **und** Speaker-Loopback bleibt das Label sichtbar, weil die Quelle dann die Zeile unterscheidet; die Sprecherauswahl bleibt bedienbar. - **Beleg:** `speakerLabelsVisible` gibt bei `activeSources > 1` `true` zurueck.
- [x] **Tests**: Drei UI-Tests decken die Faelle ab - ohne Sprechererkennung mit einer Quelle, ohne Sprechererkennung mit zwei Quellen, mit Sprechererkennung und einer Quelle. - **Beleg:** `tests/startup-ui.test.mjs` mit den Tests "without speaker recognition and a single source the speaker label is hidden and the speaker selection is disabled", "the speaker label stays with two sources even without speaker recognition" und "the speaker label stays with speaker recognition even with a single source"; `npm run test:unit` mit 151 Tests.

## Approach
- **Eine Regel, eine Stelle**: Die Entscheidung faellt in `speakerLabelsVisible` und wird einmal in `App.tsx` berechnet. Label und Auswahl bekommen denselben Wert - sie koennen nicht auseinanderlaufen.
- **Sichtbarkeit statt Speicher**: Es wird nichts gespeichert und nichts zurueckgesetzt. Das Ausblenden passiert nur im Renderer, an genau der Stelle, die das Label zeichnet.
- **Der Tooltip sagt den Grund**: Ein deaktivierter Knopf ohne Erklaerung ist eine Sackgasse. Der Grund steht als Tooltip am Knopf, der zuständige Text bleibt "Speaker mapping show", damit die Bedienung (und die Tastatur) gleich bleibt.
- **Sicherheitsnetz statt Datenverlust**: Schaltet der Nutzer die Sprechererkennung waehrend der Sitzung ab, bleiben bereits erkannte Sprecher benennbar. Sonst waere eine laufende Sitzung von einem Schalter abhaengig.

## Grenzen
- Das Label wird nicht entfernt, sondern nur ausgeblendet. Im Transkript-Export (Markdown) bleibt der Sprecher stehen, damit der Export unabhaengig von der Ansicht vollstaendig bleibt.
- Die Regel gilt fuer die Ansicht der laufenden Sitzung. Ein altes Transkript aus einer frueheren Sitzung zeigt weiterhin seine Labels, weil die Sprecherzuordnung an die Sitzung gebunden ist (T-507).
- Im Batch-Modus zaehlt die Datei-Option "Speaker recognition", nicht die Live-Einstellung. Ein Batch-Transkript mit Sprechererkennung zeigt seine Sprecher.

## Verifikation
- `npm run test:unit` - 151 Node- und UI-Tests, davon drei neue Faelle
- `npm run typecheck` - ohne Fehler
- `npm run lint` (Biome) - ohne Befund
- `npm run check:specs` - Spec-Konsistenz OK
- GitHub-Actions-Lauf mit gruenen Jobs TypeScript, Rust, C#-Build und C#-Sidecar-Validierung

Nachschlag vom 01.12.2026: `npm run typecheck`, `npm run lint` (Biome) und `npm run check:specs` sind gruen, `npm run test:unit` mit 151 Tests.
