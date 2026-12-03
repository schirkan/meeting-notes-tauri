# T-533: Proxy-Diagnose fuer die Dateitranskription

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-304, T-525, T-521

Mit gesetztem Proxy schlug die Dateitranskription mit "Azure Fast Transcription
could not be reached" fehl. Die Meldung nannte weder Proxy noch Zielhost, und
im Dateimodus war der Knopf **Test connection** gar nicht sichtbar - es gab
also keinen Weg, den Weg der Dateitranskription zu pruefen.

**Ziel:** Die Dateitranskription nutzt den Proxy nachweislich, meldet einen
Proxy-Abweis genau, und der Verbindungstest ist auch im Dateimodus erreichbar
- dort prueft er genau den Endpunkt, den die Dateitranskription benutzt.

**Abgrenzung:** Der Proxy selbst, seine Berechtigungen und seine
Allowlist bleiben Sache des Netzbetreibers. Die App kann den Weg zeigen, sie
kann die Firmenrichtlinie nicht aendern.

## Anforderungen
- [x] **Der Proxy traegt den Dateiauftrag**: Der Fast-Transcription-Aufruf geht durch den konfigurierten Proxy, mit CONNECT auf den Azure-Host und mit den Proxy-Zugangsdaten. - **Beleg:** `sidecar/BatchTranscription.cs` (`CreateHandler`), Validierung `sidecar/Validation/BatchProxyValidation.cs` mit einem Loopback-Proxy, der jede Anfrage mit 407 beantwortet: der Aufruf kommt an, nennt `Proxy-Authorization: Basic` und enthaelt weder Passwort noch Speech-Key.
- [x] **Der Proxy erscheint im Debug-Log**: Wird die Dateitranskription mit Proxy gestartet, nennt das Debug-Log Host und Port - ohne Zugangsdaten. - **Beleg:** `sidecar/BatchTranscription.cs` (`Logger.Info("azure", "batch_proxy", ...)`).
- [x] **Abweis mit klarer Meldung**: Antwortet der Proxy mit 407, meldet die App "The proxy rejected the Azure Fast Transcription request (407). Check the proxy user and password." statt der generischen Erreichbarkeitsmeldung. - **Beleg:** `sidecar/BatchTranscription.cs` (`ProxyRejected`, Fehlerzuordnung in `RunAsync`).
- [x] **Test connection im Dateimodus**: Der Knopf im Settings-Footer ist auch im Dateimodus sichtbar. Mit einem Azure-Modell prueft er den Ressourcen-Endpunkt (Fast Transcription), mit Windows SAPI die native Verfuegbarkeit. - **Beleg:** `src/renderer/src/App.tsx` (`showConnectionTest`, `connectionTestKind`), `src/renderer/src/use-app-state.ts` (`onTestConnectivity`), UI-Test "the connection test is also available in the file mode and checks the resource endpoint".
- [x] **Die Diagnose zeigt den echten Pfad**: Im Dateimodus prueft die HTTPS-Sonde den Pfad `/speechtotext/transcriptions:transcribe` des Ressourcen-Endpunkts; DNS, TCP, TLS und HTTP-Status stehen einzeln in den Schritten. - **Beleg:** `src-tauri/src/connectivity.rs` (`BATCH_PROBE_PATH`, `diagnose_resource`), `src-tauri/src/commands.rs` (`test_azure_connectivity` mit `mode`).
- [x] **Kein Speech-SDK im Dateimodus**: Die Dateitranskription oeffnet keine SDK-Sitzung; die Diagnose sagt das ausdruecklich, statt eine ungenutzte WSS-Verbindung zu pruefen. - **Beleg:** `src-tauri/src/commands.rs` (Schritt "speech-wss" im Batch-Modus).

## Approach
- **Der Transport bleibt in der Hand des Sidecars**: `CreateHandler` baeuft denselben `HttpClientHandler` mit `WebProxy` und Zugangsdaten, den die Live-Sitzung ueber das native SDK nutzt. Die Regel steht an einer Stelle.
- **Die Validierung prueft den Weg, nicht den Azure-Dienst**: Ein lokaler Proxy auf 127.0.0.1 beantwortet jede Anfrage mit 407. So ist belegt, dass der Aufruf durch den Proxy geht und die Zugangsdaten anbietet - ohne Azure-Zugangsdaten und ohne Netz.
- **Der Test prueft den Weg der Aufgabe**: Im Dateimodus geht die Sonde auf den Fast-Transcription-Pfad desselben Hosts, den die Dateitranskription benutzt. Ein gruenes "transport" ohne Azure-Dienst ist die Aussage, die hier zaehlt.
- **Keine neue Einstellung**: Der Proxy bleibt, wo er ist (Settings > Proxy). Neu ist nur, dass sein Weg sichtbar und pruefbar wird.

## Grenzen
- Die Diagnose beweist den Transportweg, nicht die Freigabe des Proxy fuer ein certain Zielsystem. Eine Allowlist, die den Azure-Host sperrt, bleibt beim Betreiber.
- Der 407-Test der Validierung nutzt einen Proxy ohne echten Weiterleiter; er prueft die Mechanik, nicht die Firmenkonfiguration.
- Live und Datei nutzen verschiedene Endpunkte (Region bzw. Ressource). Beide Wege sind einzeln pruefbar; ein gemeinsamer Pfad ist bewusst nicht gebaut.

## Verifikation
- `npm run test:sidecar` - 800 Sidecar-Assertions gegen die Quellen, darunter die sieben neuen fuer den Proxy-Weg der Dateitranskription; 812 gegen das publizierte Binary
- `cargo test` - 71 Rust-Tests fuer die Diagnose
- `npm run test:unit` - 158 Node- und UI-Tests, darunter "the connection test is also available in the file mode and checks the resource endpoint"
- `npm run typecheck`, `npm run lint`, `cargo fmt --check`, `cargo clippy -- -D warnings`, `dotnet format --verify-no-changes`, `npm run check:specs`

Nachschlag vom 02.12.2026: `npm run verify` ist gruen (Typecheck, 156 Node-/UI-Tests, 799 C#-Assertions, Spec-Konsistenz).
