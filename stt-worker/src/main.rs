//! Spike: proves that transcribe-cpp loads a GGUF model on Windows (static CPU
//! build), transcribes a WAV file offline and streams the same audio.
//!
//! Usage:
//!   MeetingNotes.Stt --model <gguf> --wav <16 kHz mono wav> [--language de]
//!                    [--stream] [--left-ms 5600] [--chunk-ms 560] [--right-ms 560]

use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Context, Result};
use transcribe_cpp::{
    init_backends_default, Model, ParakeetBufferedStreamOptions, RunOptions, SessionOptions,
    StreamExtension, StreamOptions, TimestampKind,
};

fn read_wav_16k_mono(path: &Path) -> Result<Vec<f32>> {
    let mut reader = hound::WavReader::open(path).with_context(|| format!("open {}", path.display()))?;
    let spec = reader.spec();
    if spec.channels != 1 || spec.sample_rate != 16_000 {
        bail!(
            "expected 16 kHz mono WAV, got {} Hz with {} channels",
            spec.sample_rate,
            spec.channels
        );
    }
    let samples = match spec.sample_format {
        hound::SampleFormat::Int => reader
            .samples::<i16>()
            .collect::<std::result::Result<Vec<i16>, _>>()?
            .into_iter()
            .map(|s| f32::from(s) / 32_768.0)
            .collect(),
        hound::SampleFormat::Float => reader.samples::<f32>().collect::<std::result::Result<Vec<f32>, _>>()?,
    };
    Ok(samples)
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let model_path = PathBuf::from(arg(&args, "--model").context("--model fehlt")?);
    let wav_path = PathBuf::from(arg(&args, "--wav").context("--wav fehlt")?);
    let language = arg(&args, "--language");
    let stream_mode = args.iter().any(|a| a == "--stream");
    let left_ms: i32 = arg(&args, "--left-ms").and_then(|v| v.parse().ok()).unwrap_or(5600);
    let chunk_ms: i32 = arg(&args, "--chunk-ms").and_then(|v| v.parse().ok()).unwrap_or(560);
    let right_ms: i32 = arg(&args, "--right-ms").and_then(|v| v.parse().ok()).unwrap_or(560);

    init_backends_default();

    let load_started = Instant::now();
    let model = Model::load(&model_path).map_err(|e| anyhow::anyhow!("Modell laden: {e}"))?;
    let caps = model.capabilities().map_err(|e| anyhow::anyhow!("capabilities: {e}"))?;
    println!("== model ==");
    println!("arch={} variant={} backend={}", model.arch(), model.variant(), model.backend());
    println!(
        "load_ms={} streaming={} language_detect={} max_timestamp={:?} max_audio_ms={} languages={}",
        load_started.elapsed().as_millis(),
        caps.supports_streaming,
        caps.supports_language_detect,
        caps.max_timestamp_kind,
        caps.max_audio_ms,
        caps.languages.len()
    );
    println!("native_sample_rate={}", caps.native_sample_rate);

    let pcm = read_wav_16k_mono(&wav_path)?;
    println!("audio: {} samples ({:.2} s)", pcm.len(), pcm.len() as f64 / 16_000.0);

    let mut session = model
        .session_with(&SessionOptions {
            n_threads: arg(&args, "--threads").and_then(|v| v.parse().ok()).unwrap_or(0),
            ..SessionOptions::default()
        })
        .map_err(|e| anyhow::anyhow!("session: {e}"))?;
    let run_options = RunOptions {
        language: language.clone(),
        timestamps: TimestampKind::Token,
        ..RunOptions::default()
    };

    if !stream_mode {
        let started = Instant::now();
        let result = session
            .run(&pcm, &run_options)
            .map_err(|e| anyhow::anyhow!("run: {e}"))?;
        let elapsed = started.elapsed();
        println!("== offline ==");
        println!("text: {}", result.text);
        println!("language: {:?}", result.language);
        println!("tokens: {} words: {} segments: {}", result.tokens.len(), result.words.len(), result.segments.len());
        println!(
            "timings_ms: load={:.1} mel={:.1} encode={:.1} decode={:.1}",
            result.timings.load_ms, result.timings.mel_ms, result.timings.encode_ms, result.timings.decode_ms
        );
        println!(
            "wall_ms={} realtime_factor={:.2}",
            elapsed.as_millis(),
            (pcm.len() as f64 / 16_000.0) / elapsed.as_secs_f64()
        );
        return Ok(());
    }

    println!("== stream (left={left_ms} chunk={chunk_ms} right={right_ms}) ==");
    let stream_options = StreamOptions {
        family: Some(StreamExtension::ParakeetBuffered(ParakeetBufferedStreamOptions {
            left_ms: Some(left_ms),
            chunk_ms: Some(chunk_ms),
            right_ms: Some(right_ms),
        })),
        ..StreamOptions::default()
    };
    let mut stream = session
        .stream(&run_options, &stream_options)
        .map_err(|e| anyhow::anyhow!("stream begin: {e}"))?;

    // 16 samples per millisecond at 16 kHz.
    let step = (chunk_ms as usize) * 16;
    let started = Instant::now();
    for piece in pcm.chunks(step) {
        let update = stream.feed(piece).map_err(|e| anyhow::anyhow!("feed: {e}"))?;
        let text = stream.text();
        if update.result_changed {
            println!(
                "t={:>5}ms buffered={:>5}ms committed={:?} tentative={:?}",
                update.input_received_ms, update.buffered_ms, text.committed, text.tentative
            );
        }
    }
    let update = stream.finalize().map_err(|e| anyhow::anyhow!("finalize: {e}"))?;
    let text = stream.text();
    let snapshot = stream.snapshot();
    println!("final: {}", text.full);
    println!(
        "final_update: is_final={} revision={} tokens={} language={:?}",
        update.is_final,
        update.revision,
        snapshot.tokens.len(),
        snapshot.language
    );
    println!(
        "wall_ms={} realtime_factor={:.2}",
        started.elapsed().as_millis(),
        (pcm.len() as f64 / 16_000.0) / started.elapsed().as_secs_f64()
    );
    Ok(())
}
