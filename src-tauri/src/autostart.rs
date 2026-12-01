//! Automatischer Aufnahmestart bei erkanntem Meeting (T-513, Stufe 1).
//!
//! Der Erkennungsmodus laeuft als **eigener Sidecar-Prozess**
//! (`--detect-only`). Er beobachtet den Core-Audio-Session-Graph, ohne
//! Audio aufzunehmen und ohne Azure zu kontaktieren - die Aufnahme startet
//! erst, wenn die Erkennung eintrifft.
//!
//! Warum ein eigener Prozess: der Aufnahme-Sidecar wird erst beim
//! Aufnahmestart erzeugt. Die Erkennung muss aber **vor** ihm laufen,
//! sonst kaeme das Meeting-Ereignis nie an. Ein separater Prozess loest das
//! ohne Eingriff in den Aufnahme-Lifecycle (T-300).
//!
//! Die Erkennung selbst liegt im C#-Sidecar (sidecar/MeetingDetector.cs);
//! dieser Rust-Teil startet den Prozess, leitet das Ereignis weiter und
//! stoesst den Aufnahmestart an.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::Mutex;

use crate::events;

/// Ereignis des Erkennungsmodus: ein Meeting wurde erkannt.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingDetectedPayload {
    pub process_name: String,
    pub process_id: u32,
    /// "mic" oder "speaker".
    pub signal: String,
    /// Fenstertitel des erkannten Meetings (T-530). Optional: ein
    /// Sidecar ohne Titelmeldung liefert `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Ereignis des Erkennungsmodus: eine Meeting-Sitzung wurde beendet.
///
/// Gegenstueck zu `MeetingDetectedPayload`: der Sidecar meldet
/// den Wechsel der Audiositzung auf Inactive.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingEndedPayload {
    pub process_name: String,
    pub process_id: u32,
    /// "mic" oder "speaker".
    pub signal: String,
}

pub enum DetectionEvent {
    Started(MeetingDetectedPayload),
    Ended(MeetingEndedPayload),
}

/// Serializes manual/automatic starts and stops and records who owns the recording.
#[derive(Default)]
pub struct RecordingLifecycle {
    pub auto_origin: Option<MeetingDetectedPayload>,
    pub web_speech: bool,
    pub sapi: bool,
    pub batch_recording: Option<crate::events::BatchRecording>,
}

impl RecordingLifecycle {
    pub fn matches_end(&self, ended: &MeetingEndedPayload) -> bool {
        self.auto_origin.as_ref().is_some_and(|origin| {
            origin.process_id == ended.process_id
                && origin
                    .process_name
                    .eq_ignore_ascii_case(&ended.process_name)
                && origin.signal == ended.signal
        })
    }
}

/// Handle auf den laufenden Erkennungsprozess.
#[derive(Clone)]
pub struct DetectorHandle {
    pub child: Arc<Mutex<Option<CommandChild>>>,
}

