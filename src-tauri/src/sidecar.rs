//! Sidecar process management (T-301).
//!
//! Spawns the C# sidecar via `tauri-plugin-shell`, returns the live
//! `CommandChild` so the orchestrator (T-300) can read its
//! stdout/stderr event stream and write JSON-Lines commands back over
//! stdin (`CommandChild::write`).
//!
//! The pipe-name parameter from the legacy Electron sidecar is gone
//! (AD-008): JSON-Lines goes over stdin/stdout, no Named Pipe needed.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::{mpsc, Mutex};

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("shell plugin error: {0}")]
    Shell(String),
    #[error("spawn error: {0}")]
    Spawn(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

impl From<tauri_plugin_shell::Error> for SidecarError {
    fn from(value: tauri_plugin_shell::Error) -> Self {
        SidecarError::Shell(value.to_string())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarOptions {
    pub sample_rate: u32,
    #[serde(default)]
    pub use_sapi: bool,
    /// T-541: Der Sidecar leitet das PCM an den lokalen STT-Worker weiter
    /// und erkennt selbst nichts.
    #[serde(default)]
    pub use_local_stt: bool,
    /// Der PCM-Strom, den der lokale Worker rechnet: "mic" oder
    /// "speaker" (T-541). Der Worker kennt nur einen Strom.
    #[serde(default)]
    pub local_stream_id: String,
    #[serde(default)]
    pub transcription: crate::settings::TranscriptionSettings,
    #[serde(
        default = "crate::settings::default_true",
        deserialize_with = "crate::settings::deserialize_diarization"
    )]
    pub diarization: bool,
    #[serde(default = "crate::settings::default_true")]
    pub auto_language_detection: bool,
    #[serde(default = "crate::settings::default_true")]
    pub interim_results: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speech_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speech_region: Option<String>,
    #[serde(default)]
    pub speech_model: crate::settings::AzureSpeechModel,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speech_endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy: Option<crate::settings::AzureProxyConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mic_device_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_device_id: Option<String>,
}

/// Handle returned by `start` — exposes the underlying `CommandChild`
/// for stdin writes plus a Tokio mpsc channel for the orchestrator to
/// receive CommandEvents (stdout chunks, stderr, termination) from.
///
/// `CommandChild` is not `Clone` in tauri-plugin-shell 2.x, so we wrap
/// it in `Arc<Mutex<Option<...>>>`: the `Arc` lets the orchestrator and
/// the cache share ownership, the `Option` lets `stop()` consume the
/// child for `kill(self)`.
pub struct SidecarHandle {
    pub child: Arc<Mutex<Option<CommandChild>>>,
    pub events_rx: mpsc::Receiver<CommandEvent>,
    pub shutdown: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
}

fn source_arguments(settings: &crate::settings::TranscriptionSettings) -> [String; 4] {
    [
        "--transcription-mic".into(),
        settings.mic.to_string(),
        "--transcription-speaker".into(),
        settings.speaker.to_string(),
    ]
}

fn transcription_arguments(
    settings: &crate::settings::TranscriptionSettings,
    model: crate::settings::AzureSpeechModel,
) -> Vec<String> {
    let mut args = source_arguments(settings).to_vec();
    if model == crate::settings::AzureSpeechModel::Standard
        && settings.audio_mode == crate::settings::AudioMode::Stereo
        && settings.mic
        && settings.speaker
    {
        args.extend(["--audio-mode".into(), "stereo".into()]);
    }
    args
}

fn recognition_arguments(
    diarization: bool,
    auto_language_detection: bool,
    interim_results: bool,
) -> [String; 8] {
    [
        "--diarization-mic".into(),
        diarization.to_string(),
        "--diarization-speaker".into(),
        diarization.to_string(),
        "--auto-language-detection".into(),
        auto_language_detection.to_string(),
        "--interim-results".into(),
        interim_results.to_string(),
    ]
}

fn proxy_arguments(proxy: &crate::settings::AzureProxyConfig) -> Result<Vec<String>, SidecarError> {
    crate::connectivity::configured_proxy(proxy).map_err(SidecarError::Spawn)?;
    Ok(vec![
        "--proxy-host".into(),
        proxy.host.trim().into(),
        "--proxy-port".into(),
        proxy.port.to_string(),
    ])
}

fn apply_proxy(
    mut command: tauri_plugin_shell::process::Command,
    proxy: Option<&crate::settings::AzureProxyConfig>,
) -> Result<tauri_plugin_shell::process::Command, SidecarError> {
    command = command
        .env("MEETING_NOTES_PROXY_USERNAME", "")
        .env("MEETING_NOTES_PROXY_PASSWORD", "");
    if let Some(proxy) = proxy {
        command = command
            .args(proxy_arguments(proxy)?)
            .env(
                "MEETING_NOTES_PROXY_USERNAME",
                proxy.username.as_deref().unwrap_or(""),
            )
            .env(
                "MEETING_NOTES_PROXY_PASSWORD",
                proxy.password.as_deref().unwrap_or(""),
            );
    }
    Ok(command)
}

#[derive(Deserialize)]
pub struct SpeechConnectivityResult {
    pub reachable: bool,
    pub steps: Vec<crate::connectivity::Step>,
}

pub async fn diagnose_speech<R: Runtime>(
    app: &AppHandle<R>,
    config: &crate::settings::AzureConfig,
    language: &str,
    audio: &crate::settings::TranscriptionSettings,
    diarization: bool,
    auto_language_detection: bool,
) -> Result<SpeechConnectivityResult, String> {
    let exe_path = resolve_sidecar_path(app).map_err(|e| e.to_string())?;
    let command = app
        .shell()
        .command(exe_path.to_string_lossy().as_ref())
        .args([
            "--test-connectivity",
            "--speech-region",
            &config.region,
            "--speech-model",
            config.model.as_str(),
            "--language",
            language,
        ])
        .args(transcription_arguments(audio, config.model))
        .args(recognition_arguments(
            diarization,
            auto_language_detection,
            config.interim_results,
        ))
        .env("MEETING_NOTES_SPEECH_KEY", &config.speech_key);
    let command = if config.model == crate::settings::AzureSpeechModel::Standard {
        command.args(["--speech-endpoint", &config.endpoint])
    } else {
        command
    };
    let command = apply_proxy(command, config.proxy.as_ref()).map_err(|e| e.to_string())?;
    let (mut rx, child) = command.spawn().map_err(|e| e.to_string())?;
    let result = tokio::time::timeout(Duration::from_secs(45), async {
        let mut stderr = String::new();
        let mut exit_code = None;
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    if let Some(result) = parse_speech_result(&line) {
                        return Ok(result);
                    }
                }
                CommandEvent::Stderr(line) => {
                    if stderr.len() < 8192 {
                        stderr.push_str(&String::from_utf8_lossy(&line));
                        stderr.push('\n');
                    }
                }
                CommandEvent::Error(error) => {
                    stderr.push_str(&error);
                    stderr.push('\n');
                }
                CommandEvent::Terminated(payload) => {
                    exit_code = payload.code;
                }
                _ => {}
            }
        }
        let mut detail = format!(
            "The Speech/WSS diagnostic returned no result (exit code: {exit_code:?}). {}",
            stderr.trim()
        );
        for secret in [
            Some(config.speech_key.as_str()),
            config.proxy.as_ref().and_then(|p| p.username.as_deref()),
            config.proxy.as_ref().and_then(|p| p.password.as_deref()),
        ]
        .into_iter()
        .flatten()
        {
            if !secret.is_empty() {
                detail = detail.replace(secret, "[redacted]");
            }
        }
        Err(detail)
    })
    .await;
    let _ = child.kill();
    result.map_err(|_| "Speech/WSS diagnostic: timeout after 45 s".to_string())?
}

