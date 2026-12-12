//! Model handling for the STT worker: loading, live streaming and file jobs.
//!
//! The native library allows one in-flight compute per model and an active
//! stream holds the model's stream lease. Streams and jobs therefore run on
//! their own thread, each with its own session, and the command loop keeps at
//! most one of them alive.

use std::path::Path;
use std::sync::mpsc::{Receiver, Sender};
use std::time::Instant;

use anyhow::{anyhow, Result};
use transcribe_cpp::{
    CancelToken, Model, ParakeetBufferedStreamOptions, RunOptions, SessionOptions, StreamExtension,
    StreamOptions, TimestampKind, Transcript,
};

use crate::audio;
use crate::protocol::{Event, SegmentOut, TimingsOut, TokenOut};

/// Geometry measured on the reference machine (context/parakeet-streaming-report.md).
///
/// The model only lists (L=70, C=1/2/7/13, R=0/1/2/3/4/7/13) encoder frames as
/// its training menu, but those on-menu geometries do not keep up on the Intel
/// N97: 5600/1040/1040 ms reached 0.64x realtime and 5600/560/560 ms 0.40x.
/// Off-menu 2800/4160/2080 ms measured 1.70x to 1.99x realtime on the reference
/// WAVs and produced the punctuation closest to the offline result; the first
/// text arrives after about 6.3 s of audio.
///
/// 2800/2080/2080 ms is the low-latency alternative (first text after 4.2 s) but
/// only reaches 0.98x realtime on `german.wav`, so it leaves no headroom for
/// real capture.
pub const DEFAULT_LEFT_MS: i32 = 2_800;
pub const DEFAULT_CHUNK_MS: i32 = 4_160;
pub const DEFAULT_RIGHT_MS: i32 = 2_080;

/// Samples per millisecond at 16 kHz.
const SAMPLES_PER_MS: usize = 16;

pub struct Engine {
    model: Option<Model>,
    threads: i32,
}

