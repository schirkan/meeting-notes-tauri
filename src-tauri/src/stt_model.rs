//! On-demand model download for the STT worker (T-539, T-541).
//!
//! The model is never part of the portable build. It is downloaded when the
//! user asks for it, resumable, pinned to a revision and verified against its
//! SHA256 before it is activated. A failed or cancelled download never leaves
//! an activated file behind; the `.part` file stays for the next attempt.
//!
//! Proxy handling follows the rest of the app: an explicitly configured proxy
//! is used, otherwise the connection is direct. Environment proxies are never
//! inherited, and proxy credentials never appear in messages.

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::connectivity::configured_proxy;
use crate::settings::AzureProxyConfig;

/// One downloadable model file, pinned to a revision.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelManifest {
    pub id: &'static str,
    pub repo: &'static str,
    pub revision: &'static str,
    pub file: &'static str,
    pub size_bytes: u64,
    pub sha256: &'static str,
}

impl ModelManifest {
    /// The download URL, pinned to the revision.
    pub fn url(&self) -> String {
        format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            self.repo, self.revision, self.file
        )
    }

    /// File name inside the model directory.
    pub fn file_name(&self) -> &str {
        self.file
    }
}

/// `nemotron-labs-unified-asr-0.6b`, Q8_0. Streaming-capable, 25 languages
/// including German (T-539).
pub const NEMOTRON_UNIFIED_Q8: ModelManifest = ModelManifest {
    id: "nemotron-labs-unified-asr-0.6b-Q8_0",
    repo: "handy-computer/nemotron-labs-unified-asr-0.6b-gguf",
    revision: "b4e9896606dea32ab54d35ad8751e54864fb1af2",
    file: "nemotron-labs-unified-asr-0.6b-Q8_0.gguf",
    size_bytes: 740_361_088,
    sha256: "53af479a0b724cf53a4c60931bac1808f5cee6d3c0fe52bbd29a310ad8fd662c",
};

#[derive(Debug, thiserror::Error)]
pub enum ModelError {
    #[error("The proxy configuration is invalid: {0}")]
    Proxy(String),
    #[error("The model download failed: {0}")]
    Http(String),
    #[error("The model download answered with HTTP {0}.")]
    Status(u16),
    #[error("The proxy refused the download (HTTP 407). Check the proxy credentials.")]
    ProxyAuth,
    #[error("The model download was cancelled.")]
    Cancelled,
    #[error("The downloaded file has {actual} bytes; {expected} were expected.")]
    Size { expected: u64, actual: u64 },
    #[error("The checksum of the downloaded file does not match the manifest.")]
    Checksum,
    #[error("The model is not installed.")]
    NotInstalled,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    /// Bytes that were already in the `.part` file when the download started.
    pub resumed_from: u64,
}

impl DownloadProgress {
    pub fn fraction(&self) -> f64 {
        if self.total == 0 {
            0.0
        } else {
            (self.downloaded as f64 / self.total as f64).min(1.0)
        }
    }
}

/// How the server answered a resume request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeMode {
    /// `206 Partial Content`: append to the existing file.
    Append,
    /// `200 OK`: the server ignored the range, start over.
    Restart,
}

/// Decides how to continue from the status code of a ranged request.
pub fn resume_mode(status: u16) -> Result<ResumeMode, ModelError> {
    match status {
        206 => Ok(ResumeMode::Append),
        200 => Ok(ResumeMode::Restart),
        407 => Err(ModelError::ProxyAuth),
        other => Err(ModelError::Status(other)),
    }
}

/// The `Range` header value for a partial file.
pub fn range_header(existing: u64) -> Option<String> {
    (existing > 0).then(|| format!("bytes={existing}-"))
}

/// The HTTP client for downloads: explicit proxy or direct, never the
/// environment. TLS is validated against the platform trust store.
fn download_client(proxy: Option<&AzureProxyConfig>) -> Result<reqwest::Client, ModelError> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(5));
    if let Some(proxy) = proxy {
        builder = builder.proxy(configured_proxy(proxy).map_err(ModelError::Proxy)?);
    }
    builder
        .build()
        .map_err(|error| ModelError::Http(error.to_string()))
}