fn parse_speech_result(line: &[u8]) -> Option<SpeechConnectivityResult> {
    serde_json::from_value(event_payload(line, "speech_connectivity")?).ok()
}

/// The payload of a JSON-Lines event with the given type.
pub fn event_payload(line: &[u8], event_type: &str) -> Option<serde_json::Value> {
    let event: serde_json::Value = serde_json::from_slice(line).ok()?;
    if event.get("type")?.as_str()? != event_type {
        return None;
    }
    event.get("payload").cloned()
}

/// The first event of the given type in a captured JSON-Lines output.
pub fn find_event_payload(text: &str, event_type: &str) -> Option<serde_json::Value> {
    text.lines()
        .find_map(|line| event_payload(line.as_bytes(), event_type))
}

pub async fn start<R: Runtime>(
    app: &AppHandle<R>,
    options: SidecarOptions,
) -> Result<SidecarHandle, SidecarError> {
    let exe_path = resolve_sidecar_path(app)?;
    let mut command = app.shell().command(exe_path.to_string_lossy().as_ref());

    let sample_rate = options.sample_rate.clamp(8000, 48000);
    command = command
        .args(["--sample-rate".to_string(), sample_rate.to_string()])
        .args(transcription_arguments(
            &options.transcription,
            options.speech_model,
        ))
        .args(recognition_arguments(
            options.diarization,
            options.auto_language_detection,
            options.interim_results,
        ));
    if options.use_local_stt {
        // Der lokale Modus braucht weder Azure noch SAPI: der Sidecar
        // nimmt nur auf und reicht das PCM weiter (T-541).
        command = command.args(["--recognition-provider", "local-stt"]);
    } else if options.use_sapi {
        command = command.args(["--recognition-provider", "windows-sapi"]);
    } else {
        command = command.args(["--speech-model", options.speech_model.as_str()]);
    }

    if let Some(language) = options.language.as_deref() {
        command = command.args(["--language".to_string(), language.into()]);
    }
    command = command.env(
        "MEETING_NOTES_SPEECH_KEY",
        options.speech_key.as_deref().unwrap_or(""),
    );
    if let Some(region) = options.speech_region.as_deref() {
        command = command.args(["--speech-region".to_string(), region.into()]);
    }
    if let Some(endpoint) = options.speech_endpoint.as_deref() {
        command = command.args(["--speech-endpoint".to_string(), endpoint.into()]);
    }
    if let Some(mic) = options.mic_device_id.as_deref() {
        command = command.args(["--mic-device-id".to_string(), mic.into()]);
    }
    if let Some(spk) = options.speaker_device_id.as_deref() {
        command = command.args(["--speaker-device-id".to_string(), spk.into()]);
    }

    command = apply_proxy(command, options.proxy.as_ref())?;
    spawn_session(command)
}

