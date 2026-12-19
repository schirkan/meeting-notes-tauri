# Project: Meeting Notes

## Zweck und Dokumentationspflege

Diese Datei ist der kompakte Einstieg fuer Agenten: aktueller Projektstand,
Arbeitsregeln und Verweise auf die fachlichen Details. Keine Session-Logs,
Aenderungschronik, historischen Build-Messungen oder Migrationsanleitungen hier pflegen.

- [SPEC.md: Spec-Index](./SPEC.md#spec-index) ist der zentrale Einstieg zu allen Tasks.
- Anforderungen, Implementierungsdetails, Aenderungshistorie, Testbelege und offene
  Abnahmen stehen in den jeweils zustaendigen [Specs](./specs/). Zusammenhaengende
  Specs direkt untereinander verlinken, statt Inhalte zu duplizieren.
- [SPEC.md](./SPEC.md) fasst im Abschnitt **Stand der Specs** offene
  Punkte zusammen; diesen Abschnitt mit `npm run docs:specs` generieren, nicht manuell pflegen.
- [DECISIONS.md](./DECISIONS.md) dokumentiert Architekturentscheidungen und Begruendungen;
  [CHANGELOG.md](./CHANGELOG.md) die veroeffentlichten Versionsaenderungen.
- [README.md](./README.md) beschreibt Installation, Bedienung und Entwicklung;
  [docs/README.md](./docs/README.md) die Screenshots und ihre Aussagegrenzen.
- Bei Aenderungen die betroffene Spec aktualisieren. Abgehakte Punkte brauchen
  einen konkreten Beleg, offene Punkte einen Grund. Historische Nachweise als
  solche erhalten; sie sind keine Aussage ueber den aktuellen Stand.

## Aktueller Produktstand

- **Meeting Notes**, Release-Stand **0.4.1**, ist eine portable Windows-11-x64-Anwendung
  fuer Live-Transkripte. Azure ist Standard; Windows SAPI
  und Web Speech API sind experimentell. Modellmatrix und offene Abnahmen: [T-523](./specs/T-523-native-windows-stt-provider.md).
- Das lokale Modell ist umgesetzt (experimentell): `nemotron-labs-unified-asr-0.6b` (Q8_0 GGUF)
  laeuft im eigenen Worker-Prozess `MeetingNotesStt.exe`, ohne Azure-Zugangsdaten und ohne Netzwerk
  zur Laufzeit. Das Modell liegt nicht im Portable-ZIP, sondern wird bei Bedarf mit Pruefsumme und
  Resume heruntergeladen. Parakeet TDT v3 ist am genauesten, streamt aber nicht; echtes Streaming
  bieten `nemotron-labs-unified-asr-0.6b` und `nemotron-3.5-asr-streaming-0.6b`. Design und offene
  Entscheidungen: [T-539](./specs/T-539-parakeet-v3-lokales-stt-modell.md); Messungen und Abnahmen:
  [T-540](./specs/T-540-parakeet-v3-machbarkeit-und-abnahme.md); Umsetzung und Live-Kette:
  [T-541](./specs/T-541-stt-worker-transcribe-cpp-prozess.md). Die Transkription ist mit deutschen
  Testaufnahmen akustisch belegt (10 Saetze, 100 % Wortgenauigkeit, Datei- und Live-Pfad); offen sind
  die Abnahme in der laufenden App mit funktionierendem Mikrofon, die Geometrie-Bestaetigung unter
  Meeting-Last und die Lizenzfrage.
- Eine laufende Dateitranskription laesst sich abbrechen; der Sidecar-Prozess endet mit dem Lauf, die WAV-Dateien und das bisherige Transkript bleiben unveraendert. Siehe [T-537](./specs/T-537-dateitranskription-abbrechen.md).
- Die neue Startseite trennt Live-/lokale Aufnahme von Dateitranskription. Lokale Aufnahme speichert eine oder zwei zeitlich ausgerichtete WAV-Spuren ohne Begleitdatei und befuellt nach erfolgreichem Stop den Dateibereich. Die Spur ist stetig: die Geraeteuhr verankert sie, das Audio laeuft ohne Luecke von Paket zu Paket - der Speaker-Loopback knackt nicht mehr. Datei-Modelloptionen und Azure-Dateiendpunkt sind getrennt von Live: [T-525](./specs/T-525-batch-transkription-und-lokale-aufnahme.md).
- Geplant ist die automatische Meeting-Titel-Erkennung aus dem Fenstertitel der Meeting-Anwendung (Teams, Zoom): der Name erscheint in UI, Markdown-Frontmatter und Dateiname des Exports. Siehe [T-530](./specs/T-530-automatische-meeting-titel-erkennung.md).
- Die Startseite verlinkt den Dialog **Cost per model**: vier Modelle untereinander mit Azure-Listenpreisen in Euro pro Audiostream fuer die Region Sweden Central (Stand 30.11.2026), kurzen Extras je Modell - inklusive der bezahlten Add-ons Sprechererkennung und automatische Spracherkennung (je +€0.270/h, live) - und Button zur offiziellen Preisliste. Siehe [T-528](./specs/T-528-kostenuebersicht-pro-modell.md).
- Web Speech startet die native Erkennung nach einem Fehler neu (bis zu drei Versuche); Berechtigungs- und Modellfehler beenden die Sitzung sofort. Siehe [T-529](./specs/T-529-web-speech-neustart-nach-fehler.md).
- Die gesamte Oberflaeche, alle Meldungen und die oeffentliche Doku sind
  englisch; Specs, `SPEC.md` und diese Datei bleiben intern deutsch.
  Siehe [T-516](./specs/T-516-englische-oberflaeche-und-oeffentliche-doku.md).
- Das lokale Modell laeuft als Live-Provider mit **genau einer Quelle zur Zeit** (Mikrofon ODER
  Speaker-Loopback), weil der Decoder einen Stream fuehrt; das Quellenlabel im Transkript folgt der Wahl.
  In der Dateitranskription ist **Local model (Experimental)** als Modell waehlbar und arbeitet auf den
  ausgewaehlten WAV-Spuren lokal. Siehe [T-541](./specs/T-541-stt-worker-transcribe-cpp-prozess.md).
- Mikrofon, Speaker-Loopback oder beide Quellen sind waehlbar. Sprechererkennung
  ist fuer alle aktiven Quellen gemeinsam konfigurierbar; mindestens eine Transkriptionsquelle
  bleibt aktiv. Siehe [T-511](./specs/T-511-transkriptions-quellen-auswaehlen.md).
- **Pause/Resume** erhaelt die Azure-Sitzung ohne Audiozufuhr. **Stop** beendet sie;
  der naechste Start beginnt ein neues Transkript. Sprecheraliase und Segment-Merge
  sind sitzungsgebunden. Siehe [T-507](./specs/T-507-pause-stop-und-sitzungsgebundene-sprecherzuordnung.md).
- Automatischer Start beobachtet lokale Core-Audio-Sessions erlaubter Prozesse,
  ohne Kalender. Seit v0.1.5 umfasst die Standardliste `teams` und `ms-teams`;
  der Detektor beobachtet alle beim Start aktiven Audio-Endpunkte.
  Auto-Start und Auto-Stop sind im Praxistest bestaetigt, ebenso die Teams-Erkennung;
  Podcast-Gegenprobe und der geplante Auto-Stop nach Stille sind offen. Der bestehende
  Auto-Stop bei Session-Ende betrifft nur die passend automatisch gestartete Aufnahme.
  `user.autoStart.enabled` und `user.autoStart.autoStop` sind standardmaessig aktiv;
  gespeichertes `false` bleibt erhalten. Die Erkennung ist eine Heuristik.
  Siehe [T-513](./specs/T-513-automatische-meeting-erkennung-und-auto-start.md).
- Schliessen verbirgt das Fenster standardmaessig im Systray, ohne Aufnahme oder
  Detektor zu stoppen. Seit v0.1.6 wartet bestaetigtes **Quit** bei
  aktiver Sitzung auf den Stop und den Markdown-Export; Fehler lassen die App offen.
  **Hide from taskbar** ist eine separate Einstellung. Das Icon ist bei Aufnahme rot,
  bei Pause gelb, nach Stop wieder in Originalfarbe.
  Siehe [T-514](./specs/T-514-systray-und-schliessen-verhalten.md).

Ohne Sprechererkennung und mit genau einer aktiven Audioquelle bleibt das
Sprecherlabel weg und die Sprecherauswahl ist deaktiviert. Siehe
[T-531](./specs/T-531-sprecherauswahl-und-sprecherlabel.md).
- Einstellungen stehen auf einer scrollenden Seite ohne Tabs oder Bereichsnavigation:
  **General**, **Transcription**, **Azure**, **Proxy**. Quellen und Live-Modelloptionen
  stehen auf der Startseite und werden sofort gespeichert. Der Dialog hat
  einen temporaeren Store, initialen Speichern-Fokus und fragt beim Schliessen
  nach ungespeicherten Aenderungen. Nur **Save** persistiert den Dialog-Draft.
  **Test connection**, letzte Ergebnisse und **Save** liegen im Footer.
  Siehe [T-403](./specs/T-403-settings-dialog-mit-verbindung-testen-button.md).
- Das Drei-Punkte-Menue bietet **About** (Icon, App-Version, Repo, Author, MIT-Lizenz) und
  **Dev-Tools (F12)**. Webseiten-Kontextmenues sind ausser in editierbaren
  Textfeldern unterdrueckt; native Menues bleiben erhalten.
  Siehe [T-402](./specs/T-402-ui-komponenten-portieren.md).
- Automatischer Markdown-Export ist standardmaessig aktiv; Datei und Clipboard
  nutzen denselben Builder mit YAML-Frontmatter. Der Dateiname lautet
  `<yyyy-MM-dd> <hhmmss> <Titel>.md` (Windows-sicherer Titel), das Zeitformat
  der Transkriptuhr wird unter **Settings > General** gewählt (Voreinstellung
  24 Stunden). Siehe
  [T-506](./specs/T-506-transkript-markdown-export-und-frontmatter.md),
  [T-532](./specs/T-532-zeitformat-und-transkript-dateiname.md) und
  [T-536](./specs/T-536-24-stunden-uhr-als-voreinstellung.md).
- Die lokal gespeicherten WAV-Dateien tragen denselben Zeitstempel wie der
  Markdown-Export plus Audioquelle und Meeting-Titel:
  `<yyyy-MM-dd> <hhmmss> mic <Titel>.wav`. Eine GUID im Dateinamen gibt es
  nicht mehr; Rust vergibt den Namen und übergibt ihn dem Sidecar. Siehe
  [T-534](./specs/T-534-wav-dateiname-ohne-guid.md).
- Die Dateitranskription zeigt beim Auswählen einer WAV und während der
  Transkription eine Ladeanzeige. Siehe
  [T-535](./specs/T-535-ladeanzeige-bei-dateiauswahl-und-transkription.md).
- HTTPS- und native Speech/WSS-Diagnose sind getrennte Pruefungen mit aktiver
  TLS-Zertifikatsvalidierung. Der native Firmenproxy-Pfad ist erfolgreich abgenommen;
  kein eigener WSS-Workaround erforderlich. Siehe [T-304](./specs/T-304-connectivity-diagnose-in-rust.md)
  und [T-306](./specs/T-306-proxy-aware-azure-transport.md).
- Die Sidecar-Logik hat einen eigenen C#-Validierungslauf: 800 Assertions gegen
  die Quellen und 812 gegen das publizierte, getrimmte Single-File-Binary. Er
  laeuft in der CI und vor jeder Veroeffentlichung; nur die Mikrofon-Sitzungsproben
  brauchen echte Hardware und werden ohne Capture-Endpoint uebersprungen.
  Siehe [T-527](./specs/T-527-sidecar-testabdeckung-und-ci.md).

## Architektur und Code-Orientierung

| Bereich | Aktuelle Verantwortung | Einstieg |
|---|---|---|
| [src/renderer/](./src/renderer/) | React 19, TypeScript 7, Vite 8; Console-UI und App-State | [T-402](./specs/T-402-ui-komponenten-portieren.md) |
| [src/preload/](./src/preload/) und [src/shared/](./src/shared/) | Typisierte Tauri-Bridge und gemeinsame Vertraege | [T-102](./specs/T-102-ipc-vertrag-zwischen-renderer-und-rust.md), [T-401](./specs/T-401-tauri-preload-bridge.md) |
| [src-tauri/src/](./src-tauri/src/) | Tauri 2/Rust; Fenster, Tray, Orchestrierung, Persistenz, HTTPS-Diagnose | [T-300](./specs/T-300-tauri-main-als-orchestrator.md) |
| [sidecar/](./sidecar/) | C#/.NET 10; WASAPI/NAudio 3.3, Resampling, Azure Speech SDK, Meeting-Erkennung | [T-200](./specs/T-200-c-sharp-sidecar-architektur-audio-und-azure.md), [T-509](./specs/T-509-audio-capture-auf-wasapirecorderbuilder-umstellen.md) |
| [scripts/](./scripts/) und [tests/](./tests/) | Build, Portable-Packing, Verifikation und Regressionstests | [T-500](./specs/T-500-qualitaetssicherung-und-akzeptanztests.md), [T-503](./specs/T-503-distribution-und-build-skripte.md) |

Renderer und Rust kommunizieren per `invoke`/`listen`. Rust und Sidecar nutzen
JSON-Lines ueber stdin/stdout mit `tauri-plugin-shell`; App und Sidecar muessen
exakt Protokollversion **2.0.0** verwenden. Aeltere Sidecars werden abgewiesen.
Azure und SAPI beziehen Audio im Sidecar; Web Speech nutzt das Standardmikrofon in WebView2.
Keiner der Pfade transportiert Roh-Audio ueber IPC.
Kein automatischer Reconnect mit neuer Azure-Sitzung. Siehe [T-201](./specs/T-201-json-lines-protokoll-tauri-zu-sidecar.md).

## Konfiguration und Distribution

- Eine Datei `MeetingNotes.config.json` mit `azure` und `user` (siehe
  [Beispielconfig](./MeetingNotes.config.example.json)): im Release neben der EXE,
  in Entwicklung im Repository-Root, unabhaengig vom Arbeitsverzeichnis.
  Kein AppData-Fallback. Zugangsdaten liegen im Klartext; persoenliche Config,
  Transkripte und Credentials nicht committen oder mit Releases verteilen.
  Siehe [T-103](./specs/T-103-konfiguration-azure-und-user-settings.md)
  und [T-305](./specs/T-305-settings-persistenz-im-tauri-main.md).
- Portable: `MeetingNotes.exe`, `MeetingNotes.Sidecar.exe`, Config-Template und
  `SHA256SUMS` im selben Ordner. Sidecar ist self-contained, Single-File,
  komprimiert und konservativ getrimmt; Zielsystem braucht WebView2, keine
  separate .NET-Installation. Siehe [T-504](./specs/T-504-portable-build.md)
  und [T-512](./specs/T-512-sidecar-targetframeworks-und-single-file.md).
  Start, Settings, Config neben der EXE und Diagnosefehler sind auf frischem Windows 11
  manuell abgenommen ([T-510](./specs/T-510-clean-machine-deployment-windows-11.md)).
- Builds fuer Veroeffentlichungen laufen nur bei `v*`-Tags oder manuellem
  Release-Workflow, **nicht** bei normalen Pushes oder Pull Requests.
  Siehe [T-515](./specs/T-515-github-actions-pipeline-und-release.md).

## Arbeiten und Verifizieren

- Ausschliesslich Windows 11/x64; keine macOS-, Linux-, Mobile- oder
  Bluetooth-Unterstuetzung vorbereiten. Lieferweg ist Portable; kein
  Code-Signing oder Installer-Ausbau im aktuellen Scope.
- Nur dieses Repository bearbeiten. Hintergrund und historische Schritte der
  Migration stehen in [T-100](./specs/T-100-tauri-migration-planen-und-grundstruktu.md)
  und [T-104](./specs/T-104-migrationsplan-was-bleibt-was-wandert.md), nicht hier.
- Bestehende Vertraege zwischen TypeScript, Rust, C# und
  [Beispielconfig](./MeetingNotes.config.example.json) konsistent halten.
- Verfuegbare Befehle und Versionen stehen in [package.json](./package.json),
  [Cargo.toml](./src-tauri/Cargo.toml) und [Sidecar-Projekt](./sidecar/MeetingNotes.Sidecar.csproj).

| Zweck | Befehl |
|---|---|
| Renderer entwickeln | `npm run tauri -- dev` |
| Typecheck / Node-Regressionen | `npm run typecheck` / `npm run test:unit` |
| TypeScript-Lint | `npm run lint` (Biome) |
| Rust-Tests | `cargo test --manifest-path src-tauri\Cargo.toml` |
| Rust-Format / Rust-Lint | `cargo fmt --manifest-path src-tauri\Cargo.toml -- --check` / `cargo clippy --locked --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` |
| C#-Format / C#-Build | `dotnet format sidecar\MeetingNotes.Sidecar.csproj --verify-no-changes` / `dotnet build sidecar\MeetingNotes.Sidecar.csproj -c Release` |
| C#-Sidecar-Validierung | `npm run test:sidecar` (Quellen) / `npm run test:sidecar:published` (publiziertes Binary) |
| Spec-Uebersicht / Konsistenz | `npm run docs:specs` / `npm run check:specs` |
| Gesamtpruefung inkl. Release und Portable | `npm run verify -- --full` |

Die CI und der Release-Workflow nutzen Rust 1.100.1 (stable). Nach einem Update
der lokalen Toolchain den Pin in `.github/workflows/` mitziehen, sonst prueft die
CI eine andere Version als die lokale. Die MSRV des Projekts steht in
`src-tauri/Cargo.toml` (`rust-version`) und folgt der hoechsten
MSRV-Abhaengigkeit.

`cargo build --release` ist nur ein Compile-Check: der Auslieferungsweg muss
`npm run tauri -- build --no-bundle` verwenden, damit Renderer-Assets eingebettet
sind. Danach Portable packen und Smoke/Deployment pruefen; der Gesamtpruefer
erledigt diese Reihenfolge. Rust-Tests laufen in der CI mit, `npm run verify` deckt sie nicht ab.

Hardware-, Azure-, native UI- und Clean-Machine-Abnahmen nicht durch Unit-Tests
oder Renderer-Screenshots als bestanden ausweisen. Verfuegbarkeit von Desktop,
Audiogeraeten und Credentials jeweils pruefen, nicht aus frueheren Sessions ableiten.
Offene Abnahmen und Messverfahren: [T-500](./specs/T-500-qualitaetssicherung-und-akzeptanztests.md),
[T-502](./specs/T-502-latency-messung.md), [T-510](./specs/T-510-clean-machine-deployment-windows-11.md).

## Git

- **Repo-Typ:** bestehendes GitHub-Repository (geklont).
- **Remote:** `origin` = https://github.com/schirkan/meeting-notes-tauri.git.
- **Eingerichtet am:** historisches Klondatum nicht dokumentiert.
- **`.gitignore`-Status:** vorhanden; persoenliche Config und Build-Artefakte ausgeschlossen.
- **Standard-Branch:** `main`; Lizenz [MIT](./LICENSE). Anforderungen und
  Abnahmen stehen in den Specs; groessere Umsetzungen werden im Workboard verfolgt.

## Workboard

- Lint-Tooling fuer TypeScript, Rust und C#: `08e1abd8-2144-4b64-8e8e-356b385aa47a`.

- Code- und Doku-Review mit Vereinfachungs-Refactoring: `e5ad3537-aa15-43af-8619-4d19cdf93688`.

- Review-Fixes, Paketupdates und Release v0.2.0: `bbef3512-a868-402f-9255-58534d7a1dc4`.

- Batch-Dateitranskription und lokaler Recorder: `440e6921-7d49-4702-b849-2fb43e36d1f4`.
- Release v0.3.1 mit Nachweis der veroeffentlichten Assets: `e2658074-6db3-4787-8c3c-f06accb97481`.
- Release v0.3.2 mit Nachweis der veroeffentlichten Assets: `6f7939b9-eabb-43a6-b003-7edf5fe2f3f2`.
- Release v0.3.3 mit Nachweis der veroeffentlichten Assets: `d54e1d1b-9f30-4006-a1b1-24a4339a3285`.
- Release v0.4.0 mit dem lokalen Modell (Worker im ZIP), Nachweis der Assets: CI 49154751580, Release 49155878634, ZIP-SHA-256 `cf4f581f7a4306fc1ebc6bc6c91cb25919f62cffc1bae30c6b4f57221911bbaf`.
- Release v0.4.1 mit lokalem Modell fuer Dateitranskription und einer Live-Quelle zur Zeit, Nachweis der Assets: CI 49380270151, Release 49380276742, ZIP-SHA-256 `b9d60f9c257a4952ce9b8846698059b9a393ca1ac3e940c8cc481530b305a787`.
- Unabhaengiger Batch-Dateidialog, zeitgestempelte WAVs und Vorbelegung nach Stop: `1e4f4251-fa49-4649-8fa0-2a8aaafef632`.
- Knacken im lokalen Recording (Speaker-Loopback) behoben: `2154c490-0f6f-4171-9637-46f3571f4575`.
- Dateitranskription abbrechen und Dialog-Schliessen korrigieren: `133f8b9e-cbcf-4c03-81dd-f165a8834bfc`.

- Board `meeting-notes-tauri`: Review-Fixes und lokaler Release-Kandidat v0.1.6
  (`a9c11271-1d10-4911-a382-3b79d3aa4c36`, done).
- Echo cancellation (Alpha): Settings, lokale Audioverarbeitung und Abnahme
  (`4f1a482b-afa7-42a3-a933-ef145302a856`, done).
- Separate Hardware-Abnahme der Echo-Alpha
  (`455a9e0c-15af-4470-af29-28513028af63`): fachlich geschlossen, siehe [T-519](./specs/T-519-echo-cancellation-alpha-abnahme.md).
- Modellmatrix, Windows SAPI und Web Speech API: [T-523](./specs/T-523-native-windows-stt-provider.md),
  [Live-Abnahme](./specs/T-524-native-windows-stt-machbarkeit.md)
  (`6c9e26bb-b2e7-4520-85cd-0a956e52eb2b`); fruehere Recherche `4c5653ae-dd2f-4689-ac21-d4a4a2cf631d`.

## CI/CD

- **Plattform:** GitHub Actions; `.github/workflows/ci.yml` (Pruefungen) und
  `.github/workflows/release.yml` (Veroeffentlichung).
- **Trigger:** `ci.yml` bei jedem Push auf `main` und bei jedem Pull Request;
  `release.yml` bei `v*`-Tag-Push oder manuellem `workflow_dispatch`.
- **Build/Output:** Tauri-App mit self-contained C#-Sidecar, Portable-ZIP und
  `SHA256SUMS.txt` als GitHub-Release-Assets.
- **Release-Belege:** [T-515](./specs/T-515-github-actions-pipeline-und-release.md#release-v019-25112026).
- **Lint- und Formatpruefung:** [T-526](./specs/T-526-lint-tooling-und-formatierung.md).
- **Pruefungen:** `ci.yml` hat vier Jobs: `node` (Biome, `tsc`, Node-Tests),
  `rust` (rustfmt, Clippy, `cargo test`), `csharp` (`dotnet format`,
  `dotnet build`) und `sidecar` (Sidecar-Validierung gegen die Quellen und gegen
  das publizierte Binary). Der Release-Workflow validiert das Sidecar-Binary,
  bevor das ZIP entsteht: [T-527](./specs/T-527-sidecar-testabdeckung-und-ci.md).
- **Letzter bekannter Lauf:** CI `46365362719` vom 30.11.2026 zu `71c8e17` - gruen
  (TypeScript, Rust, C# und Sidecar-Validierung).
