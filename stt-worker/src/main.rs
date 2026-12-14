//! Meeting Notes STT worker (T-541).
//!
//! A separate process that owns the native transcribe.cpp engine. The Tauri
//! main process drives it with JSON lines on `stdin` and reads events from
//! `stdout`; diagnostics go to `stderr`. Keeping the engine out of the UI
//! process isolates crashes and long-running inference from the app.
//!
//! The command loop never blocks on the stream: audio and stream control
//! messages wait in `State::pending` until the stream thread has room. That
//! keeps `cancel` and `shutdown` responsive while the decoder is busy.

mod audio;
mod engine;
mod protocol;

use std::collections::VecDeque;
use std::io::{self, BufRead, BufWriter, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use engine::{Engine, StreamConfig, StreamMsg};
use protocol::{Command, Event, PROTOCOL_VERSION};
use transcribe_cpp::{init_backends_default, CancelToken};

/// Audio chunks the stream thread buffers. At 100 ms per chunk this is
/// roughly three seconds of audio.
const AUDIO_QUEUE_CHUNKS: usize = 32;

/// Audio chunks the command loop holds back while the stream thread is busy.
/// Together with `AUDIO_QUEUE_CHUNKS` the worker absorbs a burst of about ten
/// seconds before it reports `AUDIO_BACKLOG`.
const PENDING_LIMIT: usize = 64;

/// How often the command loop looks for a free queue slot while audio waits.
const FLUSH_INTERVAL: Duration = Duration::from_millis(5);

struct StreamHandle {
    id: String,
    messages: SyncSender<StreamMsg>,
    cancel: CancelToken,
    alive: Arc<AtomicBool>,
}

struct JobHandle {
    id: String,
    cancel: CancelToken,
    alive: Arc<AtomicBool>,
}

#[derive(Default)]
struct State {
    handshake_ack: bool,
    engine: Engine,
    stream: Option<StreamHandle>,
    job: Option<JobHandle>,
    /// Messages for the active stream that still wait for a free queue slot,
    /// in send order.
    pending: VecDeque<StreamMsg>,
}

impl State {
    fn stream_alive(&self) -> bool {
        self.stream
            .as_ref()
            .is_some_and(|handle| handle.alive.load(Ordering::SeqCst))
    }

    fn job_alive(&self) -> bool {
        self.job
            .as_ref()
            .is_some_and(|handle| handle.alive.load(Ordering::SeqCst))
    }

    fn busy(&self) -> bool {
        self.stream_alive() || self.job_alive()
    }

    /// Requests cancellation and drops the senders so the threads end.
    fn stop_all(&mut self) {
        self.pending.clear();
        if let Some(stream) = self.stream.take() {
            stream.cancel.cancel();
            let _ = stream.messages.try_send(StreamMsg::Cancel);
        }
        if let Some(job) = self.job.take() {
            job.cancel.cancel();
        }
    }

    /// Hands as many pending messages to the stream thread as fit.
    fn flush_pending(&mut self, events: &Sender<Event>) {
        let Some(stream) = self.stream.as_ref() else {
            self.pending.clear();
            return;
        };
        if !stream.alive.load(Ordering::SeqCst) {
            self.pending.clear();
            return;
        }
        while let Some(message) = self.pending.pop_front() {
            match stream.messages.try_send(message) {
                Ok(()) => {}
                Err(TrySendError::Full(message)) => {
                    self.pending.push_front(message);
                    return;
                }
                Err(TrySendError::Disconnected(_)) => {
                    self.pending.clear();
                    let _ = events.send(error(
                        "STREAM_CLOSED",
                        "der Stream ist beendet",
                        Some(stream.id.clone()),
                        None,
                    ));
                    return;
                }
            }
        }
    }
}

fn error(
    code: &str,
    message: impl Into<String>,
    stream_id: Option<String>,
    job_id: Option<String>,
) -> Event {
    Event::Error {
        code: code.to_string(),
        message: message.into(),
        stream_id,
        job_id,
    }
}

fn handshake_event() -> Event {
    Event::Handshake {
        protocol_version: PROTOCOL_VERSION.to_string(),
        worker_version: env!("CARGO_PKG_VERSION").to_string(),
        capabilities: vec![
            "transcription".to_string(),
            "streaming".to_string(),
            "file".to_string(),
            "cancel".to_string(),
        ],
    }
}

fn write_events(events: Receiver<Event>) {
    let stdout = io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    while let Ok(event) = events.recv() {
        if serde_json::to_writer(&mut out, &event).is_ok() {
            let _ = out.write_all(b"\n");
            let _ = out.flush();
        }
    }
}

/// Reads `stdin` on its own thread so a busy stream cannot delay commands.
fn read_commands(commands: Sender<Result<Command, String>>) {
    let mut malformed: u64 = 0;
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<Command>(&line).map_err(|failure| {
            malformed += 1;
            if malformed == 1 || malformed.is_multiple_of(1000) {
                eprintln!("[stt] unbekannte Zeile ({malformed}): {failure}");
            }
            failure.to_string()
        });
        if commands.send(parsed).is_err() {
            break;
        }
    }
}