/// Path of the activated model file inside `dir`.
pub fn model_path(dir: &Path, manifest: &ModelManifest) -> PathBuf {
    dir.join(manifest.file_name())
}

/// Path of the partial download inside `dir`.
pub fn part_path(dir: &Path, manifest: &ModelManifest) -> PathBuf {
    let mut name = manifest.file_name().to_string();
    name.push_str(".part");
    dir.join(name)
}

/// True when an activated file with the expected size exists. The checksum is
/// verified once at activation; it is not recomputed on every start.
pub fn is_installed(dir: &Path, manifest: &ModelManifest) -> bool {
    std::fs::metadata(model_path(dir, manifest))
        .map(|meta| meta.is_file() && meta.len() == manifest.size_bytes)
        .unwrap_or(false)
}

/// SHA256 of a file, read in bounded chunks.
pub fn sha256_of_file(path: &Path) -> Result<String, ModelError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// Verifies size and checksum of a finished file.
pub fn verify_file(path: &Path, manifest: &ModelManifest) -> Result<(), ModelError> {
    let actual = std::fs::metadata(path)?.len();
    if actual != manifest.size_bytes {
        return Err(ModelError::Size {
            expected: manifest.size_bytes,
            actual,
        });
    }
    let digest = sha256_of_file(path)?;
    if !digest.eq_ignore_ascii_case(manifest.sha256) {
        return Err(ModelError::Checksum);
    }
    Ok(())
}

/// Downloads the model into `dir` and activates it.
///
/// - resumes from an existing `.part` file with a `Range` request
/// - reports progress through `progress` after every chunk
/// - stops between chunks when `cancel` is set and keeps the `.part` file
/// - verifies size and SHA256 before the atomic rename to the final name
pub async fn download(
    manifest: &ModelManifest,
    dir: &Path,
    proxy: Option<&AzureProxyConfig>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(DownloadProgress),
) -> Result<PathBuf, ModelError> {
    let target = model_path(dir, manifest);
    if is_installed(dir, manifest) {
        return Ok(target);
    }
    std::fs::create_dir_all(dir)?;
    let part = part_path(dir, manifest);
    let existing = std::fs::metadata(&part).map(|meta| meta.len()).unwrap_or(0);
    let existing = if existing < manifest.size_bytes {
        existing
    } else {
        // A longer partial file cannot be a prefix of the model.
        std::fs::remove_file(&part).ok();
        0
    };

    let client = download_client(proxy)?;
    let mut request = client.get(manifest.url());
    if let Some(range) = range_header(existing) {
        request = request.header(reqwest::header::RANGE, range);
    }
    let mut response = request
        .send()
        .await
        .map_err(|error| ModelError::Http(error.to_string()))?;
    let mode = resume_mode(response.status().as_u16())?;

    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(mode == ResumeMode::Restart)
        .open(&part)?;
    if mode == ResumeMode::Append {
        file.seek(SeekFrom::Start(existing))?;
    }
    let mut downloaded = if mode == ResumeMode::Append {
        existing
    } else {
        0
    };
    let total = manifest.size_bytes;

    progress(DownloadProgress {
        downloaded,
        total,
        resumed_from: existing,
    });

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| ModelError::Http(error.to_string()))?
    {
        if cancel.load(Ordering::SeqCst) {
            file.flush()?;
            return Err(ModelError::Cancelled);
        }
        file.write_all(&chunk)?;
        downloaded += chunk.len() as u64;
        progress(DownloadProgress {
            downloaded,
            total,
            resumed_from: existing,
        });
    }
    file.flush()?;
    drop(file);

    verify_file(&part, manifest)?;
    std::fs::rename(&part, &target)?;
    Ok(target)
}

