//! STT worker process management (T-541).
//!
//! Spawns `MeetingNotesStt.exe` via `tauri-plugin-shell` and drives its
//! JSON-Lines protocol over `stdin`/`stdout`. The native transcribe.cpp engine
//! is never linked into this process: the app only spawns the worker, writes
//! commands and reads events.
//!
//! Rules from the spec:
//! - one worker per audio source, one active stream or file job per worker
//! - no automatic restart while a recording runs; a crash surfaces as an error
//!   and the next recording starts a fresh worker
//! - timeouts for `load`, `stream-begin` and `stream-finalize`; a timeout is an
//!   error, never silent continuation
//! - raw audio never crosses Tauri IPC; it stays between the processes

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::{mpsc, Mutex};

/// Protocol version of the worker; the app accepts exactly this value.
pub const PROTOCOL_VERSION: &str = "1.0.0";

/// Audio format the worker expects: PCM16 little endian, mono.
pub const SAMPLE_RATE: u32 = 16_000;

pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
/// Timeout for loading the model. The first load memory-maps about 740 MiB
/// and converts part of the weights; on a small machine that can take a
/// while. T-541: the timeout also carries the worker's diagnostics.
pub const LOAD_TIMEOUT: Duration = Duration::from_secs(300);
pub const STREAM_BEGIN_TIMEOUT: Duration = Duration::from_secs(30);
pub const FINALIZE_TIMEOUT: Duration = Duration::from_secs(120);
pub const FILE_TIMEOUT: Duration = Duration::from_secs(3_600);

/// Diagnostic lines kept for error messages. The worker never logs audio or
/// transcript content.
const DIAGNOSTIC_LINES: usize = 50;

