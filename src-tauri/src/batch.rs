//! Local WAV captures and explicitly requested file transcription.
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::state::{DebugLogEntryLevel, DebugLogEntrySource};
use crate::{commands, connectivity, events::BatchRecording, settings, sidecar, state::AppState};

/// Bricht eine laufende Dateitranskription ab (T-537).
///
/// Der Sidecar laeuft als Kindprozess. Das Signal beendet ihn, damit die
/// Oberflaeche nicht auf das Zeitlimit von 30 Minuten warten muss.
///
/// Der Zaehler statt eines einfachen Merkers: jeder Lauf merkt sich den
/// Stand zu seinem Beginn. Ein Abbruch, der vorher fuer einen anderen Lauf
/// angefordert wurde, stoert den naechsten Lauf nicht.
#[derive(Clone, Default)]
pub struct BatchCancel {
    requests: std::sync::Arc<std::sync::atomic::AtomicU64>,
    notify: std::sync::Arc<tokio::sync::Notify>,
}

impl BatchCancel {
    /// Meldet dem laufenden Transkriptionslauf, dass er abbrechen soll.
    pub(crate) fn request(&self) {
        self.requests
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.notify.notify_one();
    }

    /// Der Stand zu Beginn eines Laufs.
    pub(crate) fn baseline(&self) -> u64 {
        self.requests.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Wartet, bis sich der Stand gegenueber dem Startwert aendert.
    pub(crate) async fn wait_after(&self, baseline: u64) {
        loop {
            if self.requests.load(std::sync::atomic::Ordering::SeqCst) != baseline {
                return;
            }
            // notify_one legt ein Permit ab, wenn gerade niemand wartet.
            // Deshalb geht kein Signal verloren, das zwischen der Pruefung
            // und dem Warten eintrifft.
            self.notify.notified().await;
        }
    }
}
use settings::{AzureSpeechModel, RecognitionProvider};

#[tauri::command]
pub async fn pick_batch_audio(app: AppHandle) -> Result<Option<String>, String> {
    let mut dialog = app.dialog().file().add_filter("WAV audio", &["wav"]);
    let user = settings::load_user_settings()
        .await
        .map_err(|err| err.to_string())?;
    let directory = settings::transcript_output_directory(&user).map_err(|err| err.to_string())?;
    if directory.is_dir() {
        dialog = dialog.set_directory(directory);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.pick_file(move |file| {
        let _ = tx.send(file);
    });
    rx.await
        .map_err(|_| "The audio picker closed unexpectedly.".to_string())?
        .map(|file| {
            file.into_path()
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(|err| err.to_string())
        })
        .transpose()
}

/// File names of the recorded WAVs (T-534). The sidecar writes exactly
/// these names into the recording directory.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct RecordingFiles {
    pub(crate) mic: Option<String>,
    pub(crate) speaker: Option<String>,
}

pub(crate) fn capture_start(
    requested_ms: Option<i64>,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, String> {
    let requested = requested_ms.unwrap_or_else(|| now.timestamp_millis());
    let started_at =
        DateTime::from_timestamp_millis(requested).ok_or("Invalid recording start time.")?;
    if !(-1_000..=60_000).contains(&now.timestamp_millis().saturating_sub(requested)) {
        return Err("The recording start request expired. Please start again.".into());
    }
    Ok(started_at)
}

pub(crate) fn recording_outputs(
    root: &Path,
    start: DateTime<Utc>,
    sources: &settings::TranscriptionSettings,
    title: Option<&str>,
) -> Result<(RecordingFiles, BatchRecording), String> {
    if !sources.mic && !sources.speaker {
        return Err("Select at least one audio source.".into());
    }
    let mut files = RecordingFiles::default();
    let mut recording = BatchRecording {
        started_at: start.to_rfc3339(),
        mic_path: None,
        speaker_path: None,
    };
    for (source, enabled) in [("mic", sources.mic), ("speaker", sources.speaker)] {
        if !enabled {
            continue;
        }
        let (name, path) = unique_recording_file(root, start, source, title)?;
        let path = path.to_string_lossy().into_owned();
        match source {
            "mic" => {
                files.mic = Some(name);
                recording.mic_path = Some(path);
            }
            _ => {
                files.speaker = Some(name);
                recording.speaker_path = Some(path);
            }
        }
    }
    Ok((files, recording))
}

/// Local timestamp of a recorded WAV: `yyyy-MM-dd hhmmss` (T-534). The same
/// shape as the Markdown export, so both files of a meeting sort together.
pub(crate) fn recording_file_stamp(start: DateTime<Utc>) -> String {
    settings::transcript_file_stamp(start.with_timezone(&chrono::Local))
}

/// File name of a recorded WAV (T-534): `<yyyy-MM-dd> <hhmmss> <source>
/// <title>.wav`. Without a meeting title the name ends after the source.
pub(crate) fn recording_file_name(
    start: DateTime<Utc>,
    source: &str,
    title: Option<&str>,
) -> String {
    let stamp = recording_file_stamp(start);
    let title = settings::file_name_title(title);
    if title.is_empty() {
        format!("{stamp} {source}.wav")
    } else {
        format!("{stamp} {source} {title}.wav")
    }
}

/// File name that is still free in the recording directory (T-534). A second
/// recording within the same second gets a counter instead of a GUID.
fn unique_recording_file(
    root: &Path,
    start: DateTime<Utc>,
    source: &str,
    title: Option<&str>,
) -> Result<(String, PathBuf), String> {
    let base = recording_file_name(start, source, title);
    let name = next_free_name(root, source, &base);
    let path = root.join(&name);
    Ok((name, path))
}

/// Keeps the file names of two recordings apart (T-534): the last name of a
/// source is never reused, and names that exist on disk are skipped.
fn next_free_name(root: &Path, source: &str, base: &str) -> String {
    static ISSUED: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());
    let mut issued = ISSUED.lock().unwrap_or_else(|error| error.into_inner());
    let stem = base.trim_end_matches(".wav");
    let previous = issued
        .iter()
        .find(|(name, _)| name == source)
        .map(|(_, last)| last.clone())
        .unwrap_or_default();
    for attempt in 1..=100 {
        let candidate = if attempt == 1 {
            base.to_string()
        } else {
            format!("{stem}-{attempt}.wav")
        };
        if candidate == previous {
            continue;
        }
        if root.join(&candidate).exists() || root.join(format!("{candidate}.partial")).exists() {
            continue;
        }
        match issued.iter_mut().find(|(name, _)| name == source) {
            Some(entry) => entry.1 = candidate.clone(),
            None => issued.push((source.to_string(), candidate.clone())),
        }
        return candidate;
    }
    base.to_string()
}

pub(crate) fn recording_files_complete(recording: &BatchRecording) -> bool {
    let mut paths = [recording.mic_path.as_ref(), recording.speaker_path.as_ref()]
        .into_iter()
        .flatten()
        .peekable();
    paths.peek().is_some()
        && paths.all(|p| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file() && m.len() > 44))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum RecordingSource {
    Mic,
    Speaker,
}

impl RecordingSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::Mic => "mic",
            Self::Speaker => "speaker",
        }
    }
}

