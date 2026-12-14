//! Live transcription with the local STT worker (T-541).
//!
//! The sidecar captures 16 kHz mono PCM and forwards every frame as a
//! JSON-Lines event. The Tauri main process hands those frames to the worker
//! process, which answers with text events. This module owns that bridge:
//! it starts the worker, forwards the audio and turns the worker events into
//! transcript segments for the renderer.
//!
//! Rules from the spec:
//! - raw audio never crosses the Tauri IPC; it stays between the processes
//! - one active stream per worker; a second stream is rejected by the worker
//! - a worker failure is surfaced, never silently retried while recording

use std::path::Path;
use std::sync::Mutex as StdMutex;

use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::{mpsc, oneshot};

use crate::events;
use crate::stt_worker::{StreamGeometry, SttWorker, WorkerEvent};

/// The stream id of the live session. The worker accepts one active stream.
/// Das lokale Modell rechnet genau einen Strom: das Mikrofon oder den
/// Speaker-Loopback (T-541).
pub const STREAM_ID: &str = "mic";
/// Der Stream des Speaker-Loopback, wenn der Nutzer ihn als Quelle waehlt.
pub const SPEAKER_STREAM_ID: &str = "speaker";

/// Timeout for the final transcript of a live session.
const FINALIZE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Capacity of the command queue: 100 ms frames, so about 20 seconds of
/// audio. Beyond that the frames are dropped and counted - the worker has
/// its own backlog handling, the app must not grow without limit.
const COMMAND_QUEUE: usize = 200;

/// A transcript segment in the shape the renderer expects.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveSegment {
    pub id: String,
    /// "mic" or "speaker"; the local model has no speaker recognition.
    pub source: String,
    pub speaker: String,
    pub timestamp_iso: String,
    pub text: String,
    /// "interim" or "final".
    pub state: String,
    pub confidence: Option<f32>,
}

/// The final transcript of a live session.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FinalTranscript {
    pub text: String,
    pub language: Option<String>,
    pub segments: Vec<LiveSegment>,
}

/// Commands from the app to the running session.
enum LiveCommand {
    /// One PCM frame: 16 kHz, mono, 16 bit little endian.
    Audio(Vec<u8>),
    /// Drop the buffered audio of the stream (pause and resume).
    Reset,
    /// Close the stream and report the final transcript.
    Finalize(oneshot::Sender<Result<FinalTranscript, String>>),
    /// Abort the stream.
    Cancel,
    /// End the worker process.
    Shutdown,
}

