# T-508: Abhaengigkeiten, Laufzeit und Referenzen aktualisieren

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-101, T-200, T-202, T-204, T-207, T-301, T-503

## Goal
Alle Pakete und Laufzeit-Referenzen des Projekts auf den aktuellen Stand bringen,
ohne das Verhalten der Anwendung zu aendern. Kein Feature soll dabei entstehen —
die Aufnahme- und Transkriptionslogik bleibt unveraendert.

## Paketstand v0.2.0 (28.11.2026)

- npm: `@tauri-apps/cli` 2.12.6, `@types/node` 26.6.11, `@types/react` 19.3.3, Vite 8.4.0 und aktualisierte transitive Pakete. `npm audit` meldete beim Update keine Schwachstellen; die Meldung vom 18.11.2026 ist damit historisch.
- Cargo: `tauri` 2.12.7, `tauri-build` 2.7.6, `url` 2.5.9 und `uuid` 1.29.3 in `Cargo.lock`. `generic-array` und drei aeltere TOML-Eintraege bleiben wegen transitiver Versionsgrenzen gebunden.
- NuGet: `System.Speech` 11.0.0 liefert .NET-10- und Windows-Runtime-Assets. Die uebrigen direkt referenzierten Pakete waren zum Abrufzeitpunkt bereits aktuell; Ziel bleibt `net10.0-windows`.
- GitHub Actions: Checkout 7.0.1, Setup Node 7.1.0, Setup .NET 6.1.0, Cache 6.1.0, Upload Artifact 7.0.2. Beleg fuer die Versionen: Manifeste, Lockfiles und `.github/workflows/release.yml`.

## Done When
- [x] **npm:** React und React-Doma auf 19.3.1, `@types/react`/`@types/react-dom` auf 19.3.0, Beleg: package.json (React 19.3.1, @types/react 19.3.0, @types/react-dom 19.3.0).
  `@vitejs/plugin-react` auf 6.3.0, Vite auf 8.3.8, Playwright auf 1.65.0,
  `@tauri-apps/api` und `@tauri-apps/cli` auf 2.12.4, `@types/node` auf 26.6.6.
  `npm audit` meldet **0 Vulnerabilities** (Stand der Pruefung am 2026-11-13).
  **Nachtrag 2026-11-18:** Der damalige Befund gilt nicht mehr - `npm audit`
  meldet heute **5 high severity** ueber die Kette `vite` -> `tinyglobby` -> `fdir`
  -> `picomatch` (Advisory [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf),
  betroffen ist `picomatch` <= 4.0.7; installiert ist 4.0.7). Die Meldung ist
  **keine Regression** aus einem spaeteren Commit - der Lockfile von `f32737b`
  meldet dieselben 5. Betroffen ist nur die Build-Toolchain, nicht das
  ausgelieferte Produkt. Ein `picomatch`-Override auf 4.0.7 raeumt die Meldung
  nicht ab, und `npm audit fix --force` wuerde Vite auf 6.2.7 downgraden - beide
  Wege sind unbrauchbar. **Entscheidung vom 2026-11-18:** es wird auf ein
  Vite-Update gewartet, das die Luecke schliesst. Ein Waechter
  (`scripts/watch-vite-audit-fix.js` im OpenClaw-Workspace) meldet sich, sobald
  eine neue stabile Vite-Version erscheint oder `picomatch` den Advisory-Bereich
  verlaesst.
- [x] **TypeScript 7.0.2:** `baseUrl` ist in TS 7 entfernt, die Pfade sind jetzt Beleg: tests/startup-ui.test.mjs (baseUrl) (geprueft).
  relativ (`./src/shared/*`). Der Typecheck laeuft fehlerfrei durch.
- [x] **.NET:** Ziel-Framework von `net8.0-windows` auf **`net10.0-windows`**. Beleg: sidecar/MeetingNotes.Sidecar.csproj (net10.0-windows; das optionale net9.0-Ziel wurde beim neuesten NuGet-Update auf Nutzerwunsch entfernt).
  .NET 8 ist seit 10.11.2026 aus der Unterstuetzung; .NET 10 ist die aktuelle LTS.
  `scripts/clean-sidecar.mjs` und `src-tauri/src/sidecar.rs` (Dev-Pfad) sind
  mitgezogen.