/// Start time from the name of a recorded WAV (T-534): the local
/// timestamp `yyyy-MM-dd hhmmss` in front of the audio source.
fn filename_start(path: &Path) -> Option<DateTime<Utc>> {
    let stem = path.file_stem()?.to_str()?;
    let mut parts = stem.split(' ');
    let date = parts.next()?;
    let time = parts.next()?;
    let source = parts.next()?;
    if !matches!(source, "mic" | "speaker") {
        return None;
    }
    let local =
        chrono::NaiveDateTime::parse_from_str(&format!("{date} {time}"), "%Y-%m-%d %H%M%S").ok()?;
    local
        .and_local_timezone(chrono::Local)
        .earliest()
        .map(|value| value.with_timezone(&Utc))
}

async fn wav_metadata(path: &Path) -> Result<std::fs::Metadata, String> {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
    {
        return Err("Select a WAV file.".into());
    }
    let metadata = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|err| format!("Cannot open audio input: {err}"))?;
    if !metadata.is_file() {
        return Err("The selected WAV is not a regular file.".into());
    }
    Ok(metadata)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTiming {
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at: Option<DateTime<Utc>>,
    estimated: bool,
}

#[tauri::command]
pub async fn inspect_batch_audio(path: String) -> Result<AudioTiming, String> {
    let path = Path::new(&path);
    let metadata = wav_metadata(path).await?;
    if let Some(started_at) = filename_start(path) {
        return Ok(AudioTiming {
            started_at: Some(started_at),
            estimated: false,
        });
    }
    // Creation can reflect a copy; last modification may be the end of recording.
    Ok(AudioTiming {
        started_at: metadata
            .created()
            .or_else(|_| metadata.modified())
            .ok()
            .map(DateTime::from),
        estimated: true,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputTrack {
    path: PathBuf,
    source: RecordingSource,
    started_at: Option<DateTime<Utc>>,
}

async fn validate_tracks(tracks: &[InputTrack]) -> Result<(), String> {
    if tracks.is_empty()
        || tracks.len() > 2
        || (tracks.len() == 2 && tracks[0].source == tracks[1].source)
    {
        return Err("Choose one or two distinct WAV sources.".into());
    }
    let mut paths = Vec::with_capacity(tracks.len());
    for track in tracks {
        wav_metadata(&track.path).await?;
        if track.started_at.is_none() {
            return Err("Choose the recording start time for every audio source.".into());
        }
        paths.push(
            tokio::fs::canonicalize(&track.path)
                .await
                .map_err(|err| err.to_string())?,
        );
    }
    if paths.len() == 2 && paths[0] == paths[1] {
        return Err("Select a different WAV file for each audio source.".into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchPhrase {
    text: String,
    offset_ms: Option<u64>,
    speaker: Option<String>,
    language: Option<String>,
}

#[derive(Deserialize)]
struct BatchResult {
    segments: Vec<BatchPhrase>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSegment {
    id: String,
    session_id: String,
    source: &'static str,
    speaker: String,
    speaker_identified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(rename = "timestampIso")]
    timestamp_iso: String,
    text: String,
    state: &'static str,
}

/// Meldung des abgebrochenen Laufs. Die Oberflaeche erkennt sie ueber
/// <see cref="CANCELLED_MESSAGE"/> und stellt den vorherigen Zustand wieder her.
pub(crate) const CANCELLED_MESSAGE: &str = "The file transcription was cancelled.";

/// Bricht die laufende Dateitranskription ab (T-537).
///
/// Der Lauf beendet den Sidecar-Prozess und meldet
/// <see cref="CANCELLED_MESSAGE"/>. Die WAV-Dateien bleiben unveraendert.
#[tauri::command]
pub fn cancel_batch_transcription(app: AppHandle) -> Result<(), String> {
    app.state::<BatchCancel>().request();
    Ok(())
}

#[tauri::command]
pub async fn transcribe_batch_audio(
    app: AppHandle,
    tracks: Vec<InputTrack>,
    expected_provider: String,
    expected_model: Option<String>,
) -> Result<Vec<BatchSegment>, String> {
    let state = app.state::<AppState>();
    commands::push_and_emit_debug(
        &app,
        &state,
        DebugLogEntrySource::Ipc,
        DebugLogEntryLevel::Info,
        format!(
            "File transcription requested for {} WAV track(s).",
            tracks.len()
        ),
    );
    let result = run_batch_audio(&app, tracks, expected_provider, expected_model).await;
    match &result {
        Ok(segments) => {
            commands::push_and_emit_debug(
                &app,
                &state,
                DebugLogEntrySource::Main,
                if segments.is_empty() {
                    DebugLogEntryLevel::Warn
                } else {
                    DebugLogEntryLevel::Info
                },
                format!(
                    "File transcription completed with {} recognized segments.",
                    segments.len()
                ),
            );
        }
        Err(_) => {
            commands::push_and_emit_debug(
                &app,
                &state,
                DebugLogEntrySource::Main,
                DebugLogEntryLevel::Error,
                "File transcription failed. See the error notification for details.",
            );
        }
    }
    result
}

async fn run_batch_audio(
    app: &AppHandle,
    tracks: Vec<InputTrack>,
    expected_provider: String,
    expected_model: Option<String>,
) -> Result<Vec<BatchSegment>, String> {
    let gate = app.state::<commands::CaptureStartGate>();
    let _batch = gate
        .try_start()
        .ok_or("Another audio operation is in progress.")?;
    if app.state::<AppState>().snapshot_status().running
        || app
            .state::<crate::tray::WindowBehavior>()
            .protects_transcript()
    {
        return Err("Stop recording before transcribing a file.".into());
    }
    let settings::AppConfig { azure, user } = settings::load_app_config()
        .await
        .map_err(|err| err.to_string())?;
    let provider = settings::parse_provider(Some(&expected_provider));
    if !provider.supports_batch() {
        return Err("Select a supported Batch model before transcribing.".into());
    }
    let requested_model = if provider == RecognitionProvider::WindowsSapi {
        Some("windows-sapi")
    } else if provider == RecognitionProvider::LocalStt {
        Some("local-stt")
    } else {
        expected_model.as_deref()
    };
    if user
        .file_transcription
        .as_ref()
        .is_some_and(|file| Some(file.model.as_str()) != requested_model)
    {
        return Err("The saved file transcription model changed. Select the model again before transcribing.".into());
    }
    let (language, auto_language, diarization) = user
        .file_transcription
        .as_ref()
        .map(|file| {
            (
                file.language.as_str(),
                file.auto_language_detection,
                file.diarization,
            )
        })
        .unwrap_or((
            &user.language,
            user.auto_language_detection,
            user.diarization,
        ));
    validate_tracks(&tracks).await?;
    // T-537: Der Abbruch gilt fuer den ganzen Lauf, also fuer alle Spuren.
    let cancel = app.state::<BatchCancel>();
    let baseline = cancel.baseline();
    // T-541: Das lokale Modell laeuft im eigenen Worker-Prozess, nicht im
    // Sidecar. Die Dateitranskription nimmt daher einen anderen Weg.
    if provider == RecognitionProvider::LocalStt {
        let language = if auto_language {
            None
        } else {
            crate::stt_live::worker_language(Some(language))
        };
        return run_local_batch_audio(app, tracks, language, &cancel, baseline).await;
    }
    let azure = if provider == RecognitionProvider::Azure {
        let mut config = azure.ok_or(
            "Enter Azure credentials before transcribing. The recording is still saved locally.",
        )?;
        config.model = match expected_model.as_deref() {
            Some("standard") => AzureSpeechModel::Standard,
            Some("mai-transcribe-2-streaming") => AzureSpeechModel::MaiTranscribe2Streaming,
            _ => return Err("Select a supported Azure Batch model.".into()),
        };
        if config.region.trim().is_empty() || config.speech_key.trim().is_empty() {
            return Err("Enter the Azure region and speech key.".into());
        }
        config.endpoint = config
            .batch_endpoint
            .take()
            .filter(|endpoint| !endpoint.trim().is_empty())
            .unwrap_or(config.endpoint);
        if let Some(proxy) = config.proxy.as_ref() {
            connectivity::configured_proxy(proxy)?;
        }
        Some(config)
    } else {
        None
    };
    let exe = sidecar::resolve_sidecar_path(app).map_err(|err| err.to_string())?;
    let mut segments = Vec::new();
    let multiple = tracks.len() > 1;
    for track in tracks {
        let source = track.source.as_str();
        let model = azure
            .as_ref()
            .map_or(provider.as_str(), |config| config.model.as_str());
        commands::push_and_emit_debug(
            app,
            &app.state::<AppState>(),
            DebugLogEntrySource::Sidecar,
            DebugLogEntryLevel::Info,
            format!("Transcribing {source} WAV with {model}."),
        );
        let origin = track.started_at.ok_or("Missing start time.")?;
        let mut command =
            tokio::process::Command::from(commands::background_command(exe.as_os_str()));
        command
            .arg("--transcribe-batch")
            .arg(track.path)
            .args([
                "--recognition-provider",
                provider.as_str(),
                "--language",
                language,
                "--diarization-speaker",
                if provider == RecognitionProvider::Azure && diarization {
                    "true"
                } else {
                    "false"
                },
                "--auto-language-detection",
                if provider == RecognitionProvider::Azure && auto_language {
                    "true"
                } else {
                    "false"
                },
            ])
            .env_remove("MEETING_NOTES_SPEECH_KEY")
            .env_remove("MEETING_NOTES_PROXY_USERNAME")
            .env_remove("MEETING_NOTES_PROXY_PASSWORD")
            .kill_on_drop(true);
        if let Some(config) = azure.as_ref() {
            command
                .args([
                    "--speech-model",
                    config.model.as_str(),
                    "--speech-endpoint",
                    config.endpoint.trim(),
                    "--speech-region",
                    config.region.trim(),
                ])
                .env("MEETING_NOTES_SPEECH_KEY", &config.speech_key);
            if let Some(proxy) = config.proxy.as_ref() {
                command
                    .args([
                        "--proxy-host",
                        proxy.host.trim(),
                        "--proxy-port",
                        &proxy.port.to_string(),
                    ])
                    .env(
                        "MEETING_NOTES_PROXY_USERNAME",
                        proxy.username.as_deref().unwrap_or(""),
                    )
                    .env(
                        "MEETING_NOTES_PROXY_PASSWORD",
                        proxy.password.as_deref().unwrap_or(""),
                    );
            }
        }
        // T-537: Der Nutzer kann die Dateitranskription abbrechen. Der
        // Kindprozess stirbt mit dem Lauf, damit kein Sidecar weiterlaeuft.
        // Die Ausgabe laeuft in eigenen Tasks, damit der Prozess hier
        // killbar bleibt - wait_with_output wuerde ihn uebernehmen.
        let mut child = command
            .spawn()
            .map_err(|err| format!("The file transcription worker could not start: {err}"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or("The file transcription worker produced no output.")?;
        let stderr = child
            .stderr
            .take()
            .ok_or("The file transcription worker produced no output.")?;
        let stdout_task = tokio::spawn(async move { read_all(stdout).await });
        let stderr_task = tokio::spawn(async move { read_all(stderr).await });
        let status = tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(1800), child.wait()) => result
                .map_err(|_| "File transcription timed out. The audio files were kept.".to_string())?
                .map_err(|err| format!("The file transcription worker could not start: {err}"))?,
            _ = cancel.wait_after(baseline) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(CANCELLED_MESSAGE.to_string());
            }
        };
        let stdout = stdout_task.await.unwrap_or_default();
        let stderr = stderr_task.await.unwrap_or_default();
        let output = std::process::Output {
            status,
            stdout,
            stderr,
        };
        for line in output.stdout.split(|byte| *byte == b'\n') {
            if let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) {
                if event["code"] == "BATCH_SAPI_DIAGNOSTICS"
                    || event["code"] == "BATCH_TRANSCRIPTION_FAILED"
                {
                    if let Some(message) = event["message"].as_str() {
                        let level = if event["level"] == "error" {
                            DebugLogEntryLevel::Error
                        } else {
                            DebugLogEntryLevel::Info
                        };
                        commands::push_and_emit_debug(
                            app,
                            &app.state::<AppState>(),
                            DebugLogEntrySource::Sidecar,
                            level,
                            message,
                        );
                    }
                }
            }
        }
        let result = parse_output(&output.stdout, output.status.success())?;
        let session_id = uuid::Uuid::new_v4().to_string();
        for phrase in result.segments {
            if phrase.text.trim().is_empty() {
                continue;
            }
            let speaker = phrase.speaker.unwrap_or_default();
            let speaker_identified =
                !speaker.trim().is_empty() && !speaker.trim().eq_ignore_ascii_case("unknown");
            let time = phrase_time(origin, phrase.offset_ms, multiple)?;
            segments.push((
                time,
                BatchSegment {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: session_id.clone(),
                    source,
                    speaker,
                    speaker_identified,
                    language: phrase.language,
                    timestamp_iso: time.to_rfc3339(),
                    text: phrase.text,
                    state: "final",
                },
            ));
        }
    }
    segments.sort_by_key(|(time, _)| *time);
    Ok(segments.into_iter().map(|(_, segment)| segment).collect())
}

/// Dateitranskription mit dem lokalen Modell (T-541).
///
/// Der Worker laeuft als eigener Prozess; der Sidecar wird dafuer nicht
/// gestartet. Jede Spur wird als WAV transkribiert und die Segmente werden
/// auf den Startzeitpunkt der Spur gelegt.
async fn run_local_batch_audio(
    app: &AppHandle,
    tracks: Vec<InputTrack>,
    language: Option<String>,
    cancel: &BatchCancel,
    baseline: u64,
) -> Result<Vec<BatchSegment>, String> {
    let dir = crate::stt_commands::model_dir(app)?;
    if !crate::stt_model::is_installed(&dir, &crate::stt_model::NEMOTRON_UNIFIED_Q8) {
        return Err("Download the local model before transcribing a file.".into());
    }
    let model_path = crate::stt_model::model_path(&dir, &crate::stt_model::NEMOTRON_UNIFIED_Q8);
    let mut worker = crate::stt_worker::SttWorker::spawn(app)
        .await
        .map_err(|error| error.to_string())?;
    let outcome = local_batch_segments(
        &mut worker,
        &model_path,
        &tracks,
        language.as_deref(),
        cancel,
        baseline,
    )
    .await;
    let _ = worker.shutdown().await;
    outcome
}

async fn local_batch_segments(
    worker: &mut crate::stt_worker::SttWorker,
    model_path: &Path,
    tracks: &[InputTrack],
    language: Option<&str>,
    cancel: &BatchCancel,
    baseline: u64,
) -> Result<Vec<BatchSegment>, String> {
    worker
        .load(model_path, 0)
        .await
        .map_err(|error| error.to_string())?;
    let session_id = uuid::Uuid::new_v4().to_string();
    let mut timed: Vec<(DateTime<Utc>, BatchSegment)> = Vec::new();
    for (index, track) in tracks.iter().enumerate() {
        let source = track.source.as_str();
        let origin = track.started_at.ok_or("Missing start time.")?;
        let job_id = format!("batch-{index}");
        let writer = worker.writer();
        let file = tokio::select! {
            result = worker.transcribe_file(&job_id, &track.path, language, crate::stt_worker::FILE_TIMEOUT) => {
                result.map_err(|error| error.to_string())?
            }
            _ = cancel.wait_after(baseline) => {
                let _ = writer.cancel(None, Some(&job_id)).await;
                return Err(CANCELLED_MESSAGE.to_string());
            }
        };
        let transcript_language = file.transcript.language.clone();
        for segment in &file.transcript.segments {
            let text = segment.text.trim();
            if text.is_empty() {
                continue;
            }
            let offset = u64::try_from(segment.t0_ms.max(0)).unwrap_or_default();
            let time = phrase_time(origin, Some(offset), true)?;
            timed.push((
                time,
                BatchSegment {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: session_id.clone(),
                    source,
                    // Das lokale Modell erkennt keine Sprecher.
                    speaker: String::new(),
                    speaker_identified: false,
                    language: transcript_language.clone(),
                    timestamp_iso: time.to_rfc3339(),
                    text: text.to_string(),
                    state: "final",
                },
            ));
        }
        if file.transcript.segments.is_empty() {
            let text = file.transcript.text.trim();
            if !text.is_empty() {
                timed.push((
                    origin,
                    BatchSegment {
                        id: uuid::Uuid::new_v4().to_string(),
                        session_id: session_id.clone(),
                        source,
                        speaker: String::new(),
                        speaker_identified: false,
                        language: transcript_language.clone(),
                        timestamp_iso: origin.to_rfc3339(),
                        text: text.to_string(),
                        state: "final",
                    },
                ));
            }
        }
    }
    timed.sort_by_key(|(time, _)| *time);
    Ok(timed.into_iter().map(|(_, segment)| segment).collect())
}

fn phrase_time(
    origin: DateTime<Utc>,
    offset_ms: Option<u64>,
    multiple: bool,
) -> Result<DateTime<Utc>, String> {
    if offset_ms.is_none() && !multiple {
        return Ok(origin);
    }
    offset_ms
        .and_then(|ms| i64::try_from(ms).ok())
        .and_then(TimeDelta::try_milliseconds)
        .and_then(|offset| origin.checked_add_signed(offset))
        .ok_or_else(|| {
            "A result is missing a usable timestamp, so the transcript cannot be ordered reliably."
                .into()
        })
}

/// Liest einen Pipe bis zum Ende. Der Sidecar schreibt seine Antworten als
/// JSON-Zeilen auf stdout.
async fn read_all(mut pipe: impl tokio::io::AsyncRead + Unpin) -> Vec<u8> {
    let mut buffer = Vec::new();
    let _ = tokio::io::AsyncReadExt::read_to_end(&mut pipe, &mut buffer).await;
    buffer
}

fn parse_output(stdout: &[u8], success: bool) -> Result<BatchResult, String> {
    let mut result = None;
    let mut error = None;
    for line in stdout.split(|byte| *byte == b'\n') {
        let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) else {
            continue;
        };
        if event["code"] == "BATCH_TRANSCRIPTION_FAILED" {
            error = event["message"].as_str().map(str::to_owned);
        }
        if event["type"] == "batch_transcript" {
            result = serde_json::from_value(event["payload"].clone()).ok();
        }
    }
    if !success {
        return Err(
            error.unwrap_or_else(|| "File transcription failed. The audio files were kept.".into())
        );
    }
    result.ok_or_else(|| {
        "The worker did not return a file transcript. The audio files were kept.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_cancel_request_ends_a_running_file_transcription() {
        let cancel = BatchCancel::default();
        let baseline = cancel.baseline();
        // Ohne Anfrage wartet der Lauf weiter.
        assert!(
            tokio::time::timeout(Duration::from_millis(50), cancel.wait_after(baseline))
                .await
                .is_err()
        );
        cancel.request();
        tokio::time::timeout(Duration::from_secs(5), cancel.wait_after(baseline))
            .await
            .expect("the cancel request reaches the running transcription");
        // Ein Abbruch, der vor dem Start angefordert wurde, stoert den
        // naechsten Lauf nicht: der Zaehler merkt sich den Stand.
        let next = cancel.baseline();
        cancel.request();
        let fresh = cancel.baseline();
        assert_ne!(next, fresh);
        assert!(
            tokio::time::timeout(Duration::from_millis(50), cancel.wait_after(fresh))
                .await
                .is_err()
        );
    }

    #[test]
    fn parses_explicit_worker_result_or_failure() {
        let ok = br#"{"type":"batch_transcript","payload":{"segments":[{"text":"hello","offsetMs":20,"speaker":null}]}}"#;
        assert_eq!(
            parse_output(ok, true).unwrap().segments[0].offset_ms,
            Some(20)
        );
        assert!(parse_output(ok, false).is_err());
        let failure =
            br#"{"type":"error","code":"BATCH_TRANSCRIPTION_FAILED","message":"Test failure"}"#;
        assert_eq!(
            parse_output(failure, false).err().as_deref(),
            Some("Test failure")
        );
    }

    #[test]
    fn batch_mode_is_opt_in_and_web_is_never_eligible() {
        use settings::TranscriptionMode;
        let missing: settings::TranscriptionSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(missing.mode, TranscriptionMode::Live);
        let saved: settings::TranscriptionSettings =
            serde_json::from_str(r#"{"provider":"windows-sapi","mode":"batch"}"#).unwrap();
        assert_eq!(saved.mode, TranscriptionMode::Batch);
        assert!(saved.provider.supports_batch());
        assert!(!RecognitionProvider::WebSpeech.supports_batch());
        let invalid: settings::TranscriptionSettings =
            serde_json::from_str(r#"{"mic":false,"mode":42}"#).unwrap();
        assert_eq!(invalid.mode, TranscriptionMode::Unsupported);
        assert!(!invalid.mic);
    }

    #[test]
    fn the_recording_file_name_carries_the_timestamp_the_source_and_the_title() {
        let start = DateTime::from_timestamp_millis(1_700_000_000_000).unwrap();
        let name = recording_file_name(start, "mic", Some("Sprint Review"));
        assert!(name.ends_with(" mic Sprint-Review.wav"), "{name}");
        assert_eq!(
            name,
            format!("{} mic Sprint-Review.wav", recording_file_stamp(start))
        );
        // Without a title the name ends after the source (T-534).
        let without = recording_file_name(start, "speaker", None);
        assert_eq!(
            without,
            format!("{} speaker.wav", recording_file_stamp(start))
        );
        // The title is Windows-safe (T-534).
        let unsafe_title = recording_file_name(start, "mic", Some("Q3/Q4: review"));
        assert_eq!(
            unsafe_title,
            format!("{} mic Q3-Q4--review.wav", recording_file_stamp(start))
        );
    }

    #[tokio::test]
    async fn produces_distinct_wav_names_and_validates_both_tracks() {
        let root =
            std::env::temp_dir().join(format!("meeting-notes-test-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&root).await.unwrap();
        let now = Utc::now();
        let start = capture_start(Some(now.timestamp_millis() - 2345), now).unwrap();
        assert!(capture_start(Some(now.timestamp_millis() - 60_001), now).is_err());
        let settings = settings::TranscriptionSettings::default();
        let (files, recorded) =
            recording_outputs(&root, start, &settings, Some("Sprint Review")).unwrap();
        let mic_name = files.mic.clone().unwrap();
        assert!(mic_name.ends_with(" mic Sprint-Review.wav"), "{mic_name}");
        // A second recording in the same second does not overwrite the first
        // file (T-534).
        let (second, _) =
            recording_outputs(&root, start, &settings, Some("Sprint Review")).unwrap();
        assert_ne!(mic_name, second.mic.clone().unwrap());
        assert!(second.mic.unwrap().ends_with("-2.wav"));
        let mic = PathBuf::from(recorded.mic_path.as_ref().unwrap());
        let speaker = PathBuf::from(recorded.speaker_path.as_ref().unwrap());
        assert_eq!(
            filename_start(&mic).map(recording_file_stamp),
            Some(recording_file_stamp(start))
        );
        assert_eq!(
            filename_start(&speaker).map(recording_file_stamp),
            Some(recording_file_stamp(start))
        );
        assert_eq!(filename_start(Path::new("other.wav")), None);
        let mut tracks = vec![
            InputTrack {
                path: mic.clone(),
                source: RecordingSource::Mic,
                started_at: Some(start),
            },
            InputTrack {
                path: speaker.clone(),
                source: RecordingSource::Speaker,
                started_at: Some(start),
            },
        ];
        tokio::fs::write(&mic, [0; 80]).await.unwrap();
        assert!(validate_tracks(&tracks).await.is_err());
        assert!(!recording_files_complete(&recorded));
        tokio::fs::write(speaker, [0; 80]).await.unwrap();
        assert!(validate_tracks(&tracks).await.is_ok());
        assert!(recording_files_complete(&recorded));
        tracks[1].path = mic;
        assert!(validate_tracks(&tracks).await.is_err());
        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[test]
    fn orders_segments_by_absolute_time_not_input_order_or_relative_offset() {
        let origin = DateTime::from_timestamp_millis(1_000_000).unwrap();
        let later = origin + TimeDelta::seconds(5);
        let mut segments = [
            (
                phrase_time(origin, Some(15_000), true).unwrap(),
                "mic later",
            ),
            (
                phrase_time(origin, Some(5_000), true).unwrap(),
                "mic earlier",
            ),
            (phrase_time(later, Some(2_000), true).unwrap(), "speaker"),
        ];
        segments.sort_by_key(|(time, _)| *time);
        assert_eq!(
            segments.map(|(_, text)| text),
            ["mic earlier", "speaker", "mic later"]
        );
        assert!(phrase_time(origin, None, true).is_err());
    }
}
