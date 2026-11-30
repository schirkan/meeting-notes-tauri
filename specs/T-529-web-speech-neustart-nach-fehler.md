# T-529: Web Speech nach einem Fehler neu starten

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-523

Der Web-Speech-Prototyp startete die native Erkennung nach einem **Ende**
neu, nicht aber nach einem **Fehler**: ein `onerror` beendete die Sitzung,
die Aufnahme wurde gestoppt und das Transkript blieb stehen. Ein Netzwerk-
 oder Dienstfehler mitten im Meeting kostete damit die restliche Sitzung.

**Entscheidung:** Erkennungsfehler werden wie ein unerwartetes Ende
behandelt - die Sitzung bleibt, die native Erkennung startet neu. Nur Fehler,
die durch Wiederholen nicht besser werden (Mikrofon verweigert, Dienst nicht
erlaubt, Modell oder Sprache nicht unterstuetzt), beenden die Sitzung sofort.

## Done When
- [x] **Neustart nach Fehler**: Ein Fehler waehrend der Aufnahme startet die native Erkennung neu, ohne die Aufnahme zu beenden. Beleg: `src/renderer/src/web-speech.ts`, `restartAfterFailure()` und `recognition.onerror`; die Sitzung bleibt in Phase `restarting`, der Timer startet die Erkennung nach 1 s neu.
- [x] **Transkript bleibt**: Das laufende Transkript geht nicht verloren; nur die Zwischenzeilen der betroffenen Sitzung werden verworfen. Beleg: `src/renderer/src/use-app-state.ts`, `onRestart` filtert Zwischenzeilen der Session-ID.
- [x] **Sichtbarer Hinweis**: Der Neustart erscheint als Meldung und im Debug-Log. Beleg: `use-app-state.ts`, `showInfo('Web Speech failed. Restarting recognition.')` und `addWebSpeechLog('warn', ...)`.
- [x] **Begrenzte Versuche**: Nach drei Fehlversuchen in Folge endet die Sitzung mit der Fehlermeldung. Beleg: `web-speech.ts`, `maxFailureRestarts = 3` und `failureRestarts`; Test "keeps the recording after failures and gives up after repeated failures".
- [x] **Keine Wiederholung bei Berechtigungsfehlern**: "not-allowed", "service-not-allowed", "audio-capture" und "language-not-supported" beenden die Sitzung ohne Neustart. Beleg: `web-speech.ts`, `isRetryableError()`; Test "does not retry a denied microphone after readiness".
- [x] **Stop bricht auch den Fehler-Neustart ab**: Ein Stop waehrend des Wartens auf den Neustart beendet die Sitzung endgueltig. Beleg: `web-speech.ts`, `stop()` ruft bei Phase `restarting` `abort()` auf und loescht den Neustart-Timer.
- [x] **Test**: Zehn Tests decken die Web-Speech-Sitzung ab, darunter Neustart nach Fehler, Aufgeben nach wiederholten Fehlern und kein Wiederholen bei verweigertem Mikrofon. Beleg: `tests/web-speech.test.mjs`, `node --test tests/web-speech.test.mjs` - 10 Tests gruen.

## Approach
- **Fehler wie ein Ende behandeln, aber getrennt gezaehlt**: Der Pfad fuer
  unerwartete Enden existierte schon (maximal drei schnelle Enden). Fehler
  bekommen ein eigenes Budget, damit ein Dienst, der dauerhaft streikt, nicht
  endlos neu startet.
- **Wartezeit vor dem Neustart**: 1 s nach einem Fehler, 500 ms nach einem
  Ende. Ein Fehler ist meist ein Netzwerk- oder Dienstproblem - da hilft eine
  kurze Pause mehr als ein sofortiger Versuch.
- **Zuruecksetzen nach stabilem Lauschen**: Hat die Erkennung 10 s lang
  gearbeitet, gilt der Fehler als ueberstanden und das Budget beginnt neu.
- **Trennung von Abbruch und Fehler**: `abort()` und `stop()` melden nie
  ueber `onRestart`. Nur ein echter Fehler oder ein unerwartetes Ende fuehrt
  zum Neustart.
- **Kein neuer Mechanismus im Renderer**: Die Wiederholung bleibt in der
  Sitzungsklasse. Der Renderer reagiert nur auf die Meldung.

## Grenzen
- Eine Erkennung, die dauerhaft fehlschlaegt, beendet die Sitzung nach drei
  Versuchen mit einer Fehlermeldung. Das ist Absicht: ein Endlos-Neustart
  waere ein versteckter Fehler.
- Zwischen der Erkennung und dem Neustart entsteht eine Luecke von etwa einer
  Sekunde. Audio dieser Luecke fehlt im Transkript.
- Der Neustart gilt fuer die Web-Speech-Sitzung. Die Azure-Modelle laufen im
  Sidecar und haben dort ihre eigene Wiederherstellung.

## Verifikation
- `node --test tests/web-speech.test.mjs` - 10 Tests gruen
- `npm run typecheck` - ohne Fehler
- `npm run lint` (Biome) - ohne Befund
- `npm test` - 139 Node/UI-Tests gruen
- GitHub-Actions-Lauf `46379200662` (30.11.2026, `e119bf9`) ist gruen: TypeScript, Rust, C#-Build und C#-Sidecar-Validierung.