/// Startet den Erkennungsmodus.
///
/// `on_detected` wird bei jeder Erkennung aufgerufen. Der Aufrufer
/// entscheidet, ob die Aufnahme startet.
pub async fn start_detector(
    app: &AppHandle,
    processes: &[String],
    on_detected: impl Fn(MeetingDetectedPayload) + Send + Sync + 'static,
    on_ended: impl Fn(MeetingEndedPayload) + Send + Sync + 'static,
) -> Result<DetectorHandle, String> {
    let exe_path = crate::sidecar::resolve_sidecar_path(app).map_err(|e| e.to_string())?;
    let mut command = app
        .shell()
        .command(exe_path.to_string_lossy().as_ref())
        .args(["--detect-only"]);
    if !processes.is_empty() {
        command = command.args(["--meeting-processes".to_string(), processes.join(",")]);
    }
    let mut handle = crate::sidecar::spawn_session(command).map_err(|e| e.to_string())?;
    let detector = DetectorHandle {
        child: Arc::clone(&handle.child),
    };

    let dispatch = move |entry: &str| {
        if let Some(payload) = parse_meeting_detected(entry) {
            on_detected(payload);
        } else if let Some(payload) = parse_meeting_ended(entry) {
            on_ended(payload);
        }
    };
    // Der App-Handle wandert in den Task - er muss deshalb eigenstaendig
    // (owned) vorliegen, sonst entkommt die Referenz dem Task.
    let app = app.clone();
    tokio::spawn(async move {
        // Do not block application setup on a missing or mismatched detector.
        let pending = match crate::protocol::handshake(&mut handle).await {
            Ok(pending) => pending,
            Err(error) => {
                let _ = crate::sidecar::stop(handle).await;
                let entry = crate::state::AppState::default().push_debug(
                    crate::state::DebugLogEntrySource::Sidecar,
                    crate::state::DebugLogEntryLevel::Warn,
                    format!("Meeting detection is not available: {error}"),
                );
                events::emit_debug(&app, &entry);
                return;
            }
        };
        for entry in pending {
            dispatch(&entry);
        }
        while let Some(event) = handle.events_rx.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    let line = String::from_utf8_lossy(&bytes);
                    for entry in line.lines() {
                        dispatch(entry);
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    let text = String::from_utf8_lossy(&bytes);
                    if !text.trim().is_empty() {
                        let entry = crate::state::AppState::default().push_debug(
                            crate::state::DebugLogEntrySource::Sidecar,
                            crate::state::DebugLogEntryLevel::Warn,
                            format!("detector/stderr: {}", text.trim()),
                        );
                        events::emit_debug(&app, &entry);
                    }
                }
                CommandEvent::Error(error) => {
                    let entry = crate::state::AppState::default().push_debug(
                        crate::state::DebugLogEntrySource::Sidecar,
                        crate::state::DebugLogEntryLevel::Error,
                        format!("detector: {error}"),
                    );
                    events::emit_debug(&app, &entry);
                }
                CommandEvent::Terminated(payload) => {
                    let entry = crate::state::AppState::default().push_debug(
                        crate::state::DebugLogEntrySource::Sidecar,
                        crate::state::DebugLogEntryLevel::Warn,
                        format!("detector exited (exit code {:?})", payload.code),
                    );
                    events::emit_debug(&app, &entry);
                }
                _ => {}
            }
        }
    });

    Ok(detector)
}

/// Beendet den Erkennungsprozess.
pub async fn stop_detector(handle: DetectorHandle) {
    let mut guard = handle.child.lock().await;
    if let Some(child) = guard.take() {
        let _ = child.kill();
    }
}

/// Erkennt das `meeting_detected`-Event des Sidecars.
pub fn parse_meeting_detected(line: &str) -> Option<MeetingDetectedPayload> {
    let parsed: serde_json::Value = serde_json::from_str(line).ok()?;
    if parsed.get("type")?.as_str()? != "meeting_detected" {
        return None;
    }
    let payload = parsed.get("payload")?;
    Some(MeetingDetectedPayload {
        process_name: payload.get("process_name")?.as_str()?.to_string(),
        process_id: payload.get("process_id")?.as_u64()? as u32,
        signal: payload.get("signal")?.as_str()?.to_string(),
        title: payload
            .get("title")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
    })
}

/// Erkennt das `meeting_ended`-Event des Sidecars.
pub fn parse_meeting_ended(line: &str) -> Option<MeetingEndedPayload> {
    let parsed: serde_json::Value = serde_json::from_str(line).ok()?;
    if parsed.get("type")?.as_str()? != "meeting_ended" {
        return None;
    }
    let payload = parsed.get("payload")?;
    Some(MeetingEndedPayload {
        process_name: payload.get("process_name")?.as_str()?.to_string(),
        process_id: payload.get("process_id")?.as_u64()? as u32,
        signal: payload.get("signal")?.as_str()?.to_string(),
    })
}