#[derive(Debug, thiserror::Error)]
pub enum SttError {
    #[error("The STT worker could not be started: {0}")]
    Spawn(String),
    #[error("The STT worker was not found: {0}")]
    NotFound(String),
    #[error("The STT worker is not running any more.")]
    Exited,
    #[error("The STT worker reported an unexpected protocol version: {0}")]
    Protocol(String),
    #[error("The STT worker did not answer in time: {0}")]
    Timeout(String),
    #[error("The STT worker sent an unreadable line: {0}")]
    Malformed(String),
    #[error("The STT worker reported {code}: {message}")]
    Worker {
        code: String,
        message: String,
        stream_id: Option<String>,
        job_id: Option<String>,
    },
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("The STT worker command could not be serialized: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Token {
    pub t0_ms: i64,
    pub t1_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Segment {
    pub t0_ms: i64,
    pub t1_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Timings {
    pub load_ms: f32,
    pub mel_ms: f32,
    pub encode_ms: f32,
    pub decode_ms: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HandshakeInfo {
    pub protocol_version: String,
    pub worker_version: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LoadedInfo {
    pub arch: String,
    pub variant: String,
    pub backend: String,
    pub streaming: bool,
    pub languages: Vec<String>,
    pub max_audio_ms: i64,
    pub load_ms: u128,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Transcript {
    pub text: String,
    pub language: Option<String>,
    pub tokens: Vec<Token>,
    pub segments: Vec<Segment>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FileResult {
    pub job_id: String,
    pub transcript: Transcript,
    pub timings: Timings,
}

/// Geometry of the buffered stream. `None` keeps the worker default
/// (2800/4160/2080 ms, measured in T-540).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct StreamGeometry {
    pub left_ms: Option<i32>,
    pub chunk_ms: Option<i32>,
    pub right_ms: Option<i32>,
}

/// Events the worker writes to `stdout`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum WorkerEvent {
    Handshake {
        protocol_version: String,
        worker_version: String,
        capabilities: Vec<String>,
    },
    Loaded {
        arch: String,
        variant: String,
        backend: String,
        streaming: bool,
        languages: Vec<String>,
        max_audio_ms: i64,
        load_ms: u128,
    },
    StreamStarted {
        stream_id: String,
    },
    Text {
        stream_id: String,
        committed: String,
        tentative: String,
        full: String,
        revision: i32,
        input_received_ms: i64,
        buffered_ms: i64,
    },
    Final {
        stream_id: String,
        text: String,
        language: Option<String>,
        tokens: Vec<Token>,
        segments: Vec<Segment>,
    },
    FileResult {
        job_id: String,
        text: String,
        language: Option<String>,
        tokens: Vec<Token>,
        segments: Vec<Segment>,
        timings: Timings,
    },
    Status {
        phase: String,
    },
    Error {
        code: String,
        message: String,
        #[serde(default)]
        stream_id: Option<String>,
        #[serde(default)]
        job_id: Option<String>,
    },
}

impl WorkerEvent {
    fn into_error(self) -> SttError {
        match self {
            WorkerEvent::Error {
                code,
                message,
                stream_id,
                job_id,
            } => SttError::Worker {
                code,
                message,
                stream_id,
                job_id,
            },
            other => SttError::Malformed(format!("unexpected event: {other:?}")),
        }
    }
}

/// Candidate locations for the worker EXE inside a directory, in order.
fn worker_candidates(exe_dir: &Path) -> Vec<PathBuf> {
    let exe = if cfg!(windows) {
        "MeetingNotesStt.exe"
    } else {
        "MeetingNotesStt"
    };
    vec![exe_dir.join(exe)]
}

/// Locate the worker EXE. Search order:
///   1. development build under `stt-worker/target/release/`
///   2. bundled resource dir
///   3. Tauri-EXE directory (portable distribution layout)
pub fn resolve_worker_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, SttError> {
    if cfg!(debug_assertions) {
        let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|root| root.join("stt-worker").join("target").join("release"))
            .map(|dir| worker_candidates(&dir).remove(0));
        if let Some(candidate) = candidate {
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        for candidate in worker_candidates(&resource_dir) {
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }
    if let Ok(self_path) = std::env::current_exe() {
        if let Some(dir) = self_path.parent() {
            for candidate in worker_candidates(dir) {
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err(SttError::NotFound(
        "MeetingNotesStt.exe was not found. Expected next to the application EXE, as a bundle resource or in stt-worker/target/release/.".into(),
    ))
}

/// A second handle to a running worker process. It only writes commands;
/// the event stream stays with the owner of the [`SttWorker`].
#[derive(Clone)]
pub struct WorkerWriter {
    child: Arc<Mutex<Option<CommandChild>>>,
    exited: Arc<AtomicBool>,
}

impl WorkerWriter {
    /// Writes one JSON-Lines command to the worker.
    pub async fn send(&self, command: serde_json::Value) -> Result<(), SttError> {
        if self.exited.load(Ordering::SeqCst) {
            return Err(SttError::Exited);
        }
        let mut line = serde_json::to_vec(&command)?;
        line.push(b'\n');
        let mut guard = self.child.lock().await;
        let child = guard.as_mut().ok_or(SttError::Exited)?;
        child
            .write(&line)
            .map_err(|error| SttError::Spawn(error.to_string()))?;
        Ok(())
    }

    /// Sends one chunk of PCM16 little endian, 16 kHz mono.
    pub async fn audio(&self, stream_id: &str, pcm16: &[u8]) -> Result<(), SttError> {
        self.send(serde_json::json!({
            "type": "audio",
            "stream_id": stream_id,
            "sample_rate": SAMPLE_RATE,
            "pcm16_base64": BASE64.encode(pcm16),
        }))
        .await
    }

    /// Drops the buffered audio of the stream (pause and resume).
    pub async fn stream_reset(&self, stream_id: &str) -> Result<(), SttError> {
        self.send(serde_json::json!({ "type": "stream-reset", "stream_id": stream_id }))
            .await
    }

    /// Cancels a stream or a file job.
    pub async fn cancel(
        &self,
        stream_id: Option<&str>,
        job_id: Option<&str>,
    ) -> Result<(), SttError> {
        let mut command = serde_json::json!({ "type": "cancel" });
        if let Some(stream_id) = stream_id {
            command["stream_id"] = stream_id.into();
        }
        if let Some(job_id) = job_id {
            command["job_id"] = job_id.into();
        }
        self.send(command).await
    }

    /// Asks the worker to end and stops the process.
    pub async fn shutdown(&self) -> Result<(), SttError> {
        let _ = self.send(serde_json::json!({ "type": "shutdown" })).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        let mut guard = self.child.lock().await;
        if let Some(child) = guard.take() {
            child
                .kill()
                .map_err(|error| SttError::Spawn(error.to_string()))?;
        }
        Ok(())
    }
}

/// A running worker process with its event stream.
pub struct SttWorker {
    child: Arc<Mutex<Option<CommandChild>>>,
    events: mpsc::Receiver<WorkerEvent>,
    /// Events read while waiting for another one; they keep their order.
    pending: VecDeque<WorkerEvent>,
    diagnostics: Arc<Mutex<VecDeque<String>>>,
    exited: Arc<AtomicBool>,
    handshake: HandshakeInfo,
}

impl SttWorker {
    /// Spawns the worker and completes the handshake. The caller owns the
    /// process from here; there is no automatic restart.
    pub async fn spawn<R: Runtime>(app: &AppHandle<R>) -> Result<Self, SttError> {
        let path = resolve_worker_path(app)?;
        let (mut raw, child) = app
            .shell()
            .command(path.to_string_lossy().as_ref())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| SttError::Spawn(error.to_string()))?;

        let (events_tx, events) = mpsc::channel::<WorkerEvent>(256);
        let diagnostics = Arc::new(Mutex::new(VecDeque::new()));
        let exited = Arc::new(AtomicBool::new(false));

        let reader_diagnostics = Arc::clone(&diagnostics);
        let reader_exited = Arc::clone(&exited);
        tokio::spawn(async move {
            let mut partial = String::new();
            while let Some(event) = raw.recv().await {
                match event {
                    CommandEvent::Stdout(bytes) => {
                        partial.push_str(&String::from_utf8_lossy(&bytes));
                        while let Some(index) = partial.find('\n') {
                            let line: String = partial.drain(..=index).collect();
                            let line = line.trim();
                            if line.is_empty() {
                                continue;
                            }
                            match serde_json::from_str::<WorkerEvent>(line) {
                                Ok(parsed) => {
                                    if events_tx.send(parsed).await.is_err() {
                                        return;
                                    }
                                }
                                Err(error) => {
                                    push_diagnostic(
                                        &reader_diagnostics,
                                        format!("unreadable stdout line: {error}"),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    CommandEvent::Stderr(bytes) => {
                        for line in String::from_utf8_lossy(&bytes).lines() {
                            push_diagnostic(&reader_diagnostics, line.to_string()).await;
                        }
                    }
                    CommandEvent::Error(message) => {
                        push_diagnostic(&reader_diagnostics, message).await;
                    }
                    CommandEvent::Terminated(payload) => {
                        push_diagnostic(
                            &reader_diagnostics,
                            format!("worker terminated (exit: {:?})", payload.code),
                        )
                        .await;
                        reader_exited.store(true, Ordering::SeqCst);
                        return;
                    }
                    _ => {}
                }
            }
            reader_exited.store(true, Ordering::SeqCst);
        });

        let mut worker = SttWorker {
            child: Arc::new(Mutex::new(Some(child))),
            events,
            pending: VecDeque::new(),
            diagnostics,
            exited,
            handshake: HandshakeInfo {
                protocol_version: String::new(),
                worker_version: String::new(),
                capabilities: Vec::new(),
            },
        };

        let event = worker
            .wait_for(
                |event| matches!(event, WorkerEvent::Handshake { .. }),
                HANDSHAKE_TIMEOUT,
                "handshake",
            )
            .await?;
        let WorkerEvent::Handshake {
            protocol_version,
            worker_version,
            capabilities,
        } = event
        else {
            return Err(SttError::Protocol(
                "the first event was not a handshake".into(),
            ));
        };
        if protocol_version != PROTOCOL_VERSION {
            return Err(SttError::Protocol(format!(
                "the worker reports {protocol_version}, exactly {PROTOCOL_VERSION} is required"
            )));
        }
        worker.handshake = HandshakeInfo {
            protocol_version,
            worker_version,
            capabilities,
        };

        worker
            .send(serde_json::json!({ "type": "handshake-ack" }))
            .await?;
        worker
            .wait_for(
                |event| matches!(event, WorkerEvent::Status { phase } if phase == "started"),
                HANDSHAKE_TIMEOUT,
                "status started",
            )
            .await?;
        Ok(worker)
    }

    pub fn handshake(&self) -> &HandshakeInfo {
        &self.handshake
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// The last diagnostic lines from `stderr`; no audio, no transcript text.
    pub async fn diagnostics(&self) -> Vec<String> {
        self.diagnostics.lock().await.iter().cloned().collect()
    }

    /// The next event in arrival order, including events buffered by
    /// [`SttWorker::wait_for`].
    pub async fn next_event(&mut self) -> Option<WorkerEvent> {
        if let Some(event) = self.pending.pop_front() {
            return Some(event);
        }
        self.events.recv().await
    }

    /// Waits for the first event that matches `predicate`. Other events stay in
    /// `pending` and keep their order for [`SttWorker::next_event`].
    pub async fn wait_for<F>(
        &mut self,
        predicate: F,
        timeout: Duration,
        what: &str,
    ) -> Result<WorkerEvent, SttError>
    where
        F: Fn(&WorkerEvent) -> bool,
    {
        // Events that were buffered earlier keep their place: only a match is
        // taken out, everything else stays readable through `next_event`.
        if let Some(index) = self.pending.iter().position(&predicate) {
            return Ok(self.pending.remove(index).expect("index is in range"));
        }
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err(SttError::Timeout(what.to_string()));
            }
            match tokio::time::timeout(remaining, self.events.recv()).await {
                Ok(Some(event)) => {
                    if predicate(&event) {
                        return Ok(event);
                    }
                    self.pending.push_back(event);
                }
                Ok(None) => return Err(SttError::Exited),
                Err(_) => return Err(SttError::Timeout(what.to_string())),
            }
        }
    }

    /// A second handle to the same worker process. It can send commands
    /// while another task reads the event stream; that is what the live
    /// session needs: the audio pump writes, the event task reads.
    pub fn writer(&self) -> WorkerWriter {
        WorkerWriter {
            child: Arc::clone(&self.child),
            exited: Arc::clone(&self.exited),
        }
    }

    async fn send(&self, command: serde_json::Value) -> Result<(), SttError> {
        if self.has_exited() {
            return Err(SttError::Exited);
        }
        let mut line = serde_json::to_vec(&command)?;
        line.push(b'\n');
        let mut guard = self.child.lock().await;
        let child = guard.as_mut().ok_or(SttError::Exited)?;
        child
            .write(&line)
            .map_err(|error| SttError::Spawn(error.to_string()))?;
        Ok(())
    }

    /// Loads a GGUF model and returns its capabilities.
    pub async fn load(&mut self, model_path: &Path, threads: i32) -> Result<LoadedInfo, SttError> {
        self.send(serde_json::json!({
            "type": "load",
            "model_path": model_path.to_string_lossy(),
            "threads": threads,
        }))
        .await?;
        let event = self
            .wait_for(
                |event| {
                    matches!(
                        event,
                        WorkerEvent::Loaded { .. } | WorkerEvent::Error { .. }
                    )
                },
                LOAD_TIMEOUT,
                "load",
            )
            .await;
        // Ein Timeout ohne den Grund ist nicht hilfreich: die Diagnosezeilen
        // des Workers (stderr) nennen den echten Grund, zum Beispiel ein
        // unlesbares Modell oder einen fehlenden Speicher.
        let event = match event {
            Ok(event) => event,
            Err(error @ SttError::Timeout(_)) => {
                let details = self.diagnostics().await;
                let tail = details
                    .iter()
                    .rev()
                    .take(3)
                    .cloned()
                    .collect::<Vec<String>>()
                    .join(" | ");
                if tail.is_empty() {
                    return Err(error);
                }
                return Err(SttError::Timeout(format!("load ({tail})")));
            }
            Err(error) => return Err(error),
        };
        match event {
            WorkerEvent::Loaded {
                arch,
                variant,
                backend,
                streaming,
                languages,
                max_audio_ms,
                load_ms,
            } => Ok(LoadedInfo {
                arch,
                variant,
                backend,
                streaming,
                languages,
                max_audio_ms,
                load_ms,
            }),
            other => Err(other.into_error()),
        }
    }

    /// Opens a stream session. A second stream while one is active is rejected
    /// by the worker with `BUSY`.
    pub async fn stream_begin(
        &mut self,
        stream_id: &str,
        language: Option<&str>,
        geometry: StreamGeometry,
    ) -> Result<(), SttError> {
        let mut command = serde_json::json!({ "type": "stream-begin", "stream_id": stream_id });
        if let Some(language) = language {
            command["language"] = language.into();
        }
        if let Some(left_ms) = geometry.left_ms {
            command["left_ms"] = left_ms.into();
        }
        if let Some(chunk_ms) = geometry.chunk_ms {
            command["chunk_ms"] = chunk_ms.into();
        }
        if let Some(right_ms) = geometry.right_ms {
            command["right_ms"] = right_ms.into();
        }
        self.send(command).await?;
        let stream_id = stream_id.to_string();
        match self
            .wait_for(
                move |event| match event {
                    WorkerEvent::StreamStarted { stream_id: id } => *id == stream_id,
                    WorkerEvent::Error { .. } => true,
                    _ => false,
                },
                STREAM_BEGIN_TIMEOUT,
                "stream-begin",
            )
            .await?
        {
            WorkerEvent::StreamStarted { .. } => Ok(()),
            other => Err(other.into_error()),
        }
    }

    /// Sends one chunk of PCM16 little endian, 16 kHz mono.
    pub async fn audio(&mut self, stream_id: &str, pcm16: &[u8]) -> Result<(), SttError> {
        self.send(serde_json::json!({
            "type": "audio",
            "stream_id": stream_id,
            "sample_rate": SAMPLE_RATE,
            "pcm16_base64": BASE64.encode(pcm16),
        }))
        .await
    }

    /// Drops the buffered audio of the stream (pause and resume).
    pub async fn stream_reset(&mut self, stream_id: &str) -> Result<(), SttError> {
        self.send(serde_json::json!({ "type": "stream-reset", "stream_id": stream_id }))
            .await
    }

    /// Closes the stream and returns its final transcript.
    pub async fn finalize(&mut self, stream_id: &str) -> Result<Transcript, SttError> {
        self.send(serde_json::json!({ "type": "stream-finalize", "stream_id": stream_id }))
            .await?;
        let stream_id = stream_id.to_string();
        match self
            .wait_for(
                move |event| match event {
                    WorkerEvent::Final { stream_id: id, .. } => *id == stream_id,
                    WorkerEvent::Error { .. } => true,
                    _ => false,
                },
                FINALIZE_TIMEOUT,
                "stream-finalize",
            )
            .await?
        {
            WorkerEvent::Final {
                text,
                language,
                tokens,
                segments,
                ..
            } => Ok(Transcript {
                text,
                language,
                tokens,
                segments,
            }),
            other => Err(other.into_error()),
        }
    }

    /// Transcribes a local 16 kHz mono WAV file.
    pub async fn transcribe_file(
        &mut self,
        job_id: &str,
        path: &Path,
        language: Option<&str>,
        timeout: Duration,
    ) -> Result<FileResult, SttError> {
        let mut command = serde_json::json!({
            "type": "transcribe-file",
            "job_id": job_id,
            "path": path.to_string_lossy(),
        });
        if let Some(language) = language {
            command["language"] = language.into();
        }
        self.send(command).await?;
        let job_id = job_id.to_string();
        match self
            .wait_for(
                move |event| match event {
                    WorkerEvent::FileResult { job_id: id, .. } => *id == job_id,
                    WorkerEvent::Error { .. } => true,
                    _ => false,
                },
                timeout,
                "transcribe-file",
            )
            .await?
        {
            WorkerEvent::FileResult {
                job_id,
                text,
                language,
                tokens,
                segments,
                timings,
            } => Ok(FileResult {
                job_id,
                transcript: Transcript {
                    text,
                    language,
                    tokens,
                    segments,
                },
                timings,
            }),
            other => Err(other.into_error()),
        }
    }

    /// Cancels a stream or a file job. The worker answers with `CANCELLED`.
    pub async fn cancel(
        &mut self,
        stream_id: Option<&str>,
        job_id: Option<&str>,
    ) -> Result<(), SttError> {
        let mut command = serde_json::json!({ "type": "cancel" });
        if let Some(stream_id) = stream_id {
            command["stream_id"] = stream_id.into();
        }
        if let Some(job_id) = job_id {
            command["job_id"] = job_id.into();
        }
        self.send(command).await
    }

    /// Asks the worker to end and waits briefly before killing it.
    pub async fn shutdown(&mut self) -> Result<(), SttError> {
        let _ = self.send(serde_json::json!({ "type": "shutdown" })).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        self.kill().await
    }

    /// Ends the process without waiting for a clean shutdown.
    pub async fn kill(&mut self) -> Result<(), SttError> {
        let mut guard = self.child.lock().await;
        if let Some(child) = guard.take() {
            child
                .kill()
                .map_err(|error| SttError::Spawn(error.to_string()))?;
        }
        Ok(())
    }
}

async fn push_diagnostic(diagnostics: &Arc<Mutex<VecDeque<String>>>, line: String) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }
    let mut guard = diagnostics.lock().await;
    if guard.len() >= DIAGNOSTIC_LINES {
        guard.pop_front();
    }
    guard.push_back(trimmed.to_string());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_documented_event() {
        let handshake: WorkerEvent = serde_json::from_str(
            r#"{"type":"handshake","protocol_version":"1.0.0","worker_version":"0.3.3","capabilities":["streaming"]}"#,
        )
        .unwrap();
        assert_eq!(
            handshake,
            WorkerEvent::Handshake {
                protocol_version: "1.0.0".into(),
                worker_version: "0.3.3".into(),
                capabilities: vec!["streaming".into()],
            }
        );

        let text: WorkerEvent = serde_json::from_str(
            r#"{"type":"text","stream_id":"mic","committed":"Hal","tentative":"lo","full":"Hallo","revision":2,"input_received_ms":2080,"buffered_ms":2080}"#,
        )
        .unwrap();
        match text {
            WorkerEvent::Text {
                committed,
                tentative,
                revision,
                ..
            } => {
                assert_eq!(committed, "Hal");
                assert_eq!(tentative, "lo");
                assert_eq!(revision, 2);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let final_event: WorkerEvent = serde_json::from_str(
            r#"{"type":"final","stream_id":"mic","text":"Hallo","language":null,"tokens":[{"t0_ms":0,"t1_ms":100,"text":"Hal"}],"segments":[]}"#,
        )
        .unwrap();
        assert!(matches!(final_event, WorkerEvent::Final { .. }));

        let error: WorkerEvent = serde_json::from_str(
            r#"{"type":"error","code":"BUSY","message":"busy","stream_id":"speaker"}"#,
        )
        .unwrap();
        assert_eq!(
            error.into_error().to_string(),
            "The STT worker reported BUSY: busy"
        );
    }

    #[test]
    fn rejects_unknown_or_incomplete_events() {
        assert!(serde_json::from_str::<WorkerEvent>(r#"{"type":"nope"}"#).is_err());
        assert!(serde_json::from_str::<WorkerEvent>("not json").is_err());
        assert!(
            serde_json::from_str::<WorkerEvent>(r#"{"type":"text","stream_id":"mic"}"#).is_err()
        );
    }

    #[test]
    fn worker_candidates_cover_the_portable_layout() {
        let dir = PathBuf::from("C:\\Apps\\MeetingNotes");
        let candidates = worker_candidates(&dir);
        assert_eq!(candidates.len(), 1);
        assert!(candidates[0].ends_with("MeetingNotesStt.exe"));
    }

    #[tokio::test]
    async fn wait_for_keeps_the_order_of_other_events() {
        let (tx, events) = mpsc::channel(4);
        let mut worker = SttWorker {
            child: Arc::new(Mutex::new(None)),
            events,
            pending: VecDeque::new(),
            diagnostics: Arc::new(Mutex::new(VecDeque::new())),
            exited: Arc::new(AtomicBool::new(false)),
            handshake: HandshakeInfo {
                protocol_version: PROTOCOL_VERSION.into(),
                worker_version: "test".into(),
                capabilities: Vec::new(),
            },
        };
        tx.send(WorkerEvent::Text {
            stream_id: "mic".into(),
            committed: "a".into(),
            tentative: String::new(),
            full: "a".into(),
            revision: 1,
            input_received_ms: 1,
            buffered_ms: 1,
        })
        .await
        .unwrap();
        tx.send(WorkerEvent::StreamStarted {
            stream_id: "mic".into(),
        })
        .await
        .unwrap();

        let started = worker
            .wait_for(
                |event| matches!(event, WorkerEvent::StreamStarted { .. }),
                Duration::from_secs(1),
                "stream-started",
            )
            .await
            .unwrap();
        assert!(matches!(started, WorkerEvent::StreamStarted { .. }));
        // The text event that arrived first must still be readable; a missing
        // event would block here instead of failing.
        let next = tokio::time::timeout(Duration::from_secs(1), worker.next_event())
            .await
            .expect("the buffered text event must not be lost")
            .unwrap();
        assert!(matches!(next, WorkerEvent::Text { .. }));
    }

    #[tokio::test]
    async fn a_match_inside_the_buffer_leaves_earlier_events_in_place() {
        let (_tx, events) = mpsc::channel(1);
        let mut worker = SttWorker {
            child: Arc::new(Mutex::new(None)),
            events,
            pending: VecDeque::new(),
            diagnostics: Arc::new(Mutex::new(VecDeque::new())),
            exited: Arc::new(AtomicBool::new(false)),
            handshake: HandshakeInfo {
                protocol_version: PROTOCOL_VERSION.into(),
                worker_version: "test".into(),
                capabilities: Vec::new(),
            },
        };
        worker.pending.push_back(WorkerEvent::Text {
            stream_id: "mic".into(),
            committed: "a".into(),
            tentative: String::new(),
            full: "a".into(),
            revision: 1,
            input_received_ms: 1,
            buffered_ms: 1,
        });
        worker.pending.push_back(WorkerEvent::Status {
            phase: "stopped".into(),
        });

        let status = worker
            .wait_for(
                |event| matches!(event, WorkerEvent::Status { .. }),
                Duration::from_millis(200),
                "status",
            )
            .await
            .unwrap();
        assert!(matches!(status, WorkerEvent::Status { .. }));
        assert_eq!(worker.pending.len(), 1, "the earlier event stays buffered");
        assert!(matches!(
            worker.next_event().await,
            Some(WorkerEvent::Text { .. })
        ));
    }

    #[tokio::test]
    async fn wait_for_reports_a_timeout_and_a_closed_channel() {
        let (tx, events) = mpsc::channel(1);
        let mut worker = SttWorker {
            child: Arc::new(Mutex::new(None)),
            events,
            pending: VecDeque::new(),
            diagnostics: Arc::new(Mutex::new(VecDeque::new())),
            exited: Arc::new(AtomicBool::new(false)),
            handshake: HandshakeInfo {
                protocol_version: PROTOCOL_VERSION.into(),
                worker_version: "test".into(),
                capabilities: Vec::new(),
            },
        };
        let timeout = worker
            .wait_for(
                |event| matches!(event, WorkerEvent::Loaded { .. }),
                Duration::from_millis(50),
                "load",
            )
            .await
            .unwrap_err();
        assert!(matches!(timeout, SttError::Timeout(what) if what == "load"));

        drop(tx);
        let exited = worker
            .wait_for(
                |event| matches!(event, WorkerEvent::Loaded { .. }),
                Duration::from_secs(1),
                "load",
            )
            .await
            .unwrap_err();
        assert!(matches!(exited, SttError::Exited));
    }

    #[tokio::test]
    async fn sending_without_a_child_reports_an_exit() {
        let (_tx, events) = mpsc::channel(1);
        let mut worker = SttWorker {
            child: Arc::new(Mutex::new(None)),
            events,
            pending: VecDeque::new(),
            diagnostics: Arc::new(Mutex::new(VecDeque::new())),
            exited: Arc::new(AtomicBool::new(false)),
            handshake: HandshakeInfo {
                protocol_version: PROTOCOL_VERSION.into(),
                worker_version: "test".into(),
                capabilities: Vec::new(),
            },
        };
        assert!(matches!(
            worker.audio("mic", &[0, 0]).await.unwrap_err(),
            SttError::Exited
        ));
    }

    #[test]
    fn audio_lines_carry_base64_and_the_expected_rate() {
        let command = serde_json::json!({
            "type": "audio",
            "stream_id": "mic",
            "sample_rate": SAMPLE_RATE,
            "pcm16_base64": BASE64.encode([1u8, 0, 2, 0]),
        });
        let line = command.to_string();
        assert!(line.contains(r#""sample_rate":16000"#), "{line}");
        assert!(line.contains(r#""pcm16_base64":"AQACAA==""#), "{line}");
    }
}