/// A running live session: one worker process with one open stream.
#[derive(Clone)]
pub struct LiveSession {
    stream_id: String,
    commands: mpsc::Sender<LiveCommand>,
    /// Number of dropped audio frames; a non-zero value means a gap.
    dropped: std::sync::Arc<std::sync::atomic::AtomicU64>,
    /// Set when the worker has lost the stream; no more audio is accepted.
    failed: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl LiveSession {
    /// Starts the worker, loads the model and opens the stream.
    pub async fn start(
        app: &AppHandle,
        model_path: &Path,
        language: Option<&str>,
        stream_id: &str,
    ) -> Result<Self, String> {
        let mut worker = SttWorker::spawn(app).await.map_err(|e| e.to_string())?;
        if let Err(error) = worker.load(model_path, 0).await {
            // T-541: Die Diagnosezeilen des Workers nennen den Grund
            // (unlesbares Modell, fehlender Speicher, abgestuerzter
            // Prozess). Ohne sie bleibt nur "Timeout".
            let details = worker.diagnostics().await;
            // Die letzten Zeilen stehen auch im Debug-Log: dort sieht man,
            // an welcher Stelle der Worker beim Laden stand.
            for line in details.iter().rev().take(6).rev() {
                crate::commands::push_and_emit_debug(
                    app,
                    &app.state::<crate::state::AppState>(),
                    crate::state::DebugLogEntrySource::Main,
                    crate::state::DebugLogEntryLevel::Warn,
                    format!("[stt] {line}"),
                );
            }
            let tail = details
                .iter()
                .rev()
                .take(3)
                .cloned()
                .collect::<Vec<String>>()
                .join(" | ");
            let _ = worker.shutdown().await;
            return Err(if tail.is_empty() {
                error.to_string()
            } else {
                format!("{} ({tail})", error)
            });
        }
        let stream_id = stream_id.to_string();
        worker
            .stream_begin(&stream_id, language, StreamGeometry::default())
            .await
            .map_err(|e| e.to_string())?;

        let writer = worker.writer();
        // Geteiltes Kennzeichen: der Worker kann den Stream verlieren, dann
        // nimmt die Sitzung kein Audio mehr an.
        let failed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let bridge_failed = failed.clone();
        let (commands, mut command_rx) = mpsc::channel::<LiveCommand>(COMMAND_QUEUE);
        let (event_tx, mut event_rx) = mpsc::unbounded_channel::<WorkerEvent>();

        // Task 1 owns the worker and forwards its events.
        tokio::spawn(async move {
            while let Some(event) = worker.next_event().await {
                if event_tx.send(event).is_err() {
                    break;
                }
            }
        });

        // Task 2 bridges the app commands and the worker events.
        let handle = app.clone();
        let bridge_stream_id = stream_id.clone();
        let started_at = Utc::now();
        tokio::spawn(async move {
            let mut pending_finalize: Option<oneshot::Sender<Result<FinalTranscript, String>>> =
                None;
            loop {
                tokio::select! {
                    command = command_rx.recv() => {
                        let Some(command) = command else { break };
                        match command {
                            LiveCommand::Audio(pcm) => {
                                if let Err(error) = writer.audio(&bridge_stream_id, &pcm).await {
                                    emit_error(&handle, "STT_WORKER_FAILED", &error.to_string());
                                    break;
                                }
                            }
                            LiveCommand::Reset => {
                                if let Err(error) = writer.stream_reset(&bridge_stream_id).await {
                                    emit_error(&handle, "STT_WORKER_FAILED", &error.to_string());
                                }
                            }
                            LiveCommand::Finalize(reply) => {
                                match writer
                                    .send(serde_json::json!({
                                        "type": "stream-finalize",
                                        "stream_id": bridge_stream_id,
                                    }))
                                    .await
                                {
                                    Ok(()) => pending_finalize = Some(reply),
                                    Err(error) => {
                                        let _ = reply.send(Err(error.to_string()));
                                    }
                                }
                            }
                            LiveCommand::Cancel => {
                                let _ = writer.cancel(Some(&bridge_stream_id), None).await;
                            }
                            LiveCommand::Shutdown => {
                                let _ = writer.shutdown().await;
                                break;
                            }
                        }
                    }
                    event = event_rx.recv() => {
                        let Some(event) = event else { break };
                        match event {
                            WorkerEvent::Text { full, .. } => {
                                let text = full.trim();
                                if text.is_empty() {
                                    continue;
                                }
                                events::emit_segment(
                                    &handle,
                                    &LiveSegment {
                                        id: uuid::Uuid::new_v4().to_string(),
                                        source: bridge_stream_id.clone(),
                                        speaker: String::new(),
                                        timestamp_iso: Utc::now().to_rfc3339(),
                                        text: text.to_string(),
                                        state: "interim".into(),
                                        confidence: None,
                                    },
                                );
                            }
                            WorkerEvent::Final { text, language, segments, .. } => {
                                let final_segments =
                                    build_final_segments(&segments, &started_at, &bridge_stream_id);
                                events::emit_segment(
                                    &handle,
                                    &LiveSegment {
                                        id: uuid::Uuid::new_v4().to_string(),
                                        source: bridge_stream_id.clone(),
                                        speaker: String::new(),
                                        timestamp_iso: Utc::now().to_rfc3339(),
                                        text: text.trim().to_string(),
                                        state: "final".into(),
                                        confidence: None,
                                    },
                                );
                                if let Some(reply) = pending_finalize.take() {
                                    let _ = reply.send(Ok(FinalTranscript {
                                        text: text.clone(),
                                        language,
                                        segments: final_segments,
                                    }));
                                }
                            }
                            WorkerEvent::Error { code, message, .. } => {
                                // Ein Stream-Verlust beendet die Sitzung: danach
                                // wuerde jedes Frame einen neuen Fehler ausloesen.
                                let fatal = ends_the_stream(&code);
                                if fatal
                                    && !bridge_failed.swap(true, std::sync::atomic::Ordering::SeqCst)
                                {
                                    emit_error(
                                        &handle,
                                        "STT_STREAM_LOST",
                                        "The local transcription lost the audio stream. The recording continues, but no further text arrives from the local model.",
                                    );
                                } else if !fatal {
                                    emit_error(&handle, &code, &message);
                                }
                                if let Some(reply) = pending_finalize.take() {
                                    let _ = reply.send(Err(message));
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        });

        Ok(Self {
            stream_id,
            commands,
            dropped: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            failed,
        })
    }

    /// The stream id of this session.
    pub fn stream_id(&self) -> &str {
        &self.stream_id
    }

    /// Hands one PCM frame to the worker. Frames of another stream are
    /// ignored: the worker knows one stream per process. A full queue drops
    /// the frame and counts it; the caller can report the gap.
    pub fn audio(&self, stream: &str, pcm: Vec<u8>) -> bool {
        if stream != self.stream_id || pcm.is_empty() {
            return false;
        }
        if self.failed.load(std::sync::atomic::Ordering::SeqCst) {
            return false;
        }
        match self.commands.try_send(LiveCommand::Audio(pcm)) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => {
                self.dropped
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                false
            }
            Err(mpsc::error::TrySendError::Closed(_)) => false,
        }
    }

    /// Number of audio frames that were dropped because the worker was too
    /// slow. A non-zero value means the transcript has a gap.
    pub fn dropped_frames(&self) -> u64 {
        self.dropped.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Drops the buffered audio; used when a paused session continues.
    /// The command waits for room in the queue: a dropped reset would let
    /// the worker keep the paused audio.
    pub async fn reset(&self) {
        let _ = self.commands.send(LiveCommand::Reset).await;
    }

    /// Closes the stream and waits for the final transcript.
    pub async fn finalize(&self) -> Result<FinalTranscript, String> {
        let (reply, result) = oneshot::channel();
        self.commands
            .send(LiveCommand::Finalize(reply))
            .await
            .map_err(|_| "The local transcription session is no longer running.".to_string())?;
        match tokio::time::timeout(FINALIZE_TIMEOUT, result).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err("The local transcription session ended without a transcript.".into()),
            Err(_) => Err("The local transcription did not finish within 120 seconds.".into()),
        }
    }

    /// Aborts the stream without waiting for a transcript.
    pub async fn cancel(&self) {
        let _ = self.commands.send(LiveCommand::Cancel).await;
    }

    /// Ends the worker process.
    pub async fn shutdown(&self) {
        let _ = self.commands.send(LiveCommand::Shutdown).await;
        // Give the worker a moment to end cleanly before the process is gone.
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}

fn build_final_segments(
    segments: &[crate::stt_worker::Segment],
    started_at: &DateTime<Utc>,
    stream_id: &str,
) -> Vec<LiveSegment> {
    segments
        .iter()
        .map(|segment| LiveSegment {
            id: uuid::Uuid::new_v4().to_string(),
            // T-541: Das Quellenlabel folgt dem gewaehlten Strom: "mic" oder
            // "speaker".
            source: stream_id.to_string(),
            speaker: String::new(),
            timestamp_iso: (*started_at + chrono::Duration::milliseconds(segment.t1_ms))
                .to_rfc3339(),
            text: segment.text.trim().to_string(),
            state: "final".into(),
            confidence: None,
        })
        .collect()
}

/// True, wenn der Fehler den Stream beendet: danach kommen nur noch
/// weitere Fehler, aber kein Text mehr.
fn ends_the_stream(code: &str) -> bool {
    matches!(
        code,
        "AUDIO_BACKLOG" | "UNKNOWN_STREAM" | "STREAM_CLOSED" | "STREAM_FAILED"
    )
}

fn emit_error(app: &AppHandle, code: &str, message: &str) {
    events::emit_error(
        app,
        &serde_json::json!({ "code": code, "message": message }),
    );
}

/// The live session of the app. Exactly one session runs at a time.
#[derive(Default)]
pub struct LiveSttState {
    session: StdMutex<Option<LiveSession>>,
}

impl LiveSttState {
    pub fn set(&self, session: LiveSession) {
        let mut guard = self.session.lock().expect("LiveSttState mutex poisoned");
        *guard = Some(session);
    }

    pub fn take(&self) -> Option<LiveSession> {
        let mut guard = self.session.lock().expect("LiveSttState mutex poisoned");
        guard.take()
    }

    /// Runs a short action on the running session without holding the lock
    /// across an await.
    pub fn with<T>(&self, action: impl FnOnce(&LiveSession) -> T) -> Option<T> {
        let guard = self.session.lock().expect("LiveSttState mutex poisoned");
        guard.as_ref().map(action)
    }

    /// A handle to the running session for actions that await.
    pub fn session(&self) -> Option<LiveSession> {
        let guard = self.session.lock().expect("LiveSttState mutex poisoned");
        guard.clone()
    }
}

/// Decodes the Base64 PCM of a sidecar audio event.
pub fn decode_pcm(encoded: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| format!("The audio frame could not be decoded: {error}"))
}

/// Maps the app language to the short form the worker expects ("de-DE" -> "de").
pub fn worker_language(language: Option<&str>) -> Option<String> {
    let language = language?.trim();
    if language.is_empty() {
        return None;
    }
    Some(
        language
            .split(['-', '_'])
            .next()
            .unwrap_or(language)
            .to_ascii_lowercase(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_a_base64_pcm_frame() {
        use base64::Engine as _;
        let bytes = vec![1u8, 2, 3, 4];
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert_eq!(decode_pcm(&encoded).unwrap(), bytes);
    }

    #[test]
    fn rejects_a_broken_audio_frame() {
        assert!(decode_pcm("kein base64 !!").is_err());
    }

    #[test]
    fn shortens_the_language_for_the_worker() {
        assert_eq!(worker_language(Some("de-DE")).as_deref(), Some("de"));
        assert_eq!(worker_language(Some("EN")).as_deref(), Some("en"));
        assert_eq!(worker_language(Some("  ")), None);
        assert_eq!(worker_language(None), None);
    }

    #[test]
    fn final_segments_carry_the_time_of_their_words() {
        let started = Utc::now();
        let segments = build_final_segments(
            &[crate::stt_worker::Segment {
                t0_ms: 0,
                t1_ms: 1_500,
                text: " Hallo ".into(),
            }],
            &started,
            STREAM_ID,
        );
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].text, "Hallo");
        assert_eq!(segments[0].state, "final");
        assert_eq!(segments[0].source, STREAM_ID);
        let stamp = chrono::DateTime::parse_from_rfc3339(&segments[0].timestamp_iso)
            .expect("timestamp is RFC 3339");
        assert!((stamp.timestamp_millis() - started.timestamp_millis() - 1_500).abs() <= 2);
    }

    #[test]
    fn final_segments_use_the_chosen_source() {
        // T-541: Beim Speaker-Loopback steht "speaker" im Transkript, nicht
        // immer "mic".
        let started = Utc::now();
        let segments = build_final_segments(
            &[crate::stt_worker::Segment {
                t0_ms: 0,
                t1_ms: 100,
                text: "Hallo".into(),
            }],
            &started,
            SPEAKER_STREAM_ID,
        );
        assert_eq!(segments[0].source, "speaker");
    }
}
