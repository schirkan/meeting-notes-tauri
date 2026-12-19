//! Audio conversion for the STT worker: PCM16 Base64 from the Tauri main
//! process and 16 kHz mono WAV files for the file job.

use std::path::Path;

use anyhow::{bail, Context, Result};
use base64::Engine;

/// Sample rate the models expect.
pub const SAMPLE_RATE: u32 = 16_000;

/// Decodes little-endian PCM16 samples from Base64 into `f32` in `[-1, 1)`.
pub fn pcm16_base64_to_f32(encoded: &str) -> Result<Vec<f32>> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .context("Base64 dekodieren")?;
    if !bytes.len().is_multiple_of(2) {
        bail!(
            "PCM16 braucht eine gerade Anzahl Bytes, erhalten: {}",
            bytes.len()
        );
    }
    // `chunks` statt `chunks_exact`: der Clippy von Rust 1.100 warnt bei
    // `chunks_exact` (clippy::chunks_exact_to_as_chunks). Die Laenge ist oben
    // geprueft, also liefert `chunks` genau halb so viele Paare.
    Ok(bytes
        .chunks(2)
        .map(|pair| f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32_768.0)
        .collect())
}

/// Reads a 16 kHz mono WAV file as `f32` samples. The app records exactly this
/// format (T-525), so anything else is rejected instead of silently resampled.
pub fn read_wav_16k_mono(path: &Path) -> Result<Vec<f32>> {
    let mut reader =
        hound::WavReader::open(path).with_context(|| format!("WAV oeffnen: {}", path.display()))?;
    let spec = reader.spec();
    if spec.channels != 1 || spec.sample_rate != SAMPLE_RATE {
        bail!(
            "erwartet {} Hz mono, erhalten {} Hz mit {} Kanaelen",
            SAMPLE_RATE,
            spec.sample_rate,
            spec.channels
        );
    }
    match spec.sample_format {
        hound::SampleFormat::Int => {
            if spec.bits_per_sample != 16 {
                bail!(
                    "erwartet 16 Bit pro Sample, erhalten {}",
                    spec.bits_per_sample
                );
            }
            Ok(reader
                .samples::<i16>()
                .collect::<std::result::Result<Vec<i16>, _>>()?
                .into_iter()
                .map(|sample| f32::from(sample) / 32_768.0)
                .collect())
        }
        hound::SampleFormat::Float => Ok(reader
            .samples::<f32>()
            .collect::<std::result::Result<Vec<f32>, _>>()?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_pcm16_base64() {
        // 0, 32767, -32768 as little-endian PCM16.
        let encoded = base64::engine::general_purpose::STANDARD.encode([0, 0, 255, 127, 0, 128]);
        let samples = pcm16_base64_to_f32(&encoded).unwrap();
        assert_eq!(samples.len(), 3);
        assert_eq!(samples[0], 0.0);
        assert!((samples[1] - 0.999_969_5).abs() < 1e-6);
        assert_eq!(samples[2], -1.0);
    }

    #[test]
    fn rejects_odd_byte_counts_and_bad_base64() {
        let odd = base64::engine::general_purpose::STANDARD.encode([1, 2, 3]);
        assert!(pcm16_base64_to_f32(&odd).is_err());
        assert!(pcm16_base64_to_f32("%%%").is_err());
    }

    #[test]
    fn rejects_a_missing_wav_file() {
        assert!(read_wav_16k_mono(Path::new("does-not-exist.wav")).is_err());
    }
}