/// Handles one command. Returns `true` when the worker should stop.
fn handle(command: Command, state: &mut State, events: &Sender<Event>) -> bool {
    match command {
        Command::HandshakeAck => {
            state.handshake_ack = true;
            let _ = events.send(Event::Status {
                phase: "started".to_string(),
            });
        }
        Command::Load {
            model_path,
            threads,
        } => {
            if !state.handshake_ack {
                let _ = events.send(error(
                    "HANDSHAKE_REQUIRED",
                    "zuerst handshake-ack senden",
                    None,
                    None,
                ));
                return false;
            }
            if state.busy() {
                let _ = events.send(error(
                    "BUSY",
                    "ein Stream oder Dateiauftrag laeuft",
                    None,
                    None,
                ));
                return false;
            }
            match state.engine.load(&PathBuf::from(model_path), threads) {
                Ok(info) => {
                    let _ = events.send(Event::Loaded {
                        arch: info.arch,
                        variant: info.variant,
                        backend: info.backend,
                        streaming: info.streaming,
                        languages: info.languages,
                        max_audio_ms: info.max_audio_ms,
                        load_ms: info.load_ms,
                    });
                }
                Err(failure) => {
                    let _ =
                        events.send(error("MODEL_LOAD_FAILED", failure.to_string(), None, None));
                }
            }
        }
        Command::StreamBegin {
            stream_id,
            language,
            left_ms,
            chunk_ms,
            right_ms,
        } => {
            if !state.handshake_ack {
                let _ = events.send(error(
                    "HANDSHAKE_REQUIRED",
                    "zuerst handshake-ack senden",
                    Some(stream_id),
                    None,
                ));
                return false;
            }
            if state.busy() {
                let _ = events.send(error(
                    "BUSY",
                    "ein Stream oder Dateiauftrag laeuft bereits",
                    Some(stream_id),
                    None,
                ));
                return false;
            }
            let model = match state.engine.model() {
                Ok(model) => model,
                Err(failure) => {
                    let _ = events.send(error(
                        "MODEL_REQUIRED",
                        failure.to_string(),
                        Some(stream_id),
                        None,
                    ));
                    return false;
                }
            };
            if !state.stream_alive() {
                state.stream = None;
            }
            let defaults = StreamConfig::default();
            let config = StreamConfig {
                language,
                left_ms: left_ms.unwrap_or(defaults.left_ms),
                chunk_ms: chunk_ms.unwrap_or(defaults.chunk_ms),
                right_ms: right_ms.unwrap_or(defaults.right_ms),
            };
            let (messages, receiver) = mpsc::sync_channel::<StreamMsg>(AUDIO_QUEUE_CHUNKS);
            let cancel = CancelToken::new();
            let thread_cancel = cancel.clone();
            let alive = Arc::new(AtomicBool::new(true));
            let thread_alive = Arc::clone(&alive);
            let thread_events = events.clone();
            let thread_id = stream_id.clone();
            let threads = state.engine.threads();
            thread::spawn(move || {
                engine::run_stream(
                    model,
                    threads,
                    config,
                    thread_id,
                    receiver,
                    thread_events,
                    thread_cancel,
                );
                thread_alive.store(false, Ordering::SeqCst);
            });
            state.pending.clear();
            state.stream = Some(StreamHandle {
                id: stream_id,
                messages,
                cancel,
                alive,
            });
        }
        Command::Audio {
            stream_id,
            sample_rate,
            pcm16_base64,
        } => {
            if sample_rate != audio::SAMPLE_RATE {
                let _ = events.send(error(
                    "UNSUPPORTED_RATE",
                    format!("erwartet {} Hz, erhalten {sample_rate}", audio::SAMPLE_RATE),
                    Some(stream_id),
                    None,
                ));
                return false;
            }
            if !state.stream_alive()
                || state.stream.as_ref().map(|s| s.id.as_str()) != Some(stream_id.as_str())
            {
                let _ = events.send(error(
                    "UNKNOWN_STREAM",
                    "kein aktiver Stream mit dieser ID",
                    Some(stream_id),
                    None,
                ));
                return false;
            }
            let pcm = match audio::pcm16_base64_to_f32(&pcm16_base64) {
                Ok(pcm) => pcm,
                Err(failure) => {
                    let _ = events.send(error(
                        "INVALID_AUDIO",
                        failure.to_string(),
                        Some(stream_id),
                        None,
                    ));
                    return false;
                }
            };
            if state.pending.len() >= PENDING_LIMIT {
                // The decoder does not keep up. The worker reports the backlog
                // and ends the stream instead of dropping samples silently; the
                // app decides whether to restart with a larger geometry or to
                // transcribe the recording afterwards (T-541).
                let _ = events.send(error(
                    "AUDIO_BACKLOG",
                    format!(
                        "der Stream kommt nicht mit: {} Chunks warten, mehr als {PENDING_LIMIT} werden nicht angenommen",
                        state.pending.len()
                    ),
                    Some(stream_id.clone()),
                    None,
                ));
                state.pending.clear();
                if let Some(stream) = state.stream.take() {
                    stream.cancel.cancel();
                    let _ = stream.messages.try_send(StreamMsg::Cancel);
                }
                return false;
            }
            state.pending.push_back(StreamMsg::Audio(pcm));
        }
        Command::StreamFinalize { stream_id } => {
            queue_stream_message(state, events, stream_id, true);
        }
        Command::StreamReset { stream_id } => {
            queue_stream_message(state, events, stream_id, false);
        }
        Command::TranscribeFile {
            job_id,
            path,
            language,
        } => {
            if !state.handshake_ack {
                let _ = events.send(error(
                    "HANDSHAKE_REQUIRED",
                    "zuerst handshake-ack senden",
                    None,
                    Some(job_id),
                ));
                return false;
            }
            // Ein gerade fertig gewordener Dateiauftrag haelt seinen Thread
            // noch einen Moment. Auf das Ende warten statt BUSY zu melden:
            // sonst schlaegt der naechste Auftrag derselben App fehl.
            if !state.stream_alive() && state.job_alive() {
                for _ in 0..200 {
                    if !state.job_alive() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            if state.busy() {
                let _ = events.send(error(
                    "BUSY",
                    "ein Stream oder Dateiauftrag laeuft bereits",
                    None,
                    Some(job_id),
                ));
                return false;
            }
            let model = match state.engine.model() {
                Ok(model) => model,
                Err(failure) => {
                    let _ = events.send(error(
                        "MODEL_REQUIRED",
                        failure.to_string(),
                        None,
                        Some(job_id),
                    ));
                    return false;
                }
            };
            if !state.job_alive() {
                state.job = None;
            }
            let cancel = CancelToken::new();
            let thread_cancel = cancel.clone();
            let alive = Arc::new(AtomicBool::new(true));
            let thread_alive = Arc::clone(&alive);
            let thread_events = events.clone();
            let thread_id = job_id.clone();
            let threads = state.engine.threads();
            thread::spawn(move || {
                engine::transcribe_file(
                    model,
                    threads,
                    &PathBuf::from(path),
                    language,
                    thread_id,
                    thread_events,
                    thread_cancel,
                );
                thread_alive.store(false, Ordering::SeqCst);
            });
            state.job = Some(JobHandle {
                id: job_id,
                cancel,
                alive,
            });
        }
        Command::Cancel { stream_id, job_id } => {
            if let (Some(stream_id), Some(stream)) = (stream_id, state.stream.as_ref()) {
                if stream.id == stream_id {
                    stream.cancel.cancel();
                    state.pending.clear();
                    let _ = stream.messages.try_send(StreamMsg::Cancel);
                }
            }
            if let (Some(job_id), Some(job)) = (job_id, state.job.as_ref()) {
                if job.id == job_id {
                    job.cancel.cancel();
                }
            }
        }
        Command::Shutdown => return true,
    }
    false
}

/// Queues `finalize` or `reset` behind the audio that is still waiting, so the
/// stream thread sees them in send order.
fn queue_stream_message(
    state: &mut State,
    events: &Sender<Event>,
    stream_id: String,
    finalize: bool,
) {
    let known = state
        .stream
        .as_ref()
        .is_some_and(|stream| stream.id == stream_id && stream.alive.load(Ordering::SeqCst));
    if !known {
        let _ = events.send(error(
            "UNKNOWN_STREAM",
            "kein aktiver Stream mit dieser ID",
            Some(stream_id),
            None,
        ));
        return;
    }
    state.pending.push_back(if finalize {
        StreamMsg::Finalize
    } else {
        StreamMsg::Reset
    });
}

fn main() -> ExitCode {
    let _ = init_backends_default();

    let (events, event_receiver) = mpsc::channel::<Event>();
    let writer = thread::spawn(move || write_events(event_receiver));
    let _ = events.send(handshake_event());

    let (commands, command_receiver) = mpsc::channel::<Result<Command, String>>();
    let reader = thread::spawn(move || read_commands(commands));

    let mut state = State::default();
    let mut stop = false;
    loop {
        state.flush_pending(&events);
        let next = if state.pending.is_empty() {
            command_receiver
                .recv()
                .map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            command_receiver.recv_timeout(FLUSH_INTERVAL)
        };
        match next {
            Ok(Ok(command)) => {
                if handle(command, &mut state, &events) {
                    stop = true;
                    break;
                }
            }
            Ok(Err(message)) => {
                let _ = events.send(error("UNKNOWN_COMMAND", message, None, None));
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    state.stop_all();
    let _ = events.send(Event::Status {
        phase: "stopped".to_string(),
    });
    drop(events);

    // Give the worker threads a moment to leave their compute call and the
    // writer a moment to flush the last lines; the process does not wait for
    // a stuck native call.
    let threads_deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < threads_deadline && state.busy() {
        thread::sleep(Duration::from_millis(50));
    }
    let writer_deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < writer_deadline && !writer.is_finished() {
        thread::sleep(Duration::from_millis(20));
    }
    // The reader thread stays blocked on `stdin` until the process ends; joining
    // it here would keep the worker alive after a `shutdown` command.
    drop(reader);
    eprintln!("[stt] worker ended (shutdown command: {stop})");
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_messages_are_dropped_without_a_stream() {
        let (events, _receiver) = mpsc::channel::<Event>();
        let mut state = State::default();
        state.pending.push_back(StreamMsg::Reset);
        state.pending.push_back(StreamMsg::Audio(vec![0.0; 16]));
        state.flush_pending(&events);
        assert!(state.pending.is_empty());
    }

    #[test]
    fn pending_messages_keep_their_order_when_the_queue_is_full() {
        let (events, _receiver) = mpsc::channel::<Event>();
        let (messages, receiver) = mpsc::sync_channel::<StreamMsg>(1);
        let mut state = State {
            stream: Some(StreamHandle {
                id: "mic".to_string(),
                messages,
                cancel: CancelToken::new(),
                alive: Arc::new(AtomicBool::new(true)),
            }),
            ..State::default()
        };
        state.pending.push_back(StreamMsg::Audio(vec![0.1]));
        state.pending.push_back(StreamMsg::Finalize);

        state.flush_pending(&events);
        assert_eq!(state.pending.len(), 1, "the second message waits");

        // The stream thread takes the first chunk; the next flush moves the
        // finalize behind it.
        assert!(matches!(receiver.recv().unwrap(), StreamMsg::Audio(_)));
        state.flush_pending(&events);
        assert!(state.pending.is_empty());
        assert!(matches!(receiver.recv().unwrap(), StreamMsg::Finalize));
    }

    #[test]
    fn control_messages_need_a_live_stream_with_the_same_id() {
        let (events, receiver) = mpsc::channel::<Event>();
        let mut state = State::default();
        queue_stream_message(&mut state, &events, "mic".to_string(), true);
        let event = receiver.recv().unwrap();
        match event {
            Event::Error {
                code, stream_id, ..
            } => {
                assert_eq!(code, "UNKNOWN_STREAM");
                assert_eq!(stream_id.as_deref(), Some("mic"));
            }
            other => panic!("unexpected event: {other:?}"),
        }
        assert!(state.pending.is_empty());
    }
}