/// Removes the model and a leftover partial file.
pub fn remove(dir: &Path, manifest: &ModelManifest) -> Result<(), ModelError> {
    let target = model_path(dir, manifest);
    if !target.exists() {
        return Err(ModelError::NotInstalled);
    }
    std::fs::remove_file(target)?;
    std::fs::remove_file(part_path(dir, manifest)).ok();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("meeting-notes-stt-{name}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn url_is_pinned_to_the_revision() {
        let url = NEMOTRON_UNIFIED_Q8.url();
        assert_eq!(
            url,
            "https://huggingface.co/handy-computer/nemotron-labs-unified-asr-0.6b-gguf/resolve/b4e9896606dea32ab54d35ad8751e54864fb1af2/nemotron-labs-unified-asr-0.6b-Q8_0.gguf"
        );
        assert!(url.contains(NEMOTRON_UNIFIED_Q8.revision));
    }

    #[test]
    fn range_and_resume_mode_follow_the_server_answer() {
        assert_eq!(range_header(0), None);
        assert_eq!(range_header(1024), Some("bytes=1024-".to_string()));
        assert_eq!(resume_mode(206).unwrap(), ResumeMode::Append);
        assert_eq!(resume_mode(200).unwrap(), ResumeMode::Restart);
        assert!(matches!(resume_mode(407), Err(ModelError::ProxyAuth)));
        assert!(matches!(resume_mode(404), Err(ModelError::Status(404))));
    }

    #[test]
    fn paths_stay_inside_the_model_directory() {
        let dir = PathBuf::from("C:\\Models");
        assert_eq!(
            model_path(&dir, &NEMOTRON_UNIFIED_Q8),
            dir.join("nemotron-labs-unified-asr-0.6b-Q8_0.gguf")
        );
        assert_eq!(
            part_path(&dir, &NEMOTRON_UNIFIED_Q8),
            dir.join("nemotron-labs-unified-asr-0.6b-Q8_0.gguf.part")
        );
    }

    #[test]
    fn an_invalid_proxy_is_rejected_before_any_request() {
        let proxy = AzureProxyConfig {
            host: "http://proxy.test".into(),
            port: 8080,
            username: None,
            password: None,
        };
        assert!(matches!(
            download_client(Some(&proxy)),
            Err(ModelError::Proxy(_))
        ));
        assert!(download_client(None).is_ok());
    }

    #[test]
    fn checksum_and_size_are_verified() {
        let dir = temp_dir("verify");
        let path = dir.join("sample.bin");
        std::fs::write(&path, b"abc").unwrap();
        assert_eq!(
            sha256_of_file(&path).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let manifest = ModelManifest {
            id: "sample",
            repo: "r",
            revision: "rev",
            file: "sample.bin",
            size_bytes: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        assert!(verify_file(&path, &manifest).is_ok());

        let wrong_size = ModelManifest {
            size_bytes: 4,
            ..manifest
        };
        assert!(matches!(
            verify_file(&path, &wrong_size),
            Err(ModelError::Size {
                expected: 4,
                actual: 3
            })
        ));

        let wrong_hash = ModelManifest {
            sha256: "0000000000000000000000000000000000000000000000000000000000000000",
            ..manifest
        };
        assert!(matches!(
            verify_file(&path, &wrong_hash),
            Err(ModelError::Checksum)
        ));

        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn install_state_and_removal_work_on_the_file_system() {
        let dir = temp_dir("install");
        let manifest = ModelManifest {
            id: "sample",
            repo: "r",
            revision: "rev",
            file: "sample.bin",
            size_bytes: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        assert!(!is_installed(&dir, &manifest));
        assert!(matches!(
            remove(&dir, &manifest),
            Err(ModelError::NotInstalled)
        ));

        std::fs::write(model_path(&dir, &manifest), b"abc").unwrap();
        std::fs::write(part_path(&dir, &manifest), b"ab").unwrap();
        assert!(is_installed(&dir, &manifest));

        remove(&dir, &manifest).unwrap();
        assert!(!model_path(&dir, &manifest).exists());
        assert!(!part_path(&dir, &manifest).exists());
    }

    #[test]
    fn progress_reports_a_fraction_without_dividing_by_zero() {
        let progress = DownloadProgress {
            downloaded: 50,
            total: 200,
            resumed_from: 0,
        };
        assert_eq!(progress.fraction(), 0.25);
        let empty = DownloadProgress {
            downloaded: 0,
            total: 0,
            resumed_from: 0,
        };
        assert_eq!(empty.fraction(), 0.0);
    }
}