/// Meldet den Prozessnamen der Aufnahme-Anwendung, die der Erkennung
/// zugrunde liegt. Wird fuer die Statusanzeige im Renderer gebraucht.
pub fn describe_detection(payload: &MeetingDetectedPayload) -> String {
    let title = payload
        .title
        .as_deref()
        .filter(|title| !title.trim().is_empty())
        .map(|title| format!(" - Titel {title}"))
        .unwrap_or_default();
    format!(
        "{} (PID {}) - Signal {}{}",
        payload.process_name, payload.process_id, payload.signal, title
    )
}

#[cfg(test)]
mod detection_tests {
    use super::*;

    #[test]
    fn parses_meeting_detected_events() {
        let line = r#"{"type":"meeting_detected","payload":{"process_name":"teams","process_id":4242,"signal":"mic","title":"Sprint Retro"}}"#;
        let payload = parse_meeting_detected(line).expect("payload");
        assert_eq!(payload.process_name, "teams");
        assert_eq!(payload.process_id, 4242);
        assert_eq!(payload.title.as_deref(), Some("Sprint Retro"));
        // Ein Sidecar ohne Titel liefert kein Feld (T-530).
        let without_title = r#"{"type":"meeting_detected","payload":{"process_name":"teams","process_id":4242,"signal":"mic"}}"#;
        assert_eq!(
            parse_meeting_detected(without_title)
                .expect("payload")
                .title,
            None
        );
        assert_eq!(payload.signal, "mic");
    }

    #[test]
    fn parses_meeting_ended_events() {
        let line = r#"{"type":"meeting_ended","payload":{"process_name":"teams","process_id":99,"signal":"mic"}}"#;
        let payload = parse_meeting_ended(line).expect("payload");
        assert_eq!(payload.process_name, "teams");
        assert_eq!(payload.process_id, 99);
        assert_eq!(payload.signal, "mic");
        assert!(parse_meeting_ended(r#"{"type":"meeting_detected","payload":{}}"#).is_none());
        assert!(parse_meeting_ended("not json").is_none());
    }

    #[test]
    fn ignores_other_events() {
        assert!(parse_meeting_detected(r#"{"type":"handshake","payload":{}}"#).is_none());
        assert!(parse_meeting_detected(r#"{"type":"meeting_detected","payload":{}}"#).is_none());
        assert!(parse_meeting_detected("not json").is_none());
    }

    #[test]
    fn manual_recordings_and_foreign_end_events_are_protected() {
        let ended = MeetingEndedPayload {
            process_name: "teams".into(),
            process_id: 100,
            signal: "mic".into(),
        };
        let mut lifecycle = RecordingLifecycle::default();
        assert!(
            !lifecycle.matches_end(&ended),
            "manual recording has no automatic owner"
        );
        lifecycle.auto_origin = Some(MeetingDetectedPayload {
            process_name: "teams".into(),
            process_id: 100,
            signal: "mic".into(),
            title: None,
        });
        assert!(lifecycle.matches_end(&ended));
        assert!(!lifecycle.matches_end(&MeetingEndedPayload {
            process_id: 200,
            ..ended.clone()
        }));
        assert!(!lifecycle.matches_end(&MeetingEndedPayload {
            process_name: "zoom".into(),
            ..ended.clone()
        }));
        assert!(!lifecycle.matches_end(&MeetingEndedPayload {
            signal: "speaker".into(),
            ..ended.clone()
        }));
        lifecycle.auto_origin = None; // Stop, then a new manually started recording.
        assert!(
            !lifecycle.matches_end(&ended),
            "late end cannot stop the next manual recording"
        );
    }

    #[test]
    fn describes_detection_for_the_ui() {
        let payload = MeetingDetectedPayload {
            process_name: "zoom".into(),
            process_id: 7,
            signal: "mic".into(),
            title: None,
        };
        assert_eq!(describe_detection(&payload), "zoom (PID 7) - Signal mic");
    }
}
