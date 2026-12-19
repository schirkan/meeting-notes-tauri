# T-526: Lint-Tooling und Formatierung fuer TypeScript, Rust und C#

## Kontext
Status: umgesetzt
Prioritaet: medium
Abhaengigkeiten: T-503, T-515

Bis zu dieser Aufgabe war fuer keine der drei Sprachen ein Linter oder Formatter
konfiguriert. TypeScript wurde nur mit `tsc --noEmit` geprueft (`strict: true`);
unbenutzte Importe, Lokalvariablen und Parameter meldete der Compiler nicht.
Rust hatte weder `clippy.toml` noch `rustfmt.toml` und kein `[lints]`-Abschnitt in
der `Cargo.toml`; die Rust-Tests liefen ausschliesslich lokal. Die C#-Seite hatte
weder `.editorconfig` noch StyleCop-Regeln, und `TreatWarningsAsErrors` war nicht
gesetzt. Der einzige Workflow (`release.yml`) pruefte Typecheck und Node-Tests -
Rust und C# wurden in der CI nicht geprueft.

**Entscheidung:** Die Standards der jeweiligen Sprache statt eines Framework-
Dschungels: Biome fuer TypeScript, rustfmt und Clippy fuer Rust, `dotnet format`
mit `.editorconfig` fuer C#. ESLint wurde verworfen, weil die aktuelle
`typescript-eslint`-Version TypeScript 7 nicht unterstuetzt (Peer-Bereich
`>=4.8.4 <6.1.0`), das Projekt aber TypeScript 7.0.2 nutzt.

**Formatierung:** Rust und C# werden formatiert, und die Formatierung wird
erzwungen. TypeScript wird nur gelintet: das Projekt hat keinen Formatter-
Standard, und eine automatische Normalisierung haette 44 Dateien ohne
Verhaltensaenderung geaendert. Das ist bewusst entschieden und in `biome.json`
(`formatter.enabled: false`) festgehalten.

## Done When
- [x] **TypeScript-Lint**: `npm run lint` laeuft mit Biome 2.6.9 und ist gruen. Beleg: `biome.json`, `package.json` (Skript `lint`); `npx biome lint .` meldet "Checked 47 files ... No fixes applied" ohne Befund. Die Befunde des ersten Laufs (ungenutzte Importe und Parameter, `any`-Variablen, Index als React-Key, Non-Null-Assertion, Regex mit zwei Leerzeichen, unnoetiger Leer-Export) sind im Code behoben, nicht durch Abschalten der Regeln.
- [x] **TypeScript-Typpruefung**: `npm run typecheck` meldet mit `strict`, `noUnusedLocals` und `noUnusedParameters` keine Fehler. Beleg: `tsconfig.json` (drei zusaetzliche Optionen); `npx tsc --noEmit` Exitcode 0.
- [x] **Rust-Clippy**: `cargo clippy --locked --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` ist gruen. Beleg: die acht Befunde - unnoetige Borrows in `commands.rs` und `connectivity.rs`, `assert_eq!` mit Literal-Bool, manueller Bereichscheck in `latency.rs`, `Default` von Hand in `settings.rs`, manuelles `is_multiple_of` in `state.rs`, Testmodul vor Code in `sidecar.rs` - sind behoben. Ein neunter Befund kam erst aus der CI: Clippy 1.100 meldet `chunks_exact_mut` mit konstanter Chunk-Groesse in `tray.rs`; dort steht jetzt `as_chunks_mut::<4>().0`.
- [x] **Rust-Formatierung**: `cargo fmt --manifest-path src-tauri\Cargo.toml -- --check` ist gruen. Beleg: die Normalisierung der 13 betroffenen Dateien liegt in einem eigenen Commit, damit die inhaltlichen Clippy-Korrekturen sichtbar bleiben.
- [x] **C#-Formatierung**: `dotnet format sidecar\MeetingNotes.Sidecar.csproj --verify-no-changes` und dieselbe Pruefung fuer das Validation-Projekt sind gruen. Beleg: `.editorconfig` (4 Leerzeichen fuer `.cs`, utf-8, finaler Zeilenumbruch, kein Trailing Whitespace); die neun Whitespace-Befunde - zwei in `SpeechConnectivityDiagnostic.cs`, sieben in `StereoAudioMux.cs` - sind behoben, ebenso die Befunde in `sidecar/Validation/`.
- [x] **CI-Gatter**: `.github/workflows/ci.yml` prueft bei jedem Push auf `main` und jedem Pull Request TypeScript (Biome, `tsc`, Node-Tests), Rust (rustfmt, Clippy, `cargo test`) und C# (`dotnet format`, `dotnet build`). Beleg: Workflow mit den Jobs `node`, `rust`, `csharp` und `sidecar` (die Sidecar-Validierung, siehe [T-527](./T-527-sidecar-testabdeckung-und-ci.md)); GitHub-Actions-Lauf `46327817879` vom 30.11.2026 ist vollstaendig gruen (TypeScript 1m46s, C# 1m07s, Rust 7m34s). Die beiden vorherigen Laeufe `46326733008` und `46327034069` zeigten die Luecken, die daraufhin behoben wurden.
- [x] **Release-Gatter**: Der Release-Workflow bricht bei Lint- oder Formatfehlern ab, bevor er ein ZIP veroeffentlicht. Beleg: `.github/workflows/release.yml`, Schritt "Lint and format checks"; aeltere Tags ohne das Tooling ueberspringen die Pruefung bewusst, damit ein Nachlauf alter Releases moeglich bleibt.
- [x] **Doku**: `npm run lint` ist eingerichtet, damit ist der offene Punkt aus [T-503](./T-503-distribution-und-build-skripte.md) geschlossen. Beleg: `README.md` (Abschnitt "Linting and formatting"), `AGENTS.md` (Befehlstabelle und CI/CD), `CHANGELOG.md`.

