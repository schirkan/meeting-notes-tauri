//! JSON-Lines protocol of the STT worker (T-541).
//!
//! One JSON object per line, UTF-8, newline separated. `stdout` carries
//! protocol lines only; diagnostics go to `stderr`.

use serde::{Deserialize, Serialize};

/// Protocol version of the worker. The Tauri main process accepts exactly this
/// value, mirroring the sidecar handshake in T-201.
pub const PROTOCOL_VERSION: &str = "1.0.0";

fn default_sample_rate() -> u32 {
    16_000
}

/// Commands from the Tauri main process (`stdin`).
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Command {
    HandshakeAck,
    Load {
        model_path: String,
        #[serde(default)]
        threads: i32,
    },
    StreamBegin {
        stream_id: String,
        #[serde(default)]
        language: Option<String>,
        #[serde(default)]
        left_ms: Option<i32>,
        #[serde(default)]
        chunk_ms: Option<i32>,
        #[serde(default)]
        right_ms: Option<i32>,
    },
    Audio {
        stream_id: String,
        #[serde(default = "default_sample_rate")]
        sample_rate: u32,
        pcm16_base64: String,
    },
    StreamFinalize {
        stream_id: String,
    },
    StreamReset {
        stream_id: String,
    },
    TranscribeFile {
        job_id: String,
        path: String,
        #[serde(default)]
        language: Option<String>,
    },
    Cancel {
        #[serde(default)]
        stream_id: Option<String>,
        #[serde(default)]
        job_id: Option<String>,
    },
    Shutdown,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TokenOut {
    pub t0_ms: i64,
    pub t1_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SegmentOut {
    pub t0_ms: i64,
    pub t1_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TimingsOut {
    pub load_ms: f32,
    pub mel_ms: f32,
    pub encode_ms: f32,
    pub decode_ms: f32,
}

/// Events to the Tauri main process (`stdout`).
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Event {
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
        tokens: Vec<TokenOut>,
        segments: Vec<SegmentOut>,
    },
    FileResult {
        job_id: String,
        text: String,
        language: Option<String>,
        tokens: Vec<TokenOut>,
        segments: Vec<SegmentOut>,
        timings: TimingsOut,
    },
    Status {
        phase: String,
    },
    Error {
        code: String,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        stream_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        job_id: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_documented_commands() {
        let ack: Command = serde_json::from_str(r#"{"type":"handshake-ack"}"#).unwrap();
        assert_eq!(ack, Command::HandshakeAck);

        let load: Command =
            serde_json::from_str(r#"{"type":"load","model_path":"m.gguf","threads":4}"#).unwrap();
        assert_eq!(
            load,
            Command::Load {
                model_path: "m.gguf".into(),
                threads: 4
            }
        );

        let begin: Command = serde_json::from_str(
            r#"{"type":"stream-begin","stream_id":"mic","language":"de","chunk_ms":2080}"#,
        )
        .unwrap();
        assert_eq!(
            begin,
            Command::StreamBegin {
                stream_id: "mic".into(),
                language: Some("de".into()),
                left_ms: None,
                chunk_ms: Some(2080),
                right_ms: None
            }
        );

        let audio: Command =
            serde_json::from_str(r#"{"type":"audio","stream_id":"mic","pcm16_base64":"AAA="}"#)
                .unwrap();
        assert_eq!(
            audio,
            Command::Audio {
                stream_id: "mic".into(),
                sample_rate: 16_000,
                pcm16_base64: "AAA=".into()
            }
        );

        let cancel: Command =
            serde_json::from_str(r#"{"type":"cancel","job_id":"job-1"}"#).unwrap();
        assert_eq!(
            cancel,
            Command::Cancel {
                stream_id: None,
                job_id: Some("job-1".into())
            }
        );
    }

    #[test]
    fn rejects_unknown_commands() {
        assert!(serde_json::from_str::<Command>(r#"{"type":"nope"}"#).is_err());
        assert!(serde_json::from_str::<Command>("not json").is_err());
        assert!(serde_json::from_str::<Command>(r#"{"model_path":"m.gguf"}"#).is_err());
    }

    #[test]
    fn serializes_events_with_their_type_tag() {
        let event = Event::Text {
            stream_id: "mic".into(),
            committed: "Hallo".into(),
            tentative: String::new(),
            full: "Hallo".into(),
            revision: 3,
            input_received_ms: 2080,
            buffered_ms: 2080,
        };
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains(r#""type":"text""#), "{json}");
        assert!(json.contains(r#""committed":"Hallo""#), "{json}");

        let error = Event::Error {
            code: "BUSY".into(),
            message: "a stream is already active".into(),
            stream_id: Some("mic".into()),
            job_id: None,
        };
        let json = serde_json::to_string(&error).unwrap();
        assert!(json.contains(r#""type":"error""#), "{json}");
        assert!(!json.contains("job_id"), "{json}");
    }
}