- [x] **NuGet:** `Microsoft.CognitiveServices.Speech` 1.44.0 -> **1.53.1**, Beleg: sidecar/MeetingNotes.Sidecar.csproj; `dotnet list package --outdated --include-transitive` meldet keine Updates fuer Sidecar und Validation.
  NAudio 2.2.1 -> **3.3.0**.
- [x] **NAudio-3.x-Anpassungen:** `IWaveProvider.Read` ist jetzt span-basiert Beleg: sidecar/AudioResampler.cs (IWaveProvider.Read) (geprueft).
  (`Read(Span<byte>)`) statt `Read(byte[], int, int)` — betrifft `AudioResampler`
  und die `DrainResampled`-Helfer in `Program.cs`. `MMDevice.AudioClient` ist
  obsolet und wurde durch `CreateAudioClient()` ersetzt.
- [x] **Rust:** `reqwest` 0.12 -> **0.13** (Feature `rustls-tls` heisst dort Beleg: src-tauri/src/connectivity.rs (reqwest) (geprueft).
  `rustls`), `thiserror` 1 -> **2**, `rust-version` 1.77.2 -> **1.90** (tauri 2.12
  verlangt MSRV 1.90). `Cargo.lock` und `package-lock.json` sind mitgezogen.
- [x] **Doku:** Alle Versionsangaben in `README.md`, `SPEC.md`, `AGENTS.md`, Beleg: README.md, SPEC.md (SPEC.md), AGENTS.md (AGENTS.md) (geprueft).
  `DECISIONS.md` und den Specs T-204, T-205, T-207, T-306, T-504 sind aktualisiert.

## Approach
- Die Aktualisierung lief paketweise, damit jede Familie separat verifizierbar war:
  npm -> TypeScript -> .NET/NuGet -> Rust.
- **TypeScript 7** verlangt zwei Anpassungen: `baseUrl` wurde entfernt (TS7-Fehler
  TS5102) und `paths` muessen relativ sein (TS5090). Beide sind in
  `tsconfig.json` korrigiert.
- **NAudio 3.x** ist ein echter API-Bruch, kein Konfigurationswechsel. Die neue
  Signatur wurde per Reflection gegen die installierte DLL ermittelt, nicht geraten:
  `MediaFoundationTransform.Read(Span<byte>)` und `MMDevice.CreateAudioClient()`.
- **Rust `reqwest` 0.13** hat das TLS-Feature umbenannt (`rustls-tls` -> `rustls`).
  Die Diagnose zeigte `unrecognized feature for crate reqwest: rustls-tls`.
  - Die beiden in NAudio 3.x als obsolet markierten Capture-Klassen
    (`WasapiCapture`, `WasapiLoopbackCapture`) blieben zum Zeitpunkt dieser
    Aktualisierung mit `#pragma warning disable` im Einsatz. Die empfohlene
    Alternative `WasapiRecorderBuilder` war ein eigener Schritt — **kein Teil
    dieser Aktualisierung**; sie ist in T-509 umgesetzt (2026-11-16) und die
    Pragma entfaellt.
    Per Reflection gegen die installierte NAudio-Wasapi-3.3.0-DLL verifiziert:
  **beide** Wege weiter — das `DataAvailable`-Event (jetzt `ReadOnlySpan<byte>`,
  Zero-Copy) **und** `CaptureAsync` (`IAsyncEnumerable`). Der Umstieg ist damit
  kein Modellwechsel, sondern eine API-Ersetzung; Aufwand siehe unten.

## Aufwandschaetzung: Umstellung auf `WasapiRecorderBuilder`

*Ermittelt am 2026-11-13 gegen die installierte NAudio-Wasapi-3.3.0-DLL und die
NAudio-Doku — nicht geschaetzt, sondern am Code und an der API gemessen.*

- **Betroffen:** die aktive Capture-Pipeline in `sidecar/Program.cs`
  (≈ 95 Zeilen: 2× Capture, 2× `DataAvailable`, `BufferedWaveProvider`,
  `MediaFoundationResampler`, `DrainResampled`) plus `AudioResampler.cs`.
  - **Kostenlos mit erledigt:** `MicCaptureClient` und `LoopbackCaptureClient` hatten
    **0 externe Verwendungen** — die Pipeline lag komplett inline in
    `Program.cs`. Ihre Entfernung ist reine Aufräumarbeit (in T-509 erfolgt).
- **`WithLoopbackCapture()`** ersetzt `WasapiLoopbackCapture` 1:1 mit gleicher
  Semantik (Events nur während tatsächlicher Audioausgabe).