pub fn start_batch_recorder<R: Runtime>(
    app: &AppHandle<R>,
    user: &crate::settings::UserSettings,
    directory: &Path,
    files: &crate::batch::RecordingFiles,
    start_ms: i64,
) -> Result<SidecarHandle, SidecarError> {
    let exe = resolve_sidecar_path(app)?;
    let mut command = app
        .shell()
        .command(exe.to_string_lossy().as_ref())
        .args([
            "--record-batch",
            directory
                .to_str()
                .ok_or_else(|| SidecarError::Spawn("Invalid recording directory.".into()))?,
        ])
        .args(["--recording-start-unix-ms", &start_ms.to_string()])
        .args(source_arguments(&user.transcription))
        .env("MEETING_NOTES_SPEECH_KEY", "");
    // The file names carry the timestamp, the audio source and the meeting
    // title (T-534).
    if let Some(name) = files.mic.as_deref() {
        command = command.args(["--recording-mic-file", name]);
    }
    if let Some(name) = files.speaker.as_deref() {
        command = command.args(["--recording-speaker-file", name]);
    }
    if let Some(id) = user.devices.mic_id.as_deref() {
        command = command.args(["--mic-device-id", id]);
    }
    if let Some(id) = user.devices.speaker_loopback_id.as_deref() {
        command = command.args(["--speaker-device-id", id]);
    }
    spawn_session(apply_proxy(command, None)?)
}

pub(crate) fn spawn_session(
    command: tauri_plugin_shell::process::Command,
) -> Result<SidecarHandle, SidecarError> {
    // A cancelled startup must not leave an uncached process capturing audio.
    let (mut rx, child) = command
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| SidecarError::Spawn(e.to_string()))?;

    let (events_tx, events_rx) = mpsc::channel::<CommandEvent>(128);

    // Forward CommandEvents into our channel. The tauri-plugin-shell
    // Receiver is single-consumer, so this fan-in is the only consumer.
    tokio::spawn(async move {
        while let Some(event) = rx.recv().await {
            if events_tx.send(event).await.is_err() {
                break;
            }
        }
    });

    Ok(SidecarHandle {
        child: Arc::new(Mutex::new(Some(child))),
        events_rx,
        shutdown: None,
    })
}

/// Write a JSON-Lines command to the sidecar's stdin (one line, no
/// trailing newline needed — write adds it).
pub async fn send_command(handle: &SidecarHandle, command: &str) -> Result<(), SidecarError> {
    let mut line = command.as_bytes().to_vec();
    line.push(b'\n');
    let mut guard = handle.child.lock().await;
    let child = guard.as_mut().ok_or_else(|| {
        SidecarError::Spawn("The sidecar has already exited - writing is not possible.".into())
    })?;
    child
        .write(&line)
        .map_err(|e| SidecarError::Spawn(e.to_string()))?;
    Ok(())
}

