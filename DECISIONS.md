# Decisions — Meeting Notes

Architekturentscheidungen fuer die Windows-Variante. Datierten Eintraegen liegt der damalige Stand zugrunde; aktuelle Anforderungen und Abnahmen stehen im [Spec-Index](./SPEC.md#spec-index).

---

## AD-001 · Tauri 2 statt Electron (2026-06-25)

**Kontext:** Der bestehende Electron-Build ist ~180 MB groß, davon ~150 MB Electron-Runtime. Das schmälert die Distribution und das Image als „kleines Tool".

**Entscheidung:** Wir migrieren den App-Container zu **Tauri 2**. Der Renderer bleibt React + Vite, das System-WebView (WebView2 auf Windows 11) wird genutzt.

**Begründung:**
- Build-Größe: realistisches Ziel ~15–30 MB statt 180 MB (≈ 90 % kleiner).
- Tauri 2 ist 2026 produktionsreif für Desktop (Windows/macOS/Linux).
- Native IPC-API in Rust ist typsicher; das Befehlsystem (`tauri::command`) bietet ein vorhersehbares Promise-Modell für den Renderer.

**Alternativen, die verworfen wurden:**
- **Deno Desktop** — noch Preview (Q3/2026), keine Größenvorteile heute.
- **Neutralino.js** — kein C#-Sidecar-Modell, kein natives Audio-Capture ohne Brücken.
- **WinUI 3 pur** — bereits in `projects/meeting-notes-winui` evaluiert; wäre ein größerer UI-Refactor und Windows-only noch stärker, ohne Mobile-Option.
- **Bei Electron bleiben** — keine Lösung des Größenproblems.

---

## AD-002 · Azure Speech SDK komplett in den C#-Sidecar (2026-06-25)

**Kontext:** Heute läuft Audio-Capture im C#-Sidecar, Azure Speech SDK im Node-Main (`microsoft-cognitiveservices-speech-sdk`). Audio-Frames werden via Named Pipe vom Sidecar in den Main übertragen, der sie in die Azure-PushStream einspeist.

**Entscheidung:** Wir verlagern das Azure Speech SDK in den C#-Sidecar (NuGet `Microsoft.CognitiveServices.Speech`). Audio und Speech laufen damit in einem Prozess. Der Tauri-Main (Rust) empfängt nur noch **fertige Transkript-Events** per JSON-Lines über **stdin/stdout** (siehe AD-008).

**Begründung:**
- **Latenz:** Kein Pipe-Marshalling der PCM-Frames zwischen Prozessen mehr.
- **Konsistenz:** Ein einziger nativer Stack für Audio + Speech.
- **Sprachliche Konsistenz:** Martin hat 20+ Jahre C#-Erfahrung — die gesamte Native-Logik liegt jetzt in der Sprache, in der er am produktivsten ist.
- **First-Party-SDK:** Das C#-Azure-Speech-SDK ist offiziell von Microsoft und das reifste Client-SDK.
- **Geringer Migrationsaufwand:** Der C#-Sidecar existiert bereits; das Hinzufügen eines NuGet ist eine Zeile XML.

**Alternativen, die verworfen wurden:**
- **Azure Speech in Rust (Tauri-Main)** — Es gibt **kein offizielles Microsoft-Rust-SDK**. Community-Wrapper basieren auf dem C-SDK oder REST (kein Streaming); Aufwand 2–4 Wochen für eine „gerade-so"-Lösung.
- **Azure Speech in Node Sidecar (via `bun build --compile`)** — Funktioniert (Node-SDK ist first-party), aber: Node-Runtime adds ~40 MB, verliert tiefe Windows-Audio-Kontrolle.
- **Hybrid: NAudio in C#, Speech in Node Sidecar** — Zwei Sidecars, Audio-IPC zurück — schlimmer als Status quo.

---

## AD-003 · JSON-Lines als IPC-Protokoll (2026-06-25)

**Kontext:** Im Electron-Projekt wird zwischen C#-Sidecar und Node-Main ein **Binär-Frame-Protokoll** (36-B-Header + PCM-Payload) auf einer Named Pipe verwendet. Dieses Protokoll wird durch AD-002 obsolet: Audio-Frames müssen nicht mehr über die Prozessgrenze.

**Entscheidung:** Wir ersetzen das Binär-Protokoll durch **JSON-Lines** (1 JSON-Objekt pro Zeile, Newline-getrennt). Der Transport ist **stdin/stdout** zwischen Sidecar und Tauri-Main (siehe AD-008) — keine Named Pipe mehr. Datenfluss ist bidirektional: Sidecar sendet Status/Events/Transkripte auf stdout, App sendet Commands/Settings auf stdin.

**Begründung:**
- **Einfachheit:** Kein eigener Parser für Header/CRC/Magic/Sample-Rate nötig. JSON-Lines ist in C# (`System.Text.Json`) und Rust (`serde_json`) trivial.
- **Lesbarkeit:** Debug-Logs können den stdout-Stream direkt auf der Konsole mitschreiben.
- **Wartbarkeit:** Wenn sich Events ändern, ändert sich nur das TypeScript-Shared-Contract-Modul.
- **Bewährtes Muster:** Wird u. a. von npm, VS Code und dem Azure-Dev-Tunnel-Client verwendet.

**Alternativen, die verworfen wurden:**
- **gRPC** — Overkill, größere Toolchain-Dependency, kein sichtbarer Nutzen bei dieser Event-Frequenz.
- **MessagePack** — kleiner als JSON, aber C#- und Rust-Stack bringen beide schon `serde`/`System.Text.Json` mit — kein Größenproblem.
- **HTTP over localhost** — Funktioniert, aber `stdin/stdout` über `tauri-plugin-shell` ist performanter und von Tauri bereits gemanagt.

---

## AD-004 · Bestehende Electron-Komponenten 1:1 portieren (2026-06-25)

**Kontext:** Das bestehende Electron-Projekt hat ein gut funktionierendes React-UI (Hero-Status, Transcript, Settings, Debug-Log, Speaker-Mapping, Auto-Scroll, Focus-Trap, Reset-Verhalten).

**Entscheidung:** Wir portieren die React-Komponenten **eins zu eins** und verstecken die Tauri-Bridge hinter dem bestehenden `transcript-contract.ts`-Modul.

**Begründung:**
- **Risikoarm:** Bewährte UX bleibt unverändert.
- **Effizient:** Spart eine komplette Design- und Accessibility-Runde.
- **Diff-freundlich:** Späterer Vergleich Electron ↔ Tauri wird trivial.

**Alternativen, die verworfen wurden:**
- **Komplettes UI-Redesign für Tauri** — kein sichtbarer Mehrwert; UX-Stabilität ist wichtiger.
- **Astro/Svelte/Solid statt React** — neue Toolchain ohne klaren Vorteil.

**Fortschreibung 2026-11-09:** Auf Nutzerwunsch bewusst keine strikte 1:1-Portierung der Settings-/Diagnose-UX: drei responsive Bereiche Allgemein/Azure-Konfiguration/Proxy, Test- und Ergebnisaktionen im Azure-Bereich, der Config-Pfad unterhalb aller Bereiche, Startup-Settings bei fehlender/ungültiger Konfiguration mit Bottom-Toast und separater wiederöffnbarer Diagnose-Dialog. Keine Live-Einzelstep-Events; Ergebnis nach Abschluss über Command-Return. Übrige UI bleibt auf bestehendem Verhalten aufgebaut. Siehe [T-403](./specs/T-403-settings-dialog-mit-verbindung-testen-button.md).

**Fortschreibung 2026-11-16:** Auf Nutzerwunsch ersetzt das gemeinsam verfeinerte Mockup **03 Console** die bisherige Darstellung. Kompakte dunkle Vollhöhen-Oberfläche, eine Kopfzeile, Inline-Sprecheraliase, geschlossene Sprecherzuordnung, schwebendes Folgen und zunächst unsichtbarer Debug-Dock. Einstellungen wechseln als Tabs in einem größenstabilen Dialog; leere/gestoppte Transkripte zeigen Sprache und Audioeinstellungen direkt. Löschen ist ausschließlich gestoppt möglich; manueller Markdown-Export verwendet den vorhandenen Backend-Speicherpfad. IPC, Aufnahme, Konfigurationsformat und Diagnose bleiben unverändert. Die Produktionsoberfläche hängt nicht von Dateien im temporären Mockup-Ordner ab.

---

## AD-005 · Kein Mobile-Build (2026-06-25)

**Kontext:** Tauri 2 hat Mobile-Alpha-Support (iOS/Android). Martin hat den Use Case „nur Windows 11".

**Entscheidung:** Mobile-Build wird **bewusst nicht** in den Scope aufgenommen. iOS-Unterstützung in Tauri gilt Stand 06/2026 als nicht produktionsreif (vgl. Reddit-Konsens), Android ist Alpha.

**Begründung:**
- Fokus: kleine, schnelle, robuste Windows-11-App.
- Kein zukünftiger Aufwand für Build-Pipeline-Konfiguration für Plattformen, die nicht benötigt werden.
- Wenn Mobile später relevant wird: separat evaluieren.

---

## AD-006 · Sidecar-Verteilung: framework-dependent EXE + Tauri-Resource (2026-06-25)

**Historisch, abgeloest:** Heute ist der Sidecar self-contained, komprimiert und konservativ getrimmt. Der Portable-Ordner braucht WebView2, aber keine separate .NET-Runtime. Siehe [T-512](./specs/T-512-sidecar-targetframeworks-und-single-file.md).

**Kontext:** Im Electron-Projekt wird der C#-Sidecar als framework-dependent EXE gebaut und als Resource mit `electron-packager` ausgeliefert. Zielsystem braucht nur die .NET Runtime.

**Entscheidung:** Wir behalten dieses Modell bei. Der C#-Sidecar wird weiterhin per `dotnet publish -c Release -r win-x64 --self-contained false` gebaut und liegt unter `sidecar/publish/sidecar/`. Tauri 2 bindet das EXE über `tauri.conf.json → bundle.resources` ein.

**Begründung:**
- Kleinste Bundle-Größe (Sidecar-EXE ~30 MB inkl. Speech-Native-Binaries, statt ~80 MB self-contained).
- Zielsystem-Voraussetzung bleibt einfach: .NET 10 Runtime.
- Tauri-Resource-System ist gut dokumentiert und für genau diesen Use Case gedacht.

**Mess-/Deploymentstand 2026-11-09:** Sidecar-Publish inklusive EXE/DLLs 6.76 MB; gesamte Portable-Distribution 20.79 MB (Haupt-EXE 14.03 MB). Sidecar-DLLs liegen extern, nicht eingebettet in der Tauri-EXE. Gesamten Portable-Ordner verteilen; .NET 8 Runtime (win-x64) und WebView2 bleiben Voraussetzungen. Frisches Zielsystem noch nicht geprüft.

---

## AD-007 · Schritt-für-Schritt-Migration, kein Big-Bang (2026-06-25)

**Kontext:** Migration eines funktionierenden Projekts birgt das Risiko, beide Projekte gleichzeitig kaputtzumachen.

**Historische Entscheidung:** Die Migration war in 4 Phasen geplant (siehe [T-100](./specs/T-100-tauri-migration-planen-und-grundstruktu.md)), zunächst mit einem Konsolidierungsschritt in `meeting-notes`.

**Fortschreibung 2026-11-09:** Implementierung und heutige Änderungen erfolgen ausschließlich in dieser Tauri-Variante. Die Electron-Referenz bleibt unverändert; der historische Phase-1-Plan ist keine Anweisung, sie zu bearbeiten.

**Update 2026-06-25:** Phase 5 (Decommission `meeting-notes`) wurde gestrichen. Das Electron-Projekt bleibt dauerhaft als Referenz bestehen — die Variante wird also **parallel** weitergepflegt, nicht abgelöst.

**Begründung:**
- `meeting-notes` bleibt während der gesamten Migration lauffähig.
- Phase 1 ist ein **Beweisstück**: Wenn Azure-Speech im C#-Sidecar funktioniert, ist der riskanteste Teil der Migration gelöst, bevor Tauri überhaupt ins Spiel kommt.

---

## AD-008 · IPC via stdin/stdout über tauri-plugin-shell (statt Named Pipe) (2026-06-25)

**Kontext:** AD-003 hatte Named Pipe als Transport zwischen Sidecar und Tauri-Main festgelegt. Mit AD-002 (Sidecar-Konsolidierung) gehen **keine Audio-Frames mehr über die Prozessgrenze** — die Named Pipe wäre nur noch ein dünner Event-Channel. Gleichzeitig bietet Tauri 2 mit `tauri-plugin-shell` (`Command::new_sidecar`) genau für diesen Use Case eingebaute stdin/stdout-Pipes an.

**Entscheidung:** Wir nutzen **stdin/stdout** über `tauri-plugin-shell` für die Sidecar-IPC. Named Pipe entfällt komplett.
- **stdout** (Sidecar → App): Events, Status, Debug-Logs (JSON-Lines)
- **stdin** (App → Sidecar): Commands, Settings-Updates (JSON-Lines)
- **stderr**: Sidecar-interne Diagnose-Logs (optional für Debug)

**Begründung:**
- **Idiomatisch für Tauri 2:** Der `Command::new_sidecar`-Mechanismus ist exakt für diesen Use Case gemacht — kein Kampf gegen das Framework.
- **Weniger Code:** ~150 Zeilen Boilerplate entfallen (`NamedPipeServerStream` in C#, `tokio::net::windows::named_pipe` in Rust).
- **Bidirektional out-of-the-box:** stdin/stdout sind natürlich bidirektional; Named Pipe bräuchte zwei separate Server.
- **Tauri-Lifecycle:** Tauri managt Process-Spawn, Buffering, Reconnects, Crash-Detection nativ.
- **Debug-Komfort:** `npm run tauri -- dev` startet die native App mit Sidecar-Diagnose; `npm run dev` allein startet nur Vite.
- **Konsolen-Pop-up beherrschbar:** Über `creation_flags = CREATE_NO_WINDOW` in `T-301` und Newline-Flushing im C#-Sidecar.

**Alternativen, die verworfen wurden:**
- **Named Pipe (alter AD-003-Stand):** Funktioniert sicher, aber redundante Komplexität — Audio-Frames gehen längst nicht mehr über IPC, also fehlt der Pipe-Use-Case.
- **TCP/Unix-Domain-Socket:** Plattformspezifisch komplexer, kein Vorteil gegenüber stdin/stdout.
- **Shared-Memory-File mit File-Watcher:** Overkill für Event-Frequenz.

**Konsequenzen für bestehende ADs und Specs:**
- **AD-003** umgeschrieben: JSON-Lines bleibt, aber Transport wechselt zu stdin/stdout.
- **`specs/T-201`** wird komplett umgeschrieben (siehe aktuelle Fassung).
- **`specs/T-301`** verliert `--pipe-name`-CLI-Arg.
- **`specs/T-102`** Pipe-Handshake → stdin-Handshake.
- **`specs/T-200`** Named-Pipe-Erwähnungen entfernt.
- **Architektur-Diagramm** und Tech-Stack-Tabelle im Projektstatus aktualisiert (heute [AGENTS.md](./AGENTS.md)).

---

## AD-009 · Sidecar-Publish via `src-tauri/build.rs` (statt manuelles npm-Skript) (2026-06-26)

**Kontext:** Vor diesem AD musste vor jedem `tauri build` / `tauri dev` manuell `npm run publish:sidecar` aufgerufen werden, sonst traf die Tauri-Bundler-Stage auf ein leeres `sidecar/publish/sidecar/` und der Bundle-Resources-Glob `../sidecar/publish/sidecar/*` resolved zu nichts. Das war ein klassischer Stolperdraht für Erstkontakt mit dem Projekt und für CI.

**Entscheidung:** Das Sidecar-Publish wird in `src-tauri/build.rs` verlagert und damit zur Pflichtstufe des Cargo-Builds.
- Cargo ruft `build.rs` **vor** jeder Rust-Kompilation auf.
- `build.rs` mappt `CARGO_CFG_TARGET_OS` / `CARGO_CFG_TARGET_ARCH` auf den passenden .NET-RID (win-x64/win-arm64, osx-x64/osx-arm64, linux-x64/linux-arm64 vorbereitet) und `PROFILE` auf `Debug`/`Release`.
- `dotnet publish sidecar/MeetingNotes.Sidecar.csproj -c {config} -r {rid} --self-contained false -o ../sidecar/publish/sidecar` läuft dort synchron.
- `cargo:rerun-if-changed=../sidecar` sorgt dafür, dass nur bei Sidecar-Quelländerungen neu publisht wird.
- `tauri_build::build()` wird am Ende aufgerufen, sodass Capabilities-Check und Schema-Generation weiterhin stattfinden.
- Das `npm run publish:sidecar`-Skript bleibt als Opt-in für Ad-hoc-Rebuilds ohne Tauri-Build erhalten.

**Begründung:**
- **Ein-Befehl-Workflow:** `tauri build` reicht jetzt für Sidecar + Renderer + Tauri + Bundle. Erstkontakt und CI werden trivial.
- **Cargo-eigene Inkrementalität:** `cargo:rerun-if-changed` ist äquivalent zu `npm`-Watch-Skripten, nur näher an der Cargo-Toolchain und ohne zusätzliches Glied.
- **Klare Fehlerlokalisierung:** Fehlende `dotnet`-Toolchain oder nicht gemappte Zielplattform schlagen **vor** der Cargo-Resolve-Phase mit klaren Meldungen fehl (kein „warum sehe ich hier nichts?“-Debugging mehr).
- **Pattern etabliert:** Build-Skript-Konvention ist im Rust-Ökosystem Standard (siehe `exphert/TauriCS`-Template, `tonari/tlslite-ng`, …) und damit wiedererkennbar für neue Entwickler:innen.

**Alternativen, die verworfen wurden:**
- **`beforeBuildCommand` in `tauri.conf.json`:** Läuft vor `vite build`, aber vor `cargo build` läuft nur `build.rs` — wir hätten weiterhin zwei Stellen pflegen müssen.
- **Eigenes `cargo make`/`cargo xtask`-Taskfile:** Mehr Setup, weniger idiomatisch für ein einzelnes Sidecar.
- **Pre-Commit-Hook oder CI-Skript:** Hilft CI, aber nicht der lokalen Entwicklung.

**Konsequenzen für bestehende ADs und Specs:**
- **AD-006** (framework-dependent) bleibt unverändert — wir bauen weiterhin framework-dependent, nur **wer** es tut, ändert sich.
- **`specs/T-503`**, **`specs/T-207`** und **`README.md`** werden angepasst, sodass `publish:sidecar` nicht mehr als Voraussetzung erscheint.

**Validierung (Stand 2026-06-26):**
- `rm -rf sidecar/publish && npx tauri build --no-bundle` → grün, `build.rs` erzeugt Sidecar automatisch.
- Zweiter Build ohne Sidecar-Änderung → Sidecar-mtime unverändert, `build.rs` korrekt gecached.

---

## AD-010 · Clipboard-Copy im Renderer via `navigator.clipboard` (statt Tauri-Clipboard-Plugin) (2026-06-26)

**Kontext:** Das ursprüngliche Backend-Design (`specs/T-302`) sah einen Rust-Command `copy_transcript(segments: Vec<…>) -> Result<(), String>` vor, der mit `tauri-plugin-clipboard-manager::ClipboardExt::write_text` in die Zwischenablage schreibt. Im Zuge der ersten Build-Fixes hat sich herausgestellt, dass WebView2 (Chromium-Engine) `navigator.clipboard.writeText` nativ und ohne zusätzliches Plugin unterstützt — der Tauri-Umweg über das IPC-Backend ist redundant.

**Entscheidung:** Das Transkript-Clipboard-Format (`- [HH:MM:SS] speaker (lang): text` mit deutschem Metadaten-Header) wird direkt im Preload (`src/preload/index.ts`) gebaut und via `navigator.clipboard.writeText` geschrieben. Der Rust-Command `copy_transcript` entfällt komplett.
- `tauri-plugin-clipboard-manager` ist aus `Cargo.toml`, `lib.rs` und `capabilities/default.json` entfernt.
- `TAURI_COMMANDS.copyTranscript` ist aus `src/shared/tauri-contract.ts` entfernt.
- Die `TranscriptApi.copyTranscript(segments): Promise<void>`-Signatur bleibt unverändert, damit der Renderer-Code (`use-app-state.ts → onCopyTranscript`) ohne Anpassung weiterarbeitet.
- Hilfsfunktionen (`formatGermanClock`, `formatGermanDate`, `formatGermanTime`, `formatDuration`, `buildTranscriptText`) liegen jetzt im Preload-Modul.

**Begründung:**
- **Eine Schicht weniger:** Kein Rust-Roundtrip, kein Permission-Eintrag (`clipboard-manager:allow-write-text`), keine zusätzliche Cargo-Dependency.
- **Verhalten 1:1 identisch:** WebView2 implementiert `navigator.clipboard` exakt so wie der Browser; das Format-Byte-für-Byte-Mapping bleibt erhalten.
- **Weniger Surface:** Wenn jemand den Sidecar-Vertrag erweitert, muss er nicht gleichzeitig an eine Clipboard-Schnittstelle denken.

**Alternativen, die verworfen wurden:**
- **Tauri-Clipboard-Plugin beibehalten:** Kostet eine Dependency, einen Capability-Eintrag und einen Roundtrip pro Klick — kein Mehrwert in einer WebView2-App.
- **Browser-Fallback über `document.execCommand('copy')`:** Deprecated, würde aber ohnehin nur in HTTP-Kontext relevant — Tauri-Webview liefert eine HTTPS-äquivalente Origin.

**Konsequenzen für bestehende ADs und Specs:**
- **`specs/T-302`** verliert `copy_transcript` aus der Command-Liste (war ohnehin nur informell dort).
- **Projektstatus-Tech-Stack** verliert `tauri-plugin-clipboard-manager` (heute [AGENTS.md](./AGENTS.md); war nicht explizit aufgeführt, wird aber via Bereinigung deutlicher).

---

## AD-011 · Azure bleibt Speech-Provider — OpenAI-Alternativen verworfen (2026-06-27)

**Kontext:** Der Azure-Cognitive-Services-Endpoint `*.cognitiveservices.azure.com` (hier `schir-mbpjdimi-swedencentral.cognitiveservices.azure.com`) wird in der Firmenumgebung per Proxy/Firewall geblockt. Damit ist die zentrale Designannahme — Azure liefert Live-Transkription mit Diarization und Continuous LID — in der jetzigen Netzwerkumgebung nicht direkt nutzbar. Wir prüfen, ob ein Anbieterwechsel das Problem umgeht.

**Evaluierte Alternativen:**
- **`gpt-4o-transcribe-diarize`** (OpenAI, REST `POST /v1/audio/transcriptions`, seit Okt. 2025): Diarization via `diarized_json`, bekannte Sprecher-Referenzen (bis zu 4), `stream=true` möglich. Live-Deltas vorhanden, aber Speaker-Labels erst beim Segment-Final. Continuous LID nicht vorgesehen. Akzeptiert nur Container-Formate (mp3/m4a/wav/…), kein Raw-PCM. Upload ≤ 25 MB, `chunking_strategy` Pflicht > 30 s.
- **`gpt-realtime-whisper`** (OpenAI Realtime API, Session-Type `transcription`): nativ streaming über WebSocket/WebRTC, transcript-deltas live, Latenz-Stufen `minimal/low/medium/high/xhigh`. Erwartet 24 kHz PCM (Sidecar-Resampling nötig). Diarization im Transcription-Session **nicht unterstützt**. Continuous LID nicht vorgesehen, nur ein statischer `language`-Hint pro Session.

**Entscheidung:** Wir bleiben bei Azure Speech. OpenAI ist **kein** Ersatz für die aktuelle Anforderungsmenge.

**Begründung:**
- **Continuous LID ist Alleinstellung von Azure.** Beide OpenAI-Modelle haben kein Äquivalent. Workaround (periodische `gpt-4o-mini-transcribe`-LID-Probes) wäre Eigenbau-Komplexität ohne Qualitätsgewinn.
- **Live-Interim + Diarization gleichzeitig** ist bei OpenAI nur als Hybrid-Pipeline möglich (zwei Modelle, doppelte Audio-Verarbeitung, Speaker-Mapping-Zusammenführung). Eigenbau-Aufwand > Nutzen.
- **Proxy-Problem wird nicht gelöst.** Wenn `*.cognitiveservices.azure.com` per Firewall geblockt wird, ist `api.openai.com` mit hoher Wahrscheinlichkeit ebenfalls blockt oder muss allowgelistet werden. OpenAI ist zusätzlich via Azure OpenAI Service deploybar — das wäre dann wieder ein Azure-Endpoint mit demselben Block-Potenzial.
- **Bestandsschutz:** Der C#-Sidecar-Konsolidierungspfad (AD-002) und der damit verbundene Migrationsaufwand sind bereits in der Roadmap eingeplant. Ein Anbieterwechsel würde diese Roadmap gegenstandslos machen, ohne die Kernprobleme zu lösen.

**Stattdessen verfolgen wir weiter:**
- Spec **T-306**: Validierung, ob `SpeechConfig.SetProxy()` in der C#-Variante zuverlässiger funktioniert als im Node-Pfad.
- Spec **T-505** Variante 3: Eigenbau eines WSS-Clients in C# gegen den Azure-Speech-WSS-Endpoint direkt — umgeht das `setProxy()`-Limit der nativen SDK.

**Offene Folgefrage:** Sollten die Workarounds in T-306/T-505 Variante 3 scheitern, ist ein **OpenAI-Hybrid** (`gpt-realtime-whisper` + rollende `gpt-4o-transcribe-diarize`-Passes auf 30-s-Chunks) die Plan-B-Option — dann aber mit akzeptiertem Verlust von Continuous LID und zusätzlicher Pipeline-Komplexität. Die historische Alternative ist im Abschnitt "Anbieter-Alternativen evaluiert" in [AGENTS.md](./AGENTS.md) dokumentiert.

**Fortschreibung 2026-11-09:** `SetProxy()` und native Diagnosesitzungen sind implementiert; erfolgreiche Verbindung im Corporate-Netz steht aus. Ein eigenes WSS-Protokoll ist weder implementiert noch als nötig/zuverlässig bestätigt. T-505 bleibt die bedingte Entscheidung nach dem echten Netztest.

**Fortschreibung 2026-11-12:** Der Netztest ist erfolgreich — `SetProxy()` funktioniert nativ für den WSS-Connect, HTTPS **und** beide nativen Speech-Sitzungen erreichen Azure über den konfigurierten CONNECT-Proxy. Der aus dem Electron-Projekt übernommene Proxy-Befund tritt im C#-Pfad nicht auf. **Kein Workaround erforderlich**, kein eigener WSS-Client. T-306 und T-505 sind abgeschlossen; die Diagnose-Funktion aus T-304 bleibt als Hilfskommunikation bestehen.

---

## AD-012 · Expliziter Proxy, getrennte Transportdiagnose und relative Config (2026-11-09)

**Kontext:** HTTPS-Erreichbarkeit darf nicht mit nativem Speech/WSS-Erfolg verwechselt werden. Generische IPC-Fehler, automatische Umgebungsproxies und AppData-Pfade erschweren die portable Diagnose. Nutzerwunsch: Proxy an beide Pfade weiterreichen und Zertifikate soweit möglich ignorieren.

**Entscheidung:**
- Rust lädt/speichert `config/azure.json` und `config/user-settings.json` neben der Release-EXE, im Dev-Build im Repository. Unabhängig vom Arbeitsverzeichnis, ohne AppData-Fallback/Migration. Beide Backend-Pfade werden im Settings-Footer angezeigt.
- HTTPS-Diagnose: expliziter HTTP-CONNECT-Proxy mit optionaler Basic-Authentifizierung; ohne Proxy `.no_proxy()`. System-DNS/TCP prüfen Proxy oder direkten Endpoint, kein öffentlicher DNS-Fallback.
- **HTTPS-Zertifikatsprüfung wird ausschließlich in der Diagnose immer ignoriert (bewusst unsicher).** Kein Redirect-Following. Native Windows-Speech-SDK-Zertifikatsprüfung bleibt aktiv: kein offiziell unterstützter .NET-Bypass für Speech SDK 1.53 gefunden.

> **Überholt 2026-11-15 (AD-014):** Der Zertifikatsbypass der HTTPS-Diagnose ist entfernt. HTTPS und Speech/WSS validieren beide aktiv gegen den System-Vertrauensspeicher.
- **Risiko:** Der HTTPS-Bypass kann den Speech-Key einem nicht vertrauenswürdigen Proxy offenlegen. Positives HTTPS ist keine Aussage zu TLS-Vertrauen, gültigem Key oder Speech/WSS. Bei TLS-Inspection gegebenenfalls Unternehmens-Root-CA/Allowlisting für den nativen Transport erforderlich.
- Separate native Diagnose ohne Capture nutzt denselben `SpeechConfiguration`-Builder wie Aufnahme (`SetProxy`, Endpoint, Sprache, Continuous LID) und verlangt `Connected` plus `SessionStarted` für Recognizer und Transcriber. Credentials nur über child-lokale Env-Variablen, Host/Port über nicht geheime CLI-Args.
- HTTPS und Speech werden parallel geprüft; Gesamterfolg verlangt beide. HTTP 401/403 zählt nur als HTTPS-Erreichbarkeit. DNS/TCP/HTTP jeweils 5 s Timeout; nativer Prozess maximal 45 s ab Spawn, keine garantierte Gesamt-UI-Zeitgrenze.
- Separater Dialog zeigt Schritte/Fehlerdetails nach Abschluss, inklusive String-/Objekt-IPC-Rejections. Schließen beendet den Test nicht; kein Live-Step-Streaming.

**Fortschreibung 2026-11-11:** Beide Dateien sind zu **einer** Datei `meeting-notes.config.json` zusammengeführt (Abschnitte `azure` und `user`), die direkt neben der EXE liegt. Das Speichern eines Abschnitts ersetzt nur diesen; der andere bleibt erhalten. Details siehe [T-103](./specs/T-103-konfiguration-azure-und-user-settings.md), [T-305](./specs/T-305-settings-persistenz-im-tauri-main.md) und [T-506](./specs/T-506-transkript-markdown-export-und-frontmatter.md).

**Validierung:** 12 Browser-UI-Regressionstests, fokussierte TypeScript-/Rust-Prüfungen, Portable-Smoke und nativer lokaler Negativtest erfolgreich. Der positive Corporate-Proxy-/Azure-Test war am 2026-11-12 im Firmennetz erfolgreich; ein eigener WSS-Transport ist weder implementiert noch erforderlich. Siehe [T-304](./specs/T-304-connectivity-diagnose-in-rust.md), [T-306](./specs/T-306-proxy-aware-azure-transport.md) und [T-403](./specs/T-403-settings-dialog-mit-verbindung-testen-button.md).

---

## AD-013 · Pause haelt die Azure-Sitzung, Stop beendet sie (2026-11-13)

**Entscheidung.** Zwei getrennte Zustaende mit klarer Semantik:

- **Pause** (`pause_recording`) laesst die Azure-Sitzung am Leben, speist aber
  kein Audio mehr zu. Der pausierte Abschnitt wird nicht transkribiert, die
  Sprecher-IDs der Sitzung bleiben gueltig, und das Fortsetzen laeuft in
  derselben Sitzung weiter.
- **Stop** (`stop_recording`) beendet die Sitzung endgueltig. Ein Fortsetzen
  ist nicht moeglich; der naechste Start beginnt ein **neues Transkript** mit
  frischer Sprecherbasis (Segmente und Aliase werden zurueckgesetzt).

**Begruendung.** Die gemeldete Fehlzuordnung nach Stop+Start hat ihre Ursache
nicht im Start selbst, sondern im Datenmodell: Azure vergibt die Sprecher-IDs
pro Sitzung neu, das Segment-Payload fuehrte aber keine Session-ID. Dadurch
konnte der UI-Schluessel `source:speaker` nicht zwischen zwei Sitzungen
unterscheiden — der Alias der vorigen Sitzung fiel still auf eine andere
Person, und Final-Segmente wurden ueber die Sitzungsgrenze hinweg
zusammengefuehrt.

Als Fundament fuehrt jedes Segment deshalb `sessionId`; die Identitaet im UI
ist `<sessionId>|<source>:<speaker>`. Alias-Zuordnung und Merge benutzen diese
Identitaet, nie die nackte SDK-ID. Damit ist die Zuordnung auch dann korrekt,
wenn eine Sitzungsgrenze unausweichlich ist (60-Minuten-Limit der
Azure-Verbindung, Reconnect, Absturz).

**Variante der Pause.** Verworfen wurde die reine UI-Pause, bei der das
Transkript im Hintergrund weiterlaeuft: sie wuerde den pausierten Abschnitt
trotzdem aufnehmen und in den Export schreiben. Der Name "Pause" verspricht
das Gegenteil — und nur bei lebender Sitzung ohne Audio-Zufuhr bleiben die
Sprecher-IDs ueberhaupt stabil. Der Preis ist eine Kommandoschale: der
C#-Sidecar las bisher kein stdin (die gesendeten `reset`/`shutdown`-Kommandos
 liefen ins Leere). Sie ist jetzt gebaut und unterstuetzt `pause`, `resume`,
`reset` und `shutdown`.

**Konsequenz fuer den Sidecar.** Waehrend einer Pause wird bewusst *nicht*
neu verbunden: eine Neuverbindung vergibt neue Sprecher-IDs und wuerde genau
das zerstoeren, was die Pause erhalten soll. Ausserhalb der Pause erkennt
der Sidecar eine vom Dienst beendete Sitzung und verbindet sie neu; das UI
baut die Sprecherzuordnung dann sichtbar neu auf.

Siehe [T-507](./specs/T-507-pause-stop-und-sitzungsgebundene-sprecherzuordnung.md).

---

## AD-014 · HTTPS-Diagnose prueft Zertifikate; ein Speichern-Button im Settings-Dialog (2026-11-15)

**Kontext:** Zwei Nutzerwuerche. (a) Die HTTPS-Diagnose ignorierte
Zertifikatspruefungen immer (bewusst unsicher, AD-012) — ein TLS-inspektierender
Proxy konnte dadurch den Speech-Key abfangen. (b) Der Settings-Dialog hatte
zwei Speichern-Buttons in unterschiedlichen Panels ("Einstellungen speichern"
im Allgemein-Bereich, "Azure-Konfiguration speichern" im Azure-Bereich), was
unklar liess, was gespeichert wird.

**Entscheidung — TLS:**
- Die HTTPS-HEAD-Probe in [connectivity.rs](./src-tauri/src/connectivity.rs)
  validiert TLS-Zertifikate **aktiv** gegen den System-Vertrauensspeicher
  (`rustls` mit Platform-Verifier, also der Windows-Zertifikatsspeicher).
  `danger_accept_invalid_certs` ist entfernt.
- Damit gelten fuer HTTPS und den nativen Speech/WSS-Pfad dieselbe
  Vertrauensentscheidung. Bei TLS-Inspection muss das Firmen-Root-CA im
  Windows-Vertrauensspeicher hinterlegt sein — sonst schlaegt die
  HTTPS-Probe fehl. Es gibt keinen Bypass mehr, auf keinem der beiden Pfade.
- Ein positives HTTPS-Ergebnis belegt damit eine vertrauenswuerdige
  TLS-Verbindung, aber weiterhin keine gueltigen Azure-Zugangsdaten.

**Entscheidung — Settings-Dialog:**
- Es gibt genau **einen** Speichern-Button: **Speichern** im Dialog-Footer
  unterhalb der drei Bereiche Allgemein / Azure-Konfiguration / Proxy.
  Die Panels enthalten keine eigenen Speichern-Buttons mehr.
- Der Button schreibt beide Abschnitte der gemeinsamen Datei
  `meeting-notes.config.json`: Benutzereinstellungen zuerst, danach die
  Azure-Konfiguration inklusive Proxy. Die Reihenfolge ist Absicht: beim
  automatischen Oeffnen nach einem Start ohne Azure-Konfiguration darf eine
  noch unvollstaendige Azure-Konfiguration die Sprach-/Geraeteauswahl nicht
  verwerfen.
- Fehler aus beiden Abschnitten werden gemeinsam als Toast und als Hinweis im
  Footer angezeigt; die Fertigmeldung lautet "Einstellungen gespeichert.".

**Entscheidung — Diagnose-Einstufung:**
- Die HTTPS-Probe stuft ihren HTTP-Status nach der Bedeutung ein: `2xx` ist
  Erfolg, `401`/`403` ist eine Warnung (Endpoint erreichbar, Speech-Key fehlt
  oder ist ungueltig — mit entsprechendem Detailhinweis), `407` ist ein Fehler
  (Proxy verlangt Authentifizierung), alle uebrigen Codes sind eine Warnung.
  Vorher wurde alles ausser 401/403 pauschal als „Warnung" etikettiert, also
  auch ein erfolgreiches HTTP 200 — die Step-Zeile widersprach damit dem
  Gesamtstatus „HTTPS: erreichbar".
- Der native Diagnosepfad emittiert **keinen** statischen `speech_tls`-Schritt
  mehr. Die Zertifikatspruefung ist eine feste Eigenschaft des SDK-Pfads und
  keine Messgroesse des Tests; sie aeussert sich ohnehin als Fehler in den
  eigentlichen WSS-Proben, wenn die Kette nicht vertrauenswuerdig ist. Der
  Dialog weist die Pruefung einmal statisch als Hinweis aus.

**Begruendung.** Der TLS-Bypass war eine bewusste Kompromissloesung fuer
restriktive Firmennetze, hat aber das Schlimmste ermoeglicht: Der
Subscription-Key im `Ocp-Apim-Subscription-Key`-Header wurde an einen Proxy
uebergeben, dessen Zertifikat niemand vertraute. Da der native
Speech/WSS-Pfad ohnehin streng prueft, war die Luecke in der Diagnose
inkonsistent — sie lieferte ein positives "HTTPS erreichbar" fuer einen
Transport, den der eigentliche Aufnahmepfad nie nutzen wuerde. Der
System-Vertrauensspeicher loest das praktische Problem (Firmen-Root-CA ist
dort meist ohnehin hinterlegt, weil der native SDK-Pfad es braucht) ohne das
Sicherheitsproblem.

Der eine Speichern-Button macht die Wirkung der Aktion eindeutig: alle drei
Bereiche, ein Vorgang, eine Meldung.

**Validierung:** Rust-Regressionstest `https_probe_rejects_untrusted_certificate`
(startet einen lokalen TLS-Server mit selbstsigniertem Zertifikat und belegt,
dass die Probe es ablehnt), 19 Rust-Tests, Browser-UI-Regressionstests,
TypeScript-Build und Portable-Smoke erfolgreich.

Siehe [T-304](./specs/T-304-connectivity-diagnose-in-rust.md) und
[T-403](./specs/T-403-settings-dialog-mit-verbindung-testen-button.md).

## AD-015 · Aufnahme ueber `WasapiRecorderBuilder` mit messbarem Rueckfall (2026-11-16)

**Kontext:** NAudio 3.3.0 markiert `WasapiCapture` und `WasapiLoopbackCapture`
als obsolet; der Ersatz ist `WasapiRecorderBuilder`. Der Sidecar fuhr bis
2026-11-16 mit `#pragma warning disable CS0618` auf beiden Klassen.

**Entscheidung:** Die Aufnahme laeuft ueber `WasapiRecorder`
(`sidecar/AudioRecorderSource.cs`). Mic und Speaker-Loopback werden ueber
`WasapiRecorderBuilder` geoeffnet; der Loopback bleibt systemweit ueber den
Render-Endpoint (`WithLoopbackCapture()`), **ohne** `WithProcessLoopback` —
sonst gingen fremde Audioquellen verloren.

Der Konvertierungsweg ist zweistufig:
1. **Engine-Modus:** `WithFormat(16 kHz / 16-bit / mono)`; die WASAPI-Engine
   konvertiert im Shared Mode selbst (`AutoConvertPcm | SrcDefaultQuality`,
   identisch zu `WasapiCapture`).
2. **Resampler-Modus:** Kann die Engine nicht auf 16-Bit-PCM konvertieren
   (Float-Mixformat), uebernimmt `MediaFoundationResampler` wie bisher.

Der Uebergang wird **gemessen**, nicht angenommen: `WasapiRecorder.WaveFormat`
liefert das *angeforderte* Format, ein Vergleich waere damit tautologisch.
Stattdessen misst die Quelle die Byte-Rate der gelieferten Frames; weicht sie
mehr als 50 % von der Ziel-Bitrate ab, wird auf den Resampler umgeschaltet.

**Konsequenzen:**
- `WithLowLatency()` bleibt aussen vor: es schliesst `WithFormat()` und
  `WithLoopbackCapture()` aus (Architekturentscheidung, siehe T-509).
- `WithMmcssThreadPriority()` wird **nicht** gesetzt: der Capture-Thread
  schiebt die Frames blockierend in den Azure-PushStream; eine
  Audio-Scheduling-Prioritaet wuerde waehrend dieser Netzwerkwartezeit einen
  MMCSS-Reservierungs-Platz halten. `WasapiCapture` setzte ebenfalls kein
  MMCSS — die Aufnahme bleibt in der Scheduler-Klasse unveraendert.
- `AudioResampler.cs` bleibt bewusst bestehen (Rueckfallpfad), die drei
  ungenutzten Capture-Klassen wurden geloescht.
- `MediaFoundation` wird erst im Rueckfallweg gestartet
  (`MediaFoundationApi.Startup()` unmittelbar vor dem Resampler). Ein blockierendes
  `MFStartup` im Aufnahmepfad wuerde die App haengen; der Engine-Modus (Normalfall)
  fasst MediaFoundation gar nicht an. In nicht-interaktiven Sitzungen blockiert
  die MF-Transform-Erzeugung - Validierungen laufen deshalb mit einem Watchdog und
  melden `SKIPPED` statt zu haengen (2026-11-17).

**Korrektur 2026-11-17:** Die oben beschriebene Byte-Raten-Heuristik war kein
Formatnachweis und ist entfernt. Sporadischer Loopback, Leerlauf und blockierende
Azure-Push-Aufrufe konnten bei korrektem Format eine Rate von nur 297 Byte/s
melden und unnoetig den Resampler aktivieren. Die gepinnte NAudio-Quelle
uebergibt das Zielformat direkt an `IAudioClient.Initialize` mit AutoConvertPcm;
der Rueckfall erfolgt nur bei einem echten Initialisierungsfehler. Ein opt-in
5-s-Test am publizierten Sidecar prueft nativen Loopback-Start/Stop und die
Handshake-Quittung, ohne Mikrofon, Azure oder Audiodateien.

Siehe [T-509](./specs/T-509-audio-capture-auf-wasapirecorderbuilder-umstellen.md).

## AD-016 · Transkription ist eine eigene Achse neben der Diarization (2026-11-16)

**Kontext:** Die Diarization steuert, ob fuer eine Quelle die Sprechererkennung
verwendet wird (je Quelle ein Bool). Martin wollte zusaetzlich waehlen koennen,
**welche Audioquelle ueberhaupt transkribiert** wird - Mic, Speaker oder beides.

**Entscheidung:** Zusaetzlich zu `user.diarization` gibt es `user.transcription`
mit zwei unabhaengigen Booleans (`mic`, `speaker`), Default beide `true`.
Die beiden Achsen bleiben strikt getrennt: eine Quelle kann ohne
Sprechererkennung transkribiert werden, und die Diarization kann fuer eine
weiterhin transkribierte Quelle abgeschaltet sein.

**Konsequenzen im Sidecar:** Eine nicht transkribierte Quelle erzeugt weder
ein Aufnahmegeraet noch einen Azure-Recognizer und wird nicht an Azure gesendet.
Sie **voraussetzt auch kein Geraet** - ohne Speaker-Transkription wird kein
Ausgabegeraet gesucht, sonst waere "nur Mikrofon" auf einem Rechner ohne Ausgabe
nicht moeglich. Beide Quellen ausgeschaltet wird als Konfigurationsfehler mit
Exit-Code 23 abgewiesen, weil dann nichts transkribiert wuerde.

Siehe [T-511](./specs/T-511-transkriptions-quellen-auswaehlen.md).

## AD-017 · Sidecar: Multi-Target net9/net10 mit RollForward, Single-File als Option (2026-11-17)

**Kontext:** Martin frage, ob das Sidecar fuer .NET 8 und .NET 10 gebaut werden
koenne und ob es sich zu einer einzigen Datei mergen lasse.

**Entscheidung:** Der Sidecar wird als Multi-Target `net9.0-windows;net10.0-windows`
mit `RollForward=Major` gefuehrt. .NET 8 ist mit NAudio 3.3.0 **nicht**
erreichbar (NU1202); der Downgrade auf NAudio 2.2.1 wuerde T-509 zuruecknehmen
und ist deshalb bewusst unterblieben. Single-File wird als **Option**
(Umgebungsvariable `MEETING_NOTES_SIDECAR_SINGLE_FILE` im `build.rs`) vorgehalten,
Artefakt bleibt der 21-Dateien-Build, damit der Bundle-Pfad
(Tauri-Resource + `dist-portable.mjs` + Smoke-Test) unberuehrt bleibt.

Der TFM-Schalter `MEETING_NOTES_SIDECAR_TFM` (zulaessig: `net9.0-windows` und
`net10.0-windows`, Standard `net10.0-windows`) wirkt ebenfalls auf den Bundle-Pfad.
Er war zuerst nur als Publish-Skript erreichbar, sodass die net9-Variante nie im
Artefakt ankam — genau diese Inkonsistenz wurde durch den Schalter behoben.

Der Schalter `MEETING_NOTES_SIDECAR_SINGLE_FILE=1` wirkt im `build.rs` auf den
kompletten Tauri-Bundle-Pfad (verifiziert: Portable 23,09 MB ueber 4 Dateien, Smoke
bestanden). `build.rs` leert den Publish-Ordner vorher, damit die Dateien zweier
Varianten nicht gemischt werden.

Siehe [T-512](./specs/T-512-sidecar-targetframeworks-und-single-file.md).

**Fortschreibung 2026-11-17:** Auf Nutzerwunsch ist Single-File jetzt fest im
Tauri-Build und im direkten Publish aktiviert. Die Single-File-Umgebungsvariable
entfaellt. Standard ist eine framework-dependent `MeetingNotes.Sidecar.exe`
mit gebuendelten Abhaengigkeiten; der TFM-Schalter bleibt erhalten.

**Portable-Fortschreibung 2026-11-17:** Der Sidecar liegt direkt neben der
Haupt-EXE, ohne Unterordner. Die Namen sind vereinheitlicht: `MeetingNotes.exe`,
`MeetingNotes.Sidecar.exe`, `MeetingNotes.config.json` und
`MeetingNotes.config.example.json`. Portable-Packing, Tauri-Ressourcen,
Pfadaufloesung und Nachweisskripte verwenden das flache Layout. Alte persoenliche
`meeting-notes.config.json` beim Umstieg umbenennen; das Format bleibt gleich.

**NuGet-Fortschreibung 2026-11-17:** Alle direkten und transitiven Sidecar-Pakete
sind auf latest stable aktualisiert. Die System-Pakete 11.0.0 unterstuetzen
das .NET-9-Ziel nicht mehr offiziell. Auf ausdrueckliche Nutzerentscheidung
entfaellt deshalb `net9.0-windows`; einziges Ziel ist `net10.0-windows`.
`RollForward=Major` und framework-dependent Single-File bleiben unveraendert.
Ein alter .NET-9-TFM-Override wird mit klarer Meldung abgewiesen, nicht ignoriert.
Transitive Versionen sind explizit gepinnt, damit auch sie reproduzierbar auf
dem aktuellen stabilen Stand bleiben.

**Deployment-Fortschreibung 2026-11-17 (AD-006/AD-017):** Auf Nutzerwunsch ist
Self-contained + Kompression + konservatives Trimming der Standard. Die .NET-10-
Runtime wird im Sidecar mitgeliefert, eine Zielsystem-Installation entfaellt.
Sidecar-/Speech-SDK-Assemblies und JSON-Reflection bleiben fuer dynamische
Payloads/native Callbacks erhalten. Warnungen werden nicht unterdrueckt;
Live-Abnahme ist weiter noetig. Zentrale Publish-Einstellungen im C#-Projekt
gelten fuer Tauri und direkten Publish. Die publizierte EXE wird separat getestet;
Deployment-/Smoke-Proben unterscheiden den Self-contained-Build durch defekte
Additional-Deps und ungueltige DOTNET_ROOT-Pfade von framework-dependent Builds.
Gemessen: 14,74 MiB Sidecar / 30,22 MiB Portable.

**Build-Fortschreibung 2026-11-15 (AD-009):** Der direkte `dotnet publish`-Aufruf
bleibt in `build.rs`. Publish-Ausgaben liegen jetzt unter
`src-tauri/target/sidecar-publish/`, .NET-Build-Ausgaben via `--artifacts-path`
unter `src-tauri/target/sidecar-artifacts/`, ausserhalb des ueberwachten
Quellbaums. Tauri-Ressourcen, Entwicklungsaufloesung und Portable-Skripte
verwenden den neuen Pfad. Kein eigener Hash-/Staging-Publisher erforderlich.
Release: `incremental = true`, `debug = false`, `strip = "debuginfo"`.
Debug-Informationen waren bereits standardmaessig deaktiviert; diese explizite
Einstellung ist keine zusaetzliche gemessene Beschleunigung.

## AD-018 · Protokoll-Handshake mit Versionsabgleich (2026-11-17)

**Kontext:** Das JSON-Lines-Protokoll zwischen App und Sidecar (AD-003,
AD-008) hatte keinen Versionsabgleich. Ein Sidecar, der aelter ist als die App,
schickt unerkannte Events, die die App stillschweigend verwirft - im
unguenstigsten Fall werden sie falsch interpretiert. Der Spec T-201 verlangte
einen Handshake, der nie umgesetzt worden war.

**Entscheidung:** Der Sidecar sendet zu Beginn ein `handshake`-Event mit
`protocol_version`, `sidecar_version` und `capabilities`. Der Rust-Main prueft
die Version (`src-tauri/src/protocol.rs`), quittiert mit `handshake-ack` und
beendet den Sidecar bei Inkompatibilitaet (`PROTOCOL_VERSION_MISMATCH`) oder
wenn 15 s kein Handshake kommt (`HANDSHAKE_TIMEOUT`).

Die Protokollversion steht in beiden Seiten: `ProtocolVersion.Current` im
Sidecar, `MIN_PROTOCOL_VERSION` im Rust-Main. Das Zeitfenster ist bewusst
grosszuegig gewaehlt: gemessen sind 164-221 ms bis zum Handshake, ein kalter
Start mit Virenscan kann laenger dauern - ein zu knappes Fenster wuerde einen
korrekt arbeitenden Sidecar grundlos beenden und die Aufnahme abwuergen.

Zusaetzlich werden Malformed-Lines rate-limited geloggt: die erste immer,
danach nur jede 1000.

**Konsequenzen:**
- Der Sidecar laeuft nicht mehr mit einer inkompatiblen App. Das ist der
  Zweck; der Fehlerfall wird aber als Ereignis gemeldet, nicht als Absturz.
- Die Quittung `handshake-ack` geht ueber stdin. Der Sidecar wartet nicht
  darauf - die Quittung ist Teil des Protokolls, keine Sperre.
- Ein automatischer Reconnect bei Sidecar-Crash bleibt bewusst aus: er
  erzeugt eine neue Azure-Sitzung und damit neue Sprecher-IDs (AD-013). Statt
  dessen meldet die App den Crash (persistenter Fehler-Toast).

Siehe [T-201](./specs/T-201-json-lines-protokoll-tauri-zu-sidecar.md).

**Fortschreibung 2026-11-28 (v0.2.0):** Der Versionsabgleich ist streng:
App und Sidecar muessen exakt Protokoll `2.0.0` verwenden, eine aeltere
Version wird abgewiesen. Grund ist die Audioaktivitaetsmeldung, die der
Stille-Stopp braucht; sie gibt es erst ab dieser Version. Die Aenderung
erlaubt bewusst keine Abwaertskompatibilitaet. Die Entscheidung liegt auch in
[T-201](./specs/T-201-json-lines-protokoll-tauri-zu-sidecar.md).

## AD-019 · Latenzmessung als Stufenmessung im Sidecar (2026-11-17)

**Kontext:** Die Abnahme verlangt eine End-to-End-Latenz (< 5 s). Bisher gab es
weder eine Messung noch einen Nachweis. Die Kette hat fuenf Uebergaenge, und
nur die Gesamtzahl zu kennen sagt nicht, wo der Engpass liegt.

**Entscheidung:** Die Kette wird an jedem Uebergang gemessen - additiv und ohne
Eingriff in das Laufzeitverhalten:

| Stufe | Feld | Ort |
|---|---|---|
| WASAPI-Puffer -> Callback | `captureLatencyMs` | Sidecar (NAudio) |
| Callback -> Azure-PushStream | `sidecarToPushMs` | Sidecar (`PushFrame`) |
| Azure-Roundtrip -> Sidecar-Event | `azureToEventMs` | Sidecar (`EmitTranscript`) |
| Sidecar-Event -> Tauri-Main | `pipeToEventMs` | Rust (`latency::enrich`) |
| Summe bis zum Tauri-Event | `totalMs` | Rust |

Der Renderer-Paint ist von aussen nicht messbar; die Kette endet am
Tauri-Event. Das ist eine dokumentierte Obergrenze, kein Messfehler.

Messzeilen entstehen nur, wenn `MEETING_NOTES_LATENCY_LOG` gesetzt ist - im
Normalbetrieb also ohne Zusatzkosten. `scripts/measure-latency-tauri.mjs`
sammelt sie, wertet P50/P95/P99 (Nearest-Rank) aus und schreibt
`context/latency-report.md` (gitignoriert, weil die Messung maschinenspezifisch
ist).

**Konsequenzen:**
- Der Sidecar fuehrt Zeitstempel im Transkript-Payload; der TS-Contract
  enthaelt das optionale `latency`-Objekt.
- Jede Aenderung an der Aufnahme- oder Transkriptpipeline kann die Latenz
  verschieben, ohne dass ein Test anschlaegt. Deshalb ist die Messung ein
  eigenes Werkzeug und kein Testfall.
- Der Aufnahmezeitpunkt muss im Renderer sichtbar bleiben, sonst entsteht die
  Restzeit ohne Signal.

Siehe [T-502](./specs/T-502-latency-messung.md).

## AD-020 - Automatischer Stop ueber Audio-Session-Ende (18.11.2026)

**Kontext:** Martin fragt nach dem Gegenstueck zum Audio-Erkennungsereignis.
`IAudioSessionEventsHandler.OnStateChanged` liefert Active/Inactive/Expired;
`OnSessionDisconnected` meldet eine getrennte Sitzung. Der Mikrofon-Test
bestaetigt Active -> Inactive. Das ist ein Session-Signal, kein sicherer Call-Status.

**Umsetzung:** Core-Audio-Session-Instanzen werden pro Prozess zusammengefasst,
auch wenn sie vor dem Detektorstart existieren. Start erst bei Active; Ende
nur, wenn alle Capture-/Render-Sessions des Prozesses inaktiv sind. Als
reversibler Implementierungsdefault gilt eine **3-s-Schonfrist** (keine von
Martin vorgegebene Zeit). Neue Aktivitaet entwertet den Ende-Kandidaten.
Manuelle Aufnahmen bleiben unangetastet; der normale Stop-/Export-Pfad wird
nur fuer den passenden automatischen Ursprung aufgerufen. Start/Stop/Pause/
Resume teilen eine Lifecycle-Sperre; Detektor-Events werden geordnet verarbeitet.

**Grenzen:** Keine Pegel-/Stille-Erkennung, kein Kalender, kein Fenster-Fallback.
Echte Teams-/Zoom-Streams koennen nach Meeting-Ende aktiv bleiben oder mitten
im Meeting laenger unterbrochen werden. Zielrechner-Abnahme bleibt offen.
COM-Callback-Metadaten von NAudio.Wasapi werden beim Trimming konservativ erhalten.

Siehe [T-513](./specs/T-513-automatische-meeting-erkennung-und-auto-start.md).

## AD-021 - Automatische Aufnahme und Tray-Minimierung standardmaessig an (18.11.2026)

**Vorgabe von Martin:** Auto capture, Auto stop und Schliessen in den Systray
sollen standardmaessig aktiv sein; anschliessend neue Version taggen und dokumentieren.

**Umsetzung ab v0.1.2:** `user.autoStart.enabled` und
`user.window.minimizeToTrayOnClose` erhalten Default **true** in Rust, TypeScript
und Beispielconfig. Auto-Start und passender Session-Ende-Stop nutzen weiterhin
dieselbe Achse, keinen neuen separaten Stop-Schalter. Fehlende/teilweise Felder
uebernehmen den neuen Default. Bereits explizit gespeichertes **false bleibt erhalten**
(keine Zwangsmigration persoenlicher Configs).

**Unveraendert:** Ohne vollstaendige Azure-Konfiguration keine automatische Aufnahme;
manuelle Aufnahmen werden nicht automatisch beendet. Session-Ende bleibt eine
Heuristik mit 3-s-Schonfrist. Tray-Beenden beendet die App unabhaengig von der
Minimierungsoption. Kein Kalender und kein neuer Fenster-Fallback.

**Versionierung:** Anwendung, Lockfiles, Tauri-Config und Sidecar-Version werden auf
0.1.2 gesetzt. IPC-Protokoll bleibt 1.0.0. Annotierter Tag `v0.1.2` nach Build/Test
auf dem dokumentierten Commit; eine zusaetzliche GitHub-Release-Veroeffentlichung
ist von diesem Tag getrennt.

## AD-022 - Englisch nach Zielgruppe, nicht nach Dateityp (20.11.2026)

**Vorgabe von Martin:** Die gesamte UI und alle Meldungen sowie README,
GitHub-Texte und Endanwender-Dokumentation werden englisch. Specs und
Agenten-Dokumentation duerfen deutsch bleiben.

**Entscheidung:** Nutzer-facing Labels, Accessibility-Texte, Fehler-/Recovery-
Hinweise, Tray-Texte, Diagnosemeldungen und oeffentliche Dokumentation sind
englisch. Bestehende GitHub-Release-Notizen werden nur uebersetzt; ihre
historischen Anforderungen und Abnahmegrenzen bleiben erhalten. Quellcode-
Kommentare und interne Specs bleiben deutsch.

**Unveraendert:** Konfigurations-/Protokollschluessel, Fehlercodes und Dateinamen.
Die primaere Transkriptionssprache bleibt standardmaessig `de-DE`; UI-Sprache
und Transkriptionssprache sind unabhaengig. Anzeigeformatierung nutzt `en-US`.
Keine neue Lokalisierungsbibliothek oder Sprachauswahl fuer die UI.

**Nachweis:** [T-516](./specs/T-516-englische-oberflaeche-und-oeffentliche-doku.md),
neue englische Screenshots und Release 0.1.4 nach erfolgreicher Verifikation.

## AD-023 - Gemeinsames Speaker-Setting ohne Rollback (2026-11-25)

**Entscheidung:** Ab v0.1.9 wird `user.diarization` als gemeinsamer Boolean gespeichert. Legacy-Werte werden beim Upgrade gelesen und per ODER vereinigt. Fuer aeltere Versionen wird kein Rueckschreiben oder kompatibles Zweitformat implementiert: Rollback ist nicht vorgesehen. Der Breaking Change, die Wirkung einer gemischten Alt-Einstellung und der Hinweis zur Config-Sicherung stehen im [Changelog](./CHANGELOG.md) und in [T-103](./specs/T-103-konfiguration-azure-und-user-settings.md).

## AD-024 - Lokale Aufnahme und Dateitranskription trennen (2026-11-28)

**Entscheidung:** Lokale Aufnahme benoetigt keinen Speech-Provider und erhaelt getrennte WAV-Spuren mit gemeinsamem Zeitanker. Dateitranskription ist ein ausdruecklicher Auftrag mit eigenen Modelloptionen und optionalem Azure-Dateiendpunkt; ein Azure-Upload braucht Bestaetigung. Live-Konfiguration und bereits gespeicherte WAVs werden dadurch nicht ersetzt. Umsetzung und offene Abnahmen: [T-525](./specs/T-525-batch-transkription-und-lokale-aufnahme.md).

## AD-025 - Sicherheits-Pins und Update-Politik fuer Abhaengigkeiten (19.12.2026)

**Vorgabe von Martin:** Alle Abhaengigkeiten aktualisieren, pruefen und ohne
neues Release committen.

**Entscheidung:** Die Abhaengigkeiten werden auf die jeweils aktuelle stabile
Version innerhalb der bestehenden Major-Version gehoben. Transitive
.NET-Pakete bleiben explizit gepinnt, `System.Text.Json` wird wegen
[GHSA-jhxf-6qff-p2jg](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) und
[GHSA-mr7c-36pq-2g89](https://github.com/advisories/GHSA-mr7c-36pq-2g89) auf
11.0.1 festgeschrieben. NAudio 3.4.0 wird mitgenommen, weil die
Sidecar-Validierung (802 Assertions) den Capture-Pfad abdeckt; eine
Hardware-Abnahme bleibt davon unberuehrt.

**MSRV und CI-Pin:** Die CI prueft mit Rust **1.100.1** (stable); der Pin in
`.github/workflows/ci.yml` (zwei Jobs) und `release.yml` ist entsprechend
von 1.96.0 auf 1.100.1 angehoben. Die deklarierte MSRV in
`src-tauri/Cargo.toml` folgt der hoechsten MSRV der Abhaengigkeiten:
`tauri-plugin-dialog` 2.9.0 verlangt Rust 1.94, damit steht dort jetzt
`rust-version = "1.94"`. Der STT-Worker bleibt bei 1.90 (hoechste
Abhaengigkeit: transcribe-cpp 1.82). Die aktualisierten Lockfiles werden mit
genau der CI-Toolchain geprueft (`cargo check --locked`,
`cargo clippy --all-targets -- -D warnings`, `cargo test`), damit die CI
nicht eine andere Toolchain als das Projekt sieht. Die Toolchain 1.96.0 war
lokal unvollstaendig installiert (kein Manifest, rustfmt und clippy fehlten)
und wurde neu installiert.

**Verifiziert am 19.12.2026:** `npm run typecheck`, `npm run lint`,
160 Node-Tests, `npm run check:specs`, `dotnet format --verify-no-changes`,
Sidecar-Build ohne Warnungen, 802 Sidecar-Assertions, `cargo check`,
`cargo clippy`, `cargo test` (96 Tests) und `cargo check` fuer den
STT-Worker - jeweils mit Rust 1.96.0 und anschliessend mit der neuen
CI-Toolchain 1.100.1 wiederholt. `dotnet list package --vulnerable`
meldet keine anfaelligen Pakete. Kein Release, kein Tag.

## Historische Entscheidungsfragen

| # | Frage | Status |
|---|---|---|
| OQ-1 | Soll der Sidecar-EXE-Name gleich bleiben (`MeetingNotes.Sidecar.exe`) oder umbenannt werden (`MeetingNotes.AudioService.exe` o. ä.)? | Der Portable-Build verwendet weiterhin `MeetingNotes.Sidecar.exe` ([T-504](./specs/T-504-portable-build.md)). |
| OQ-2 | ~~Soll es eine **separate Named Pipe für Commands** geben oder gehen Commands via stdin an den Sidecar?~~ | **Entschieden 2026-06-25:** Named Pipe entfällt komplett. Commands gehen via stdin an den Sidecar, Events via stdout zurück. Siehe AD-008 und `specs/T-201`. |
| OQ-3 | Wo wird das Azure-Speech-Modell konfiguriert (Default vs. Custom-Speech)? Heute gibt es dafür keine UI. | unverändert zum `meeting-notes`-Stand: keine UI |
| OQ-4 | ~~Soll die Tauri-App macOS-/Linux-Builds vorbereiten oder hardcoded Windows-only sein?~~ | **Entschieden 2026-06-25:** Hardcoded Windows-only. macOS/Linux-Builds werden **nicht** vorbereitet — kein Cross-Compile, keine plattformneutralen Pfade in Build-/Run-Skripten, `tauri.conf.json` ohne `targets`-MacOS/Linux-Definition. |