- **`WithFormat(new WaveFormat(16000, 16, 1))`** lässt die WASAPI-Engine im
  Shared Mode selbst konvertieren; damit entfallen `BufferedWaveProvider` und
  `MediaFoundationResampler` samt `DrainResampled`.
- **Offener Punkt (der einzige echte unknown Faktor):** Shared Mode konvertiert
  nur 16-Bit-PCM. Liefert das Mic Float-Samples, ist dieser Weg nicht
  anwendbar, dann bliebe `MediaFoundationResampler` und der Aufwand stiege auf
  ≈ 1,5 Tage.
- **Blocker fuer die Verifikation:** Auf dieser Maschine meldet `--list-devices`
  **keine** Aufnahme- und keine Ausgabegeräte. Den Konvertierungsweg kann nur
  ein Rechner mit echtem Mic und Loopback belegen.
- **`WithLowLatency()`** wäre die Gegenmassnahme zum Latenzziel (< 5 s, T-502),
  schliesst aber `WithFormat` aus — Mic und Loopback wuerden dann
  unterschiedlich behandelt. Das ist eine Architekturentscheidung, kein
  Refactor.

**Summe:** ≈ 1 Tag Code (Pipeline-Umbau, Resampler-Entfall, Aufräumen, Tests)
plus ein Verifikationsfenster mit Audio-Hardware.

## Nachtrag 2026-12-19: Komplett-Update mit Sicherheits-Pin

Nach Nutzerwunsch wurden alle Abhaengigkeiten auf die aktuelle stabile Version
gehoeben, geprueft und ohne neues Release committed (Entscheidung und Beleg in
[AD-025](../DECISIONS.md)).

- **npm:** `npm update` (TypeScript 7.1.2, Vite 8.4.4, `@tauri-apps/cli`
  2.13.1, `@tauri-apps/api` 2.13.0, `@tauri-apps/plugin-dialog` 2.9.0,
  Playwright 1.66.1, `@vitejs/plugin-react` 6.3.1, `@types/node` 26.6.12,
  `@types/react` 19.3.4), Biome von 2.6.9 auf 2.6.11 mit angepasstem
  Schema-Verweis in `biome.json`. `npm outdated` meldet nichts mehr,
  `npm audit` 0 Vulnerabilities.
- **Cargo:** `cargo update` in `src-tauri` (tauri 2.13.1, tauri-build 2.8.1,
  tauri-runtime 2.13.1, wry 0.58.2, tray-icon 0.27.0, rustls 0.23.49 u.a.) und
  im `stt-worker` (cc 1.15.0).
- **NuGet:** NAudio 3.4.0, `System.Speech` 11.0.1,
  `Microsoft.CognitiveServices.Speech` 1.53.2, `Azure.Core` 1.65.1,
  `Microsoft.IdentityModel.Abstractions` 8.25.0, `System.ClientModel` 1.18.0
  sowie die System-/Microsoft.Extensions-Pakete auf 11.0.1.
- **Sicherheits-Pin:** `System.Text.Json` 11.0.0 -> **11.0.1** (NU1903,
  GHSA-jhxf-6qff-p2jg und GHSA-mr7c-36pq-2g89). `dotnet list package
  --vulnerable --include-transitive` meldet danach keine anfaelligen Pakete.
- **Code-Anpassung:** rustls 0.23.49 hat `ServerConfig::builder()`
  deprecated; der HTTPS-Regressions-test in `src-tauri/src/connectivity.rs`
  setzt Provider und Protokollversionen jetzt explizit. Der Clippy von Rust 1.100 warnt bei `chunks_exact` (clippy::chunks_exact_to_as_chunks); `stt-worker/src/audio.rs` nutzt deshalb `chunks` (die Laenge ist dort bereits auf gerade geprueft).

**Verifiziert (19.12.2026):** Typecheck, Biome-Lint, 160 Node-Tests,
Spec-Konsistenz, `dotnet format --verify-no-changes`, Sidecar-Build mit
0 Warnungen, 802 Sidecar-Assertions (MediaFoundation-Stichprobe SKIPPED),
`cargo check`, `cargo clippy --all-targets -- -D warnings` und `cargo test`
(96 Tests) fuer `src-tauri` sowie `cargo check`, Clippy, Tests und
Release-Build fuer den STT-Worker. Kein Release, kein Tag.