## Approach
- **Biome statt ESLint**: ein Werkzeug fuer Lint und Import-Ordnung statt zweier
  Pakete mit Versionskonflikt. Der Regelumfang ist kuratiert: Regeln, die nur
  Geschmack betreffen (Accessibility-Aktionen auf statischen Elementen,
  `useTemplate`, `useDomNodeTextContent`) sind aus, damit der Lint ueber echte
  Fehler entscheidet.
- **TypeScript-Formatierung bleibt aus**: Der Bestand hat keine gemeinsame
  Formatvorlage. Ein Formatter-Lauf aendert 44 von 47 Dateien, ohne Verhalten zu
  verbessern - das waere eine ungefragte Formatierungsrunde im Release-Stand
  0.2.0. `biome.json` schaltet den Formatter deshalb aus; wer formatieren will,
  nutzt `biome format` bewusst als Einzelaktion.
- **rustfmt als eigener Commit**: Die Normalisierung betrifft 13 Dateien. Als
  eigener Commit bleibt sie von den inhaltlichen Aenderungen trennbar.
- **`.editorconfig` minimal**: nur Einrueckung, Zeilenenden, utf-8 und
  Trailing Whitespace. Keine StyleCop-Regeln, kein `TreatWarningsAsErrors` - der
  Build soll warnungsfrei bleiben, ohne dass eine Stilfrage den Build stoppt.
- **Feste Rust-Version in der CI**: Clippy fuehrt neue Regeln mit jedem Release
  ein. CI und Release-Workflow nutzen deshalb Rust 1.100.1 (stable, seit
  19.12.2026) - die Version, mit der der Code lokal getestet ist. Ein Update der
  lokalen Toolchain gehoert mit dem Pin in `.github/workflows/` nachgezogen zu
  werden.
- **Der Rust-Job braucht das .NET SDK**: `build.rs` publiziert den Sidecar vor
  jedem Rust-Build - also auch vor `cargo test`. Der Job richtet deshalb dieselbe
  Toolchain ein wie der Release-Workflow.
- **Ein CI-Workflow, drei Jobs**: `node`, `rust` und `csharp` laufen parallel
  auf `windows-latest`, weil der Sidecar eine Windows-Runtime braucht. Die
  C#-Validierung mit echter Audio-Hardware bleibt lokal - GitHub-Runner haben
  keine Geraete (siehe [T-515](./T-515-github-actions-pipeline-und-release.md)).
  Der geraete freie Teil der Validierung laeuft seitdem im vierten Job `sidecar`
  (siehe [T-527](./T-527-sidecar-testabdeckung-und-ci.md)).

## Verifikation
- `npm run lint` - ohne Befund
- `npm run typecheck` - Exitcode 0
- `npm run test:unit` - alle Node- und UI-Tests gruen
- `cargo clippy --locked --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` - Exitcode 0
- `cargo test --locked --manifest-path src-tauri\Cargo.toml` - alle Rust-Tests gruen
- `cargo fmt --manifest-path src-tauri\Cargo.toml -- --check` - ohne Unterschied
- `dotnet format sidecar\MeetingNotes.Sidecar.csproj --verify-no-changes` - ohne Befund
- `dotnet build sidecar\MeetingNotes.Sidecar.csproj -c Release` - Exitcode 0, keine Warnung
- `npm run check:specs` - Spec-Konsistenz OK
