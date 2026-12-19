# Changelog

## Unreleased

### Security
- The sidecar no longer ships a version of `System.Text.Json` with a known denial-of-service weakness. The package is pinned to 11.0.1, which fixes [GHSA-jhxf-6qff-p2jg](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) and [GHSA-mr7c-36pq-2g89](https://github.com/advisories/GHSA-mr7c-36pq-2g89). The audit of the sidecar and the validation project reports no vulnerable packages.

### Changed
- All dependencies were updated to the current stable versions: the npm packages (TypeScript 7.1.2, Vite 8.4.4, Tauri CLI 2.13.1, Playwright 1.66.1, Biome 2.6.11), the Rust crates (Tauri 2.13.1) and the .NET packages (NAudio 3.4.0, Speech SDK 1.53.2). The behaviour of the application does not change.
- The test for the HTTPS diagnosis uses the current rustls API; `ServerConfig::builder()` is deprecated since rustls 0.23.49 and is replaced by an explicit provider.
- The audio conversion in the speech-to-text worker uses `chunks` instead of `chunks_exact`, because the linter of Rust 1.100 flags the latter.

### Notes
- The continuous integration now uses Rust 1.100.1 (stable) instead of 1.96.0, so the checks run on the same compiler as the local development.
- This change does not contain a release. The published portable build is still v0.4.1.

## v0.4.1 - 2026-12-14

### Added
- **Local model for audio files:** **Local model (Experimental)** can now be selected under **Transcribe audio files**. The WAV files stay on the computer, no Azure credentials are needed. The model has to be installed under **Settings > General** before the **Transcribe** button is enabled; the panel says so if it is missing.
- The local model was checked against German speech: ten German sentences were transcribed with 100 % word accuracy, the live path delivers the same text. The test set and the script are part of the project, so the check can be repeated.

### Changed
- With the local model, the live recording now uses **one source at a time**: either the microphone or the speaker playback. The decoder handles a single stream, so both sources together remain a feature of the Azure models. The source label in the transcript follows the selection.
- If the local model cannot be loaded, the app now names the reason instead of waiting silently: it checks the model file before the start, shows the path and passes the diagnostics of the decoder to the message and to the debug log.

### Fixed
- The local decoder no longer rejects a file transcription that starts right after another one with a "busy" error.

### Release
- [Release v0.4.1](https://github.com/schirkan/meeting-notes-tauri/releases/tag/v0.4.1) built from commit `ff4bffa` by the successful release workflow.
- `MeetingNotes-v0.4.1-win-x64.zip`: 19,626,868 bytes; SHA256 `b9d60f9c257a4952ce9b8846698059b9a393ca1ac3e940c8cc481530b305a787`.
- Independently downloaded and checked: ZIP digest matches GitHub and `SHA256SUMS.txt`; all 4 internal hashes match. Five extracted files, main EXE 0.4.1, sidecar 0.4.1, worker `worker_version` 0.4.1; deployment check PASS 9 / FAIL 0.

## v0.4.0 - 2026-12-13

### Added
- **Local model (Experimental):** speech-to-text on your own computer, without Azure credentials and without sending audio anywhere. Select **Local model (Experimental)** under **Record a meeting > Transcription model**. The app shows whether the model is installed, downloads it on demand (about 706 MB) with a visible progress, and can remove it again. The download uses the configured proxy, can be cancelled, continues after an interruption and is checked against its checksum before it is used. The model is not part of the ZIP.
- Live transcription with the local model: the decoder runs in a separate process (`MeetingNotesStt.exe`) that ships with the app, so a busy decoder cannot freeze the window. The transcript shows interim text while the model works and the finalized text with timestamps at the end.
- The local model transcribes a WAV file locally as well - the file stays on the computer.
- The portable ZIP now contains `MeetingNotesStt.exe` next to `MeetingNotes.exe` and `MeetingNotes.Sidecar.exe`. Extract all files into one folder.

### Changed
- In the transcript, the source label reads **Speaker** instead of **Speaker Loopback**.

### Fixed
- The sidecar no longer ends the recording at once when only the microphone is recorded and no speaker playback is selected. It crashed with a null reference before.
- The audio of the local mode is bundled into blocks of 100 milliseconds. The smaller packages of the recording made the model fall behind, and the transcription stopped after a few seconds.
- If the local worker loses the audio stream, the app reports the error instead of showing an empty transcript.

### Notes
- The local model is experimental. It needs a reasonably fast CPU: the decoder has to keep up with the audio in real time. On a slow processor the app reports that the stream was lost; the recording itself continues.
- The model is published under the OpenMDW-1.1 license of the Nemotron model family. Check the terms before using it commercially.
## v0.3.3 - 2026-12-04

### Added
- The local recording now writes readable file names: `<yyyy-MM-dd> <hhmmss> <audio source> <meeting title>.wav`. The GUID in the name is gone. Without a detected meeting title the name ends after the source (`2026-12-03 104805 mic.wav`).
- The file workflow shows a loading animation while a WAV file is selected and while the transcription runs. The animation is announced for screen readers and respects the reduced-motion setting.
- A running file transcription can be cancelled. While the transcription runs, the file panel offers a **Cancel** button. The sidecar process ends with the run, and the selected WAV files and the previous transcript stay unchanged.

### Changed
- The clock in the transcript now defaults to the 24-hour format. A saved 12-hour setting stays as it is.

### Fixed
- The settings dialog no longer closes when the mouse is pressed inside the dialog and released outside. It now closes only when the mouse is pressed outside.
- The local recording no longer crackles in the speaker file. The positions of the audio packets were taken from two different clocks at the same time, so the writer dropped and overlapped samples. The device clock now anchors a recording and the audio continues from one packet to the next without a gap.
- If the WASAPI engine cannot deliver 16-bit PCM, the recording asks it for 32-bit float in the target format and converts the sample width itself. The MediaFoundation resampler is only used as a last resort.

## v0.3.2 - 2026-12-02

### Added
- **Time format** under **Settings > General**: the transcript clock switches between 12 hours (AM/PM) and 24 hours. The setting is stored with the other user settings and survives a restart.
- The export file name now follows `<yyyy-MM-dd> <hhmmss> <meeting title>.md`. The title is cleaned for Windows (no forbidden characters, no reserved device names such as CON, at most 60 characters), and the same name is proposed in the save dialog of the **Export** button.
- **Test connection** is now also available in the file mode. It checks the Fast Transcription endpoint of the Speech resource - the same way the file transcription reaches Azure - and reports DNS, TCP, TLS and HTTP status per step.

### Changed
- The start page header is now quiet: Copy, Export, Clear, Speakers and the running time live only in the second toolbar on the transcript page, and the export is no longer in the **...** menu. The header keeps recording controls, settings and the overflow menu.
- The meeting title field in the transcript toolbar is twice as wide and no longer has a visible label on the left; the screen reader label **Meeting title** stays.

### Fixed
- The meeting title field is lower (24 px instead of 28 px) and no longer shows the lilac focus frame.
- The Teams join prompt ("Besprechung beitreten |", English "Join meeting |") is removed from the detected meeting title, so the meeting name stands alone.
- The file transcription now uses the configured proxy (CONNECT with the proxy credentials) and reports a rejected proxy (407) as such instead of the generic "could not be reached" message. The debug log names the proxy host and port without credentials.

## v0.3.1 - 2026-12-01

### Added
- Automatic meeting titles: the app reads the window title of the detected meeting (Teams, Zoom, ...) and uses it as the meeting name - in the interface, in the Markdown frontmatter and in the export file name. The title is an optional field, the protocol version stays 2.0.0, and a missing or generic window title keeps the previous fallback.
- A second toolbar below the header on the transcript page: the meeting title on the left, the recording timer in the middle, and Copy, Export, Clear and Speakers on the right. The manual export opens a native save dialog, so the user picks the file; the automatic export still writes into the configured folder. On the start page the actions stay in the header.
- The start page shows the hint "(Only for headset setup. May cost extra!)" behind the **Speaker Loopback** label when the microphone and the speaker loopback are both selected in live mode.

### Changed
- Without speaker recognition and with only one active audio source, the transcript hides the speaker label and the **Speakers** button is disabled with a hint: every row would show the same source name. With two sources or with speaker recognition, label and speaker mapping stay available.
- The cost dialog no longer advertises free Azure usage and names the paid add-ons of the live model: speaker recognition and automatic language detection each add €0.270/h per audio hour, so the live price with both is €1.438/h. For files both add-ons are included in the file price.
- The cost dialog states that Azure MAI Transcribe separates speakers for files, not for the live model. The file panel keeps speaker recognition and automatic language detection enabled for MAI, because MAI-Transcribe-2 supports both in the file API.

### Fixed
- The header and the second toolbar stay pinned at the top of the transcript page, only the transcript list itself scrolls. In narrow windows the toolbar keeps its fixed height.
- The start page no longer flickers when a setting changes. The controls stay enabled while the write runs, the new value is visible immediately, and the recording still waits for the pending write before it starts.

## v0.3.0 - 2026-11-30

### Added
- **Cost per model** on the start page: a small dialog that lists the four models one below the other with the Azure list prices per audio hour for the region Sweden Central, read from the official price list on 30.11.2026, plus the extras of each model and a link to the price list.
- Linting and formatting checks for TypeScript (Biome), Rust (rustfmt and Clippy) and C# (`dotnet format`), enforced by a GitHub Actions workflow on every push and pull request.
- The C# sidecar validation now runs in CI and before every release: 746 assertions against the sources and 759 against the published single-file binary. Only the microphone-session probes need real audio hardware and are skipped without a capture device.

### Changed
- The Azure settings use the Azure portal names: **Speech recognition endpoint (stt)** for the live endpoint and **Resource endpoint** for the file transcription endpoint. Both fields sit next to each other.
- The silence timer has no own label any more; **Stop automatically after silence (in minutes)** carries the unit and the minute field stands next to it.
- Internal cleanup: removed unused error catalog, settings validators, icon paths and return values; the device and connectivity payloads each have one type definition instead of three.
- The spec index lists every spec file, and a broken link can no longer be produced by the generated overview.

### Fixed
- Web Speech API: a failure during a recording now restarts the browser recognition instead of ending the recording. It tries three times and then stops with an error; denied microphone access, a blocked service and an unsupported language still end the recording immediately.
- The silence countdown UI test no longer depends on how quickly the machine reads the countdown text, so it no longer fails intermittently on a loaded build runner.

## v0.2.0 - 2026-11-28

### Breaking change
- The app and sidecar now require protocol `2.0.0`. Extract all files from the same ZIP into a new folder; do not mix v0.2.0 and older executables. Windows AI Speech is not included.

### Added
- **Record for later** saves microphone and speaker loopback as separate, time-aligned WAV files without sending audio to a speech service.
- **Transcribe audio files** imports one or two WAVs with editable start times and separate model and language preferences. Azure Standard and Azure MAI require upload confirmation; Windows SAPI reads the files locally.
- Experimental Windows SAPI and Web Speech API live models. Web Speech uses the default microphone and is manual and live-only.
- Optional silence detection for native live transcription and local recording. The warning allows you to keep recording before the app stops.

### Changed
- The home page now separates meeting recording from file transcription. Audio devices and live model options are saved on the home page; **Home** preserves the previous transcript.
- Azure file transcription can use its own Speech resource endpoint without replacing the live endpoint.
- Updated npm, Rust and .NET dependencies, including Vite 8.4.0, Tauri 2.12.7 and System.Speech 11.0.0.

### Fixed
- A failed recording start no longer removes the previous transcript or speaker names.
- The inactivity countdown waits until the warning can be used when a modal dialog is open.
- Azure file-only settings can be saved without filling in a Live endpoint.
- Ambiguous manually entered WAV start times no longer silently choose the wrong UTC offset.

## v0.1.9 - 2026-11-25

### Breaking change
- `user.diarization` is now one boolean for all active sources. Older per-source settings are combined with OR on upgrade. Once settings have been saved by v0.1.9, do not reuse that configuration with v0.1.8 or older: those versions can fall back to defaults for all user settings. Rollback is not supported. Back up `MeetingNotes.config.json` before upgrading if you need to keep your old settings file.

### Changed
- The new **Speech recognition** settings section groups the model, audio mode, language, speaker recognition and interim results. Standard mono can use a fixed language or automatic language detection.
- **MAI Transcribe (Preview)** uses mono only, with one session per enabled source. A previously saved stereo preference is kept for Azure Speech Standard.
- Removed **Echo cancellation (Alpha)**. Azure Speech Standard stereo now supports optional interim text, without a source label when the channel cannot be verified.

### Fixed
- **Test connection** checks the speech recognizer actually used by the draft rather than requiring an unused recognizer to connect.
- Stereo interim updates for the same utterance no longer duplicate text as channel metadata becomes available or unavailable. A malformed automatic language detection setting no longer resets unrelated preferences.

## v0.1.8 - 2026-11-24

### Added
- Choose **Azure Speech (standard)** or **MAI Transcribe (Preview)** under **Settings → Azure**. Azure Speech remains the default.
- **Stereo mix** under **Settings → Transcription** sends microphone and speaker loopback as separate channels in one Speech SDK session and shows final results only. **Dual mono** remains the default; a single enabled source still uses mono.

### Changed
- Configure a proxy by entering a host and port; a blank host uses a direct connection. **Copy log** copies diagnostics as tab-separated text.
- Starting the app again brings the existing window forward instead of opening a second instance.

### Fixed
- Stereo discards packets after Resume when their capture time cannot be verified, so delayed audio from the pause is not sent to Azure. Stop and Quit can interrupt stereo startup before Azure is ready.
- Automatic transcription does not replay a meeting start skipped during **Test connection**. Start manually after the test if the meeting is still in progress.
- Echo-diagnostic collection no longer causes the microphone filter to bypass audio.

### Known limitations
- Standard stereo uses the selected primary language. MAI stereo is experimental, does not identify individual speakers, and does not fall back automatically. Live channel separation and billing savings are not yet verified.

## v0.1.7 - 2026-11-23

### Added
- **Echo cancellation (Alpha):** Opt in under **Settings → Transcription**. When both microphone and speaker loopback are enabled, Meeting Notes uses the selected playback device as a local reference to reduce speaker audio picked up by the microphone. It does not change system playback or the speaker transcript.
- The option stays off by default and applies to the next transcription. If the reference is missing or cannot be matched reliably, microphone audio passes through unfiltered. Real-device and live Azure validation remain open.

## v0.1.6 - 2026-11-23

### Added
- When quitting during a running or paused transcription, Meeting Notes asks for confirmation and saves finalized text as Markdown before exiting, even when automatic saving is off. Failed stops or writes leave the app open so you can recover the available transcript.
- **Hide from taskbar** is a separate, default-on window setting with a fallback when the tray cannot initialize.

### Changed
- Automatic transcription start and stop are under **General**. Settings fields have explanatory tooltips.

### Fixed
- A delayed **Clear** response no longer deletes a newer automatic session, and taking over an active session preserves its text and speaker aliases when the status changes.
- Manual Markdown export and Stop show specific errors. A sidecar failure cannot count as a clean shutdown, and reconnects no longer prevent the sidecar from accepting shutdown.
- The sidecar waits for Azure result delivery before acknowledging a clean stop; fixed protocol fields no longer depend on secret redaction.

## v0.1.5 - 2026-11-23

### Added
- **About** now shows the installed app version below the product name.

### Fixed
- Automatic meeting detection watches all capture and playback devices that are active when the detector starts, not just Windows' default multimedia devices.
- The default meeting-process list recognizes both `teams.exe` and `ms-teams.exe`.

### Known limitations
- Restart the detector after connecting a new audio device. This change does not affect which devices are used for transcription.
- Optimized Teams VDI can process call audio outside the VM; automatic detection still requires a local Windows audio session.

## v0.1.4 - 2026-11-20

### Added
- **About dialog:** The three-dot menu now offers **About** with the app icon, repository link, author and license. The link opens the repository page through the new shell integration (`open_repository`).
- **Dev tools (F12):** The WebView2 developer tools can be opened directly from the three-dot menu.
- **Transcription section:** The primary language now lives in its own dialog section **Transcription**; **General** contains only the system tray setting.
- **Audio controls on the start page only:** Microphone, speaker loopback and speaker recognition are now only available in the idle state of the start page.
- **Temporary dialog draft:** Dialog changes stay in a draft until **Save** is clicked. Closing with X, Escape or the backdrop asks about unsaved changes; the connection test uses the draft without saving it.

### Changed
- **English throughout:** UI labels, accessibility text, notifications, diagnostics, error/recovery messages and tray text are now English.
- README, end-user documentation, the configuration example, GitHub description and release notes are now English. Internal specs and agent documentation remain German.
- Display dates and times use `en-US`. The default transcription language remains `de-DE`; existing settings, protocol keys and filenames are unchanged.
- New native and renderer screenshots show the English interface; renderer demo transcripts and diagnostics are also English.
- The start page audio panel is shifted 150 px to the right on wide windows so it does not disappear behind the inspector; narrow windows (<= 1100 px) stay centered.
- Webpage context menus are suppressed outside editable text fields; native menus are unaffected.

### Fixed
- Updated the diarization regression test to find audio controls on the start page, not in the settings dialog. The 150 px audio-panel offset now only applies above 1100 px, matching the responsive layout.
- Updated UI-test and screenshot selectors for the English labels, including Resume, Follow and debug controls.
- The debug error count uses the correct singular/plural form; demo recording timers no longer suggest multi-day recordings.

### Verification
- Full local verification: 9 successful steps; 98 Node tests, 47 Rust tests,
  539 source / 552 published-sidecar C# assertions; smoke test passed,
  deployment PASS 9 / FAIL 0.
- The noninteractive Media Foundation sample remains skipped. Existing hardware,
  live Azure, clean-machine and remaining tray acceptance limits are unchanged.

### Release
- [Release v0.1.4](https://github.com/schirkan/meeting-notes-tauri/releases/tag/v0.1.4)
  built from commit `37f0bab` by the successful release workflow.
- `MeetingNotes-v0.1.4-win-x64.zip`: 16,499,074 bytes;
  SHA256 `10fbb0facda1460b9db431708f19e85aac1b86eb7510479ad35689394e2b73a5`.
- Independently downloaded and checked: ZIP digest matches GitHub and
  `SHA256SUMS.txt`; all 3 internal hashes match. Four extracted files,
  main EXE 0.1.4, sidecar 0.1.4.0; downloaded-release deployment PASS 9 / FAIL 0.

## v0.1.3 - 2026-11-19

### Added
- **Settings dialog on a single page:** All settings are stacked on one scrolling page. The sections **General**, **Audio**, **Azure** and **Proxy** appear as headings in that order - without tabs and without section navigation; everything stays visible at the same time and is merely scrolled.
- **Dedicated Audio section:** Microphone and speaker loopback live there with their device selection and the speaker recognition.
- **Auto-stop separately switchable:** new option `user.autoStart.autoStop` ("Stop recording automatically when the meeting was started automatically"). When switched off, the automatically started recording keeps running until it is stopped manually. Enabled by default; missing fields receive `true`, an explicitly saved `false` is preserved.

### Changed
- **Test connection** now sits in the dialog footer next to **Save** instead of in the Azure section; reopening the running/last test remains reachable there as well.
- The tray icon turns **red** while recording and **yellow** while paused; after a stop or a sidecar crash it returns to its original color.
- The save path for the Markdown export sits directly below its checkbox "Save transcript automatically as Markdown".

### Verification
- `npm run verify -- --full`: 9 steps green; 94 Node tests, 47 Rust tests,
  539 C# assertions against the sources / 552 against the published sidecar.
- Portable build: main EXE `ProductVersion` 0.1.3; sidecar `FileVersion` 0.1.3.0.
  Smoke test passed; deployment PASS 9 / FAIL 0.
- Manual user acceptance on 2026-11-19: tray icon, context menu, double-click and
  closing via X with both settings confirmed. Alt+F4 and quitting during a
  recording remain open
  ([T-514](./specs/T-514-systray-und-schliessen-verhalten.md)).

### Release
- [Release v0.1.3](https://github.com/schirkan/meeting-notes-tauri/releases/tag/v0.1.3)
  with `MeetingNotes-v0.1.3-win-x64.zip` (16,496,793 bytes) and `SHA256SUMS.txt`.
- ZIP SHA256: `e84d5a58fdb69d0724bb7755428cdf21a5ecc2e85fab24b2c0891fdea1c4cbf7`.

## v0.1.2 - 2026-11-18

### Added
- Automatic meeting recording via the Windows AudioSessionManager.
- A matching auto-stop, when all capture/render sessions of the triggering
  process stay inactive for at least 3 seconds. Manual recordings are protected.
- System tray icon with **Show** and **Quit**. A left double-click restores the
  existing main window and focuses it.
- Setting **Minimize to system tray on close**: hiding keeps recording and
  meeting detection running; quitting from the tray ends the app.

### Changed
- **Auto-recording including auto-stop and close-to-tray are enabled by default.**
- Missing settings fields receive the new defaults. Already explicitly saved
  `false` values are preserved; no forced migration of personal configurations.
- Application and sidecar carry version 0.1.2. The IPC protocol stays compatible at 1.0.0.
- Self-contained single-file sidecar: no separate .NET installation on the target system.

### Verification
- `npm run verify -- --full`: 9 steps green; 92 Node tests,
  539 C# assertions against the sources / 552 against the published sidecar.
- Additionally 44 Rust tests passed.
- Fresh portable build: 31.37 MB / 4 files / 3 verified SHA256 sums.
  Main EXE ProductVersion 0.1.2; sidecar FileVersion 0.1.2.0.
- Smoke test passed; deployment PASS 9 / FAIL 0. Tray icon acceptance natively proven, context menu/double-click acceptance and the known
  MediaFoundation probe SKIPPED; these are not passed acceptances.

### Release pipeline
- GitHub Actions builds and publishes the releases: **exclusively on a release tag** (`release.yml`) - no automatic build on push or pull request. The workflow checks out exactly the tag, runs typecheck, Node tests and spec consistency, builds the portable distribution, verifies it with the smoke test and the deployment check and publishes ZIP + `SHA256SUMS` as a release asset. `workflow_dispatch` catches up a missing release without moving the tag.
- The release **v0.1.2** was added later: ZIP from the tag, produced by the release workflow - **16,469,792 bytes** (SHA256 `c917e8a8…949f2`), unpacked **31.17 MB / 4 files**, `SHA256SUMS.txt` as a second asset in `sha256sum` format, all 3 files verified against the sums.
- The tag `v0.1.2` was moved before publication to the commit with the pipeline (the product code between the two states is identical).

### Known limits
- Recording still requires a complete Azure configuration.
- The end of an audio session is a heuristic, not a guaranteed meeting end.
  Real Teams/Zoom acceptance and a podcast cross-check are still outstanding.
- The native tray/mouse/focus acceptance cannot be executed on the current non-interactive
  build host via the session bridge. Win32 probe and open points: [T-514](./specs/T-514-systray-und-schliessen-verhalten.md).
- Live latency, clean-machine acceptance and the known MF probe remain open.
- An interactive user session exists on this host (session 1 with Explorer).
  The gateway runs in session 0 and cannot see it; a scheduled task with
  LogonType=Interactive bridges this. Native screenshots and the tray icon proof
  are therefore possible, context menu and double-click are not.

The version tag and the GitHub release assets are two separate publications.