**Nachtrag Toolchain (19.12.2026):** Der CI-Pin fuer Rust wurde von 1.96.0
auf **1.100.1** (stable) angehoben - `ci.yml` (Rust-Job und STT-Worker-Job)
und `release.yml`. Die deklarierte MSRV in `src-tauri/Cargo.toml` folgt der
hoechsten Abhaengigkeit: `tauri-plugin-dialog` 2.9.0 verlangt Rust 1.94,
damit `rust-version = "1.94"`. Der STT-Worker bleibt bei 1.90. Alle
Rust-Pruefungen wurden mit 1.96.0 und mit 1.100.1 ausgefuehrt; die CI-Jobs
(`cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`,
`cargo test --locked`, Release-Build des STT-Workers) sind lokal mit 1.100.1
nachgefahren.

## Offene Punkte
- **Zielsystem braucht jetzt .NET 10 Runtime** (win-x64) statt .NET 8. Das ist
  eine Anforderung an die Zielmaschine und muss beim Clean-Machine-Deployment
  (siehe T-504) beruecksichtigt werden.
- Die Umstellung des Audio-Captures auf `WasapiRecorderBuilder` bleibt offen;
  Plan und Verifikationsprozedur siehe [T-509](./T-509-audio-capture-auf-wasapirecorderbuilder-umstellen.md).
- Die Node-Toolchain-Kette (Node 26, TypeScript 7, Vite 8.3) ist lokal verifiziert;
  ein Nachweis auf einem frischen System steht aus.

## Log
- 2026-11-17: Alle NuGet-Abhaengigkeiten einschliesslich transitiver Pakete auf latest stable aktualisiert: Speech 1.53.1, Azure.Core 1.65.0, System.ClientModel 1.17.0, Microsoft.IdentityModel.Abstractions 8.23.0 sowie System-/Microsoft.Extensions-Pakete 11.0.0. NAudio 3.3.0 ist weiterhin aktuell. Nach 7 TFM-Kompatibilitaetswarnungen ist das optionale .NET-9-Ziel auf ausdrueckliche Nutzerentscheidung entfernt; .NET 10 bleibt das Ziel. Transitive Versionen sind explizit im Projekt gepinnt. Verifiziert: Build 0 Warnungen / 0 Fehler, 508 Sidecar-Assertions (Resampler-Hardwareprobe mit bestehendem 10-s-Zeitlimit SKIPPED), Single-File-Publish und `--list-devices` erfolgreich, keine veralteten Pakete in Sidecar und Validation. Bestehendes Portable nicht neu gepackt.
- 2026-11-13: Alle Referenzen und Pakete aktualisiert (npm, TypeScript 7, .NET 10,
- 2026-11-16: Git-Sync mit `origin/main` (Commits `107265c`, `8238bc5`): Fast-forward ohne Konflikte. Enthommen: Compact-Console-UI (Renderer-Grundriss neu, `Icon.tsx`), bereinigte Toolchain-Skripte (`check-toolchain.ps1`, `setup-toolchain.ps1`, `run-with-toolchain.ps1`) und die Build-Umstellung auf `src-tauri/target/sidecar-publish/` bzw. `sidecar-artifacts`. T-507 (Pause/Stop, sessionsichere Sprecherzuordnung) sowie T-508/T-509 sind vollstaendig erhalten. Portable neu gebaut: Haupt-EXE 15.47 MB, Sidecar 7.61 MB (21 Dateien), Gesamt 23.08 MB / 24 Dateien / 23 SHA256-Summen (lokaler Rebuild nach dem Sync; README nennt fuer den Console-Design-Build 23,02 MB — zwei verifizierte Messungen derselben Quelle). Verifiziert: 62 Node-Tests, 21 Rust-Tests, 467 C#-Assertions, Release-Build und Smoke-Test gruen.
  NAudio 3.3.0, Speech SDK 1.53.0, reqwest 0.13, thiserror 2). NAudio-3.x-API-Bruch
  (span-basiertes `IWaveProvider.Read`, obsoletes `MMDevice.AudioClient`) per
  Reflection ermittelt und angepasst. Verifiziert: 51 Node-Tests, 18 Rust-Tests,
  467 C#-Assertions, TypeScript-/Vite-/.NET-/Release-Build gruen, Portable-Distribution
  **23.50 MB / 27 Dateien** mit **26/26** SHA256-Summen.