pub async fn stop(handle: SidecarHandle) -> Result<(), SidecarError> {
    let _ = send_command(&handle, r#"{"type":"shutdown"}"#).await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    kill(handle).await
}

pub async fn kill(handle: SidecarHandle) -> Result<(), SidecarError> {
    let mut guard = handle.child.lock().await;
    if let Some(child) = guard.take() {
        child
            .kill()
            .map_err(|e| SidecarError::Spawn(e.to_string()))?;
    }
    Ok(())
}

/// Candidate locations for the sidecar EXE inside a directory, in order.
///
/// The single-file sidecar lives directly next to the application EXE.
fn sidecar_candidates(exe_dir: &Path, exe: &str) -> Vec<PathBuf> {
    vec![exe_dir.join(exe)]
}

/// Locate the sidecar EXE. Search order:
///   1. Development publish path under `src-tauri/target/sidecar-publish/`
///   2. Bundled resource dir (`app.path().resource_dir()`)
///   3. Tauri-EXE directory (portable distribution layout)
pub fn resolve_sidecar_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, SidecarError> {
    let exe = if cfg!(windows) {
        "MeetingNotes.Sidecar.exe"
    } else {
        "MeetingNotes.Sidecar"
    };

    // 1. CWD-relative dev paths
    if cfg!(debug_assertions) {
        let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("sidecar-publish")
            .join(exe);
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    // 2. Bundled resource dir
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join(exe);
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    // 3. Tauri-EXE directory (portable dist layout).
    if let Ok(self_path) = std::env::current_exe() {
        if let Some(dir) = self_path.parent() {
            for candidate in sidecar_candidates(dir, exe) {
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }
    }

    Err(SidecarError::Spawn(format!(
        "The sidecar EXE '{exe}' was not found. Expected as a bundle resource or in the development publish under src-tauri/target/sidecar-publish/."
    )))
}

#[cfg(test)]
mod connectivity_tests {
    use super::*;

    #[test]
    fn transcription_arguments_preserve_sources() {
        for mic in [true, false] {
            for speaker in [true, false] {
                let settings = crate::settings::TranscriptionSettings {
                    mic,
                    speaker,
                    ..Default::default()
                };
                let args =
                    transcription_arguments(&settings, crate::settings::AzureSpeechModel::Standard);
                assert_eq!(
                    args,
                    [
                        "--transcription-mic".to_string(),
                        mic.to_string(),
                        "--transcription-speaker".to_string(),
                        speaker.to_string()
                    ]
                );
            }
        }
        let options: SidecarOptions = serde_json::from_str(r#"{"sampleRate":16000}"#).unwrap();
        assert_eq!(
            transcription_arguments(&options.transcription, options.speech_model),
            [
                "--transcription-mic",
                "true",
                "--transcription-speaker",
                "true"
            ]
        );
    }

    #[test]
    fn stereo_requires_standard_and_both_sources_without_changing_the_saved_preference() {
        for (mic, speaker) in [(true, true), (true, false), (false, true)] {
            let settings = crate::settings::TranscriptionSettings {
                mic,
                speaker,
                audio_mode: crate::settings::AudioMode::Stereo,
                ..Default::default()
            };
            assert_eq!(
                transcription_arguments(&settings, crate::settings::AzureSpeechModel::Standard)
                    .ends_with(&["--audio-mode".into(), "stereo".into()]),
                mic && speaker
            );
            assert!(!transcription_arguments(
                &settings,
                crate::settings::AzureSpeechModel::MaiTranscribe2Streaming
            )
            .iter()
            .any(|argument| argument == "--audio-mode"));
        }
    }

    #[test]
    fn sidecar_candidates_cover_portable_and_single_file_layouts() {
        let dir = PathBuf::from("C:\\Apps\\MeetingNotes");
        let candidates = sidecar_candidates(&dir, "MeetingNotes.Sidecar.exe");
        assert_eq!(candidates, vec![dir.join("MeetingNotes.Sidecar.exe")]);
        assert_eq!(
            candidates[0].file_name().and_then(|n| n.to_str()),
            Some("MeetingNotes.Sidecar.exe")
        );
    }

    #[test]
    fn recognition_arguments_forward_shared_setting_and_explicit_false() {
        let options: SidecarOptions = serde_json::from_str(r#"{"sampleRate":16000,"diarization":{"mic":false,"speaker":true},"autoLanguageDetection":false,"interimResults":false}"#).unwrap();
        assert_eq!(
            recognition_arguments(
                options.diarization,
                options.auto_language_detection,
                options.interim_results
            ),
            [
                "--diarization-mic",
                "true",
                "--diarization-speaker",
                "true",
                "--auto-language-detection",
                "false",
                "--interim-results",
                "false"
            ]
        );
    }

    #[test]
    fn proxy_arguments_exclude_credentials() {
        let proxy = crate::settings::AzureProxyConfig {
            host: "proxy.test".into(),
            port: 8080,
            username: Some("test-user".into()),
            password: Some("test-password".into()),
        };
        assert_eq!(
            proxy_arguments(&proxy).unwrap(),
            vec!["--proxy-host", "proxy.test", "--proxy-port", "8080"]
        );
    }

    #[test]
    fn parses_only_native_speech_diagnostic_events() {
        let line = br#"{"type":"speech_connectivity","payload":{"reachable":true,"steps":[{"step":"speech-wss-mic","status":"ok","detail":"connected"}]}}"#;
        let result = parse_speech_result(line).unwrap();
        assert!(result.reachable);
        assert_eq!(result.steps.len(), 1);
        assert!(parse_speech_result(br#"{"type":"debug","payload":{}}"#).is_none());
        assert!(parse_speech_result(b"not json").is_none());
    }
}