pub struct LoadedInfo {
    pub arch: String,
    pub variant: String,
    pub backend: String,
    pub streaming: bool,
    pub languages: Vec<String>,
    pub max_audio_ms: i64,
    pub load_ms: u128,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Engine {
    pub fn new() -> Self {
        Engine {
            model: None,
            threads: 0,
        }
    }

    /// Loads a GGUF model. `threads` of 0 keeps the library default, which
    /// measured faster than a fixed thread count on the reference machine.
    pub fn load(&mut self, path: &Path, threads: i32) -> Result<LoadedInfo> {
        let started = Instant::now();
        let model = Model::load(path).map_err(|error| anyhow!("Modell laden: {error}"))?;
        let capabilities = model
            .capabilities()
            .map_err(|error| anyhow!("Faehigkeiten lesen: {error}"))?;
        let info = LoadedInfo {
            arch: model.arch(),
            variant: model.variant(),
            backend: model.backend(),
            streaming: capabilities.supports_streaming,
            languages: capabilities.languages,
            max_audio_ms: capabilities.max_audio_ms,
            load_ms: started.elapsed().as_millis(),
        };
        self.threads = threads;
        self.model = Some(model);
        Ok(info)
    }

    pub fn model(&self) -> Result<Model> {
        self.model
            .clone()
            .ok_or_else(|| anyhow!("kein Modell geladen"))
    }

    pub fn threads(&self) -> i32 {
        self.threads
    }
}

#[derive(Debug, Clone)]
pub struct StreamConfig {
    pub language: Option<String>,
    pub left_ms: i32,
    pub chunk_ms: i32,
    pub right_ms: i32,
}

impl Default for StreamConfig {
    fn default() -> Self {
        StreamConfig {
            language: None,
            left_ms: DEFAULT_LEFT_MS,
            chunk_ms: DEFAULT_CHUNK_MS,
            right_ms: DEFAULT_RIGHT_MS,
        }
    }
}

/// Messages the command loop forwards to a running stream.
pub enum StreamMsg {
    Audio(Vec<f32>),
    Reset,
    Finalize,
    Cancel,
}

fn run_options(language: Option<&str>) -> RunOptions {
    RunOptions {
        language: language.map(str::to_string),
        timestamps: TimestampKind::Token,
        ..RunOptions::default()
    }
}

fn stream_options(config: &StreamConfig) -> StreamOptions {
    StreamOptions {
        family: Some(StreamExtension::ParakeetBuffered(
            ParakeetBufferedStreamOptions {
                left_ms: Some(config.left_ms),
                chunk_ms: Some(config.chunk_ms),
                right_ms: Some(config.right_ms),
            },
        )),
        ..StreamOptions::default()
    }
}

fn session_options(threads: i32) -> SessionOptions {
    SessionOptions {
        n_threads: threads,
        ..SessionOptions::default()
    }
}

fn tokens_of(transcript: &Transcript) -> Vec<TokenOut> {
    transcript
        .tokens
        .iter()
        .map(|token| TokenOut {
            t0_ms: token.t0_ms,
            t1_ms: token.t1_ms,
            text: token.text.clone(),
        })
        .collect()
}

fn segments_of(transcript: &Transcript) -> Vec<SegmentOut> {
    transcript
        .segments
        .iter()
        .map(|segment| SegmentOut {
            t0_ms: segment.t0_ms,
            t1_ms: segment.t1_ms,
            text: segment.text.clone(),
        })
        .collect()
}

fn error_event(
    code: &str,
    message: String,
    stream_id: Option<String>,
    job_id: Option<String>,
) -> Event {
    Event::Error {
        code: code.to_string(),
        message,
        stream_id,
        job_id,
    }
}

/// Runs one live stream until `Finalize`, `Cancel` or a closed channel.
/// The cancel token is installed on the session, so a cancel also interrupts a
/// `feed` call that is already inside the native decoder.
pub fn run_stream(
    model: Model,
    threads: i32,
    config: StreamConfig,
    stream_id: String,
    messages: Receiver<StreamMsg>,
    events: Sender<Event>,
    cancel: CancelToken,
) {
    let result = (|| -> Result<()> {
        let mut session = model
            .session_with(&session_options(threads))
            .map_err(|error| anyhow!("Session: {error}"))?;
        session.set_cancel_token(&cancel);
        let mut stream = session
            .stream(
                &run_options(config.language.as_deref()),
                &stream_options(&config),
            )
            .map_err(|error| anyhow!("Stream beginnen: {error}"))?;
        events
            .send(Event::StreamStarted {
                stream_id: stream_id.clone(),
            })
            .map_err(|_| anyhow!("Ereigniskanal geschlossen"))?;

        loop {
            match messages.recv() {
                Ok(StreamMsg::Audio(pcm)) => {
                    if cancel.is_cancelled() {
                        return Ok(());
                    }
                    let update = stream
                        .feed(&pcm)
                        .map_err(|error| anyhow!("Feed: {error}"))?;
                    if update.result_changed {
                        let text = stream.text();
                        events
                            .send(Event::Text {
                                stream_id: stream_id.clone(),
                                committed: text.committed,
                                tentative: text.tentative,
                                full: text.full,
                                revision: update.revision,
                                input_received_ms: update.input_received_ms,
                                buffered_ms: update.buffered_ms,
                            })
                            .map_err(|_| anyhow!("Ereigniskanal geschlossen"))?;
                    }
                }
                Ok(StreamMsg::Reset) => stream.reset(),
                Ok(StreamMsg::Finalize) => {
                    stream
                        .finalize()
                        .map_err(|error| anyhow!("Finalisieren: {error}"))?;
                    let snapshot = stream.snapshot();
                    events
                        .send(Event::Final {
                            stream_id: stream_id.clone(),
                            text: snapshot.text.clone(),
                            language: snapshot.language.clone(),
                            tokens: tokens_of(&snapshot),
                            segments: segments_of(&snapshot),
                        })
                        .map_err(|_| anyhow!("Ereigniskanal geschlossen"))?;
                    return Ok(());
                }
                Ok(StreamMsg::Cancel) => return Ok(()),
                Err(_) => return Ok(()),
            }
        }
    })();

    if cancel.is_cancelled() {
        let _ = events.send(error_event(
            "CANCELLED",
            "Stream abgebrochen".to_string(),
            Some(stream_id),
            None,
        ));
    } else if let Err(error) = result {
        let _ = events.send(error_event(
            "STREAM_FAILED",
            error.to_string(),
            Some(stream_id),
            None,
        ));
    }
}

/// Feed step for file jobs. Small pieces keep the buffered stream on the same
/// path as live audio; larger steps shifted a word boundary in the reference
/// file.
const FILE_FEED_MS: usize = 100;

/// Transcribes a local WAV file. The file runs through the same buffered
/// stream as live audio, so memory stays bounded on long recordings.
pub fn transcribe_file(
    model: Model,
    threads: i32,
    path: &Path,
    language: Option<String>,
    job_id: String,
    events: Sender<Event>,
    cancel: CancelToken,
) {
    let result = (|| -> Result<()> {
        let pcm = audio::read_wav_16k_mono(path)?;
        let mut session = model
            .session_with(&session_options(threads))
            .map_err(|error| anyhow!("Session: {error}"))?;
        session.set_cancel_token(&cancel);
        let config = StreamConfig {
            language,
            ..StreamConfig::default()
        };
        let mut stream = session
            .stream(
                &run_options(config.language.as_deref()),
                &stream_options(&config),
            )
            .map_err(|error| anyhow!("Stream beginnen: {error}"))?;

        let step = FILE_FEED_MS * SAMPLES_PER_MS;
        for piece in pcm.chunks(step.max(1)) {
            if cancel.is_cancelled() {
                return Err(anyhow!("abgebrochen"));
            }
            stream
                .feed(piece)
                .map_err(|error| anyhow!("Feed: {error}"))?;
        }
        if cancel.is_cancelled() {
            return Err(anyhow!("abgebrochen"));
        }
        stream
            .finalize()
            .map_err(|error| anyhow!("Finalisieren: {error}"))?;
        let snapshot = stream.snapshot();
        events
            .send(Event::FileResult {
                job_id: job_id.clone(),
                text: snapshot.text.clone(),
                language: snapshot.language.clone(),
                tokens: tokens_of(&snapshot),
                segments: segments_of(&snapshot),
                timings: TimingsOut {
                    load_ms: snapshot.timings.load_ms,
                    mel_ms: snapshot.timings.mel_ms,
                    encode_ms: snapshot.timings.encode_ms,
                    decode_ms: snapshot.timings.decode_ms,
                },
            })
            .map_err(|_| anyhow!("Ereigniskanal geschlossen"))?;
        Ok(())
    })();

    if let Err(error) = result {
        let cancelled = cancel.is_cancelled();
        let _ = events.send(error_event(
            if cancelled {
                "CANCELLED"
            } else {
                "FILE_FAILED"
            },
            error.to_string(),
            None,
            Some(job_id),
        ));
    }
}
