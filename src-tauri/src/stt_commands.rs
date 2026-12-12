//! Tauri commands for the local STT model (T-539, T-541).
//!
//! The model is downloaded on demand into the app data directory, never into
//! the portable folder. Downloads run one at a time, can be cancelled and keep
//! their `.part` file for the next attempt.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::events::{self, SttModelProgress};
use crate::settings;
use crate::stt_model::{self, ModelManifest, NEMOTRON_UNIFIED_Q8};

/// State of the single model download.
#[derive(Default)]
pub struct SttModelDownload {
    running: AtomicBool,
    cancel: AtomicBool,
}

impl SttModelDownload {
    /// Marks a download as running. A second caller is rejected.
    fn begin(&self) -> Result<(), String> {
        if self.running.swap(true, Ordering::SeqCst) {
            return Err("A model download is already running.".into());
        }
        self.cancel.store(false, Ordering::SeqCst);
        Ok(())
    }

    fn end(&self) {
        self.running.store(false, Ordering::SeqCst);
    }

    pub fn request_cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SttModelState {
    pub id: String,
    pub file_name: String,
    pub revision: String,
    pub size_bytes: u64,
    pub installed: bool,
    /// Path of the activated file; `None` while the model is not installed.
    pub path: Option<String>,
    /// Bytes already in the `.part` file.
    pub partial_bytes: u64,
    pub downloading: bool,
}

/// The model directory inside the app data directory.
pub fn model_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("models"))
        .map_err(|error| format!("The model directory is not available: {error}"))
}

fn state_for(dir: &Path, manifest: &ModelManifest, downloading: bool) -> SttModelState {
    let installed = stt_model::is_installed(dir, manifest);
    let partial_bytes = std::fs::metadata(stt_model::part_path(dir, manifest))
        .map(|meta| meta.len())
        .unwrap_or(0);
    SttModelState {
        id: manifest.id.to_string(),
        file_name: manifest.file_name().to_string(),
        revision: manifest.revision.to_string(),
        size_bytes: manifest.size_bytes,
        installed,
        path: installed.then(|| {
            stt_model::model_path(dir, manifest)
                .to_string_lossy()
                .to_string()
        }),
        partial_bytes,
        downloading,
    }
}

#[tauri::command]
pub async fn get_stt_model_state(
    app: AppHandle,
    download: State<'_, SttModelDownload>,
) -> Result<SttModelState, String> {
    let dir = model_dir(&app)?;
    Ok(state_for(&dir, &NEMOTRON_UNIFIED_Q8, download.is_running()))
}

/// Downloads the model. Progress goes to the renderer as `stt:model-progress`;
/// the command returns when the file is verified and activated.
#[tauri::command]
pub async fn download_stt_model(
    app: AppHandle,
    download: State<'_, SttModelDownload>,
) -> Result<SttModelState, String> {
    let dir = model_dir(&app)?;
    let manifest = NEMOTRON_UNIFIED_Q8;
    if stt_model::is_installed(&dir, &manifest) {
        return Ok(state_for(&dir, &manifest, false));
    }
    download.begin()?;
    // A configured proxy is used; without one the connection is direct. A
    // broken configuration is an error, not a silent direct download.
    let proxy = settings::load_azure_config()
        .await
        .map_err(|error| error.to_string())?
        .and_then(|config| config.proxy);
    let emitter = app.clone();
    let result = stt_model::download(
        &manifest,
        &dir,
        proxy.as_ref(),
        &download.cancel,
        move |progress| {
            events::emit_stt_model_progress(
                &emitter,
                &SttModelProgress {
                    downloaded: progress.downloaded,
                    total: progress.total,
                    resumed_from: progress.resumed_from,
                    fraction: progress.fraction(),
                },
            );
        },
    )
    .await;
    download.end();
    match result {
        Ok(_) => Ok(state_for(&dir, &manifest, false)),
        Err(error) => Err(error.to_string()),
    }
}

/// Cancels a running download. The `.part` file stays for the next attempt.
#[tauri::command]
pub async fn cancel_stt_model_download(
    download: State<'_, SttModelDownload>,
) -> Result<(), String> {
    if !download.is_running() {
        return Err("No model download is running.".into());
    }
    download.request_cancel();
    Ok(())
}

#[tauri::command]
pub async fn remove_stt_model(
    app: AppHandle,
    download: State<'_, SttModelDownload>,
) -> Result<SttModelState, String> {
    if download.is_running() {
        return Err("Stop the model download before removing the model.".into());
    }
    let dir = model_dir(&app)?;
    stt_model::remove(&dir, &NEMOTRON_UNIFIED_Q8).map_err(|error| error.to_string())?;
    Ok(state_for(&dir, &NEMOTRON_UNIFIED_Q8, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_download_runs_at_a_time() {
        let state = SttModelDownload::default();
        assert!(!state.is_running());
        state.begin().unwrap();
        assert!(state.is_running());
        assert!(state.begin().is_err());
        state.end();
        assert!(!state.is_running());
        state.begin().unwrap();
    }

    #[test]
    fn a_new_download_clears_an_old_cancel_request() {
        let state = SttModelDownload::default();
        state.begin().unwrap();
        state.request_cancel();
        assert!(state.cancel.load(Ordering::SeqCst));
        state.end();
        state.begin().unwrap();
        assert!(!state.cancel.load(Ordering::SeqCst));
    }

    #[test]
    fn the_state_reports_a_missing_model_without_a_path() {
        let dir = std::env::temp_dir().join("meeting-notes-stt-state");
        std::fs::create_dir_all(&dir).unwrap();
        let state = state_for(&dir, &NEMOTRON_UNIFIED_Q8, false);
        assert_eq!(state.id, "nemotron-labs-unified-asr-0.6b-Q8_0");
        assert_eq!(state.revision, "b4e9896606dea32ab54d35ad8751e54864fb1af2");
        assert_eq!(state.size_bytes, 740_361_088);
        assert!(!state.installed);
        assert_eq!(state.path, None);
        assert_eq!(state.partial_bytes, 0);
        assert!(!state.downloading);
    }

    #[test]
    fn the_state_serializes_in_camel_case() {
        let state = SttModelState {
            id: "m".into(),
            file_name: "m.gguf".into(),
            revision: "rev".into(),
            size_bytes: 1,
            installed: false,
            path: None,
            partial_bytes: 0,
            downloading: true,
        };
        let json = serde_json::to_string(&state).unwrap();
        assert!(json.contains("\"fileName\""), "{json}");
        assert!(json.contains("\"sizeBytes\""), "{json}");
        assert!(json.contains("\"partialBytes\""), "{json}");
    }
}
