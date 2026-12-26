use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::types::SpeechModelCheck;

pub const SILERO_VAD_ID: &str = "silero-vad";
pub const SILERO_VAD_FILENAME: &str = "silero_vad.onnx";
pub const KWS_MODEL_ID: &str = "sherpa-onnx-kws-zipformer-en";
pub const KWS_ARCHIVE_FILENAME: &str =
    "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2";
pub const KWS_EXTRACTED_DIR: &str = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01";
pub const KWS_ENCODER_FILE: &str = "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx";
pub const KWS_DECODER_FILE: &str = "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx";
pub const KWS_JOINER_FILE: &str = "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx";
pub const KWS_TOKENS_FILE: &str = "tokens.txt";

/// Resolved filesystem paths to the extracted `sherpa-onnx` int8 Zipformer KWS model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KwsModelPaths {
    pub dir: PathBuf,
    pub encoder: PathBuf,
    pub decoder: PathBuf,
    pub joiner: PathBuf,
    pub tokens: PathBuf,
}

#[derive(Debug, Deserialize)]
struct Manifest {
    models: Vec<ManifestEntry>,
}

#[derive(Debug, Deserialize)]
struct ManifestEntry {
    id: String,
    filename: String,
    sha256: String,
}

/// Computes the lowercase hex SHA-256 digest of a file using streaming reads.
pub fn sha256_file_hex(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0_u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Returns the resolved extracted KWS asset paths if all 4 required files exist.
#[must_use]
pub fn resolve_kws_assets(models_dir: &Path) -> Option<KwsModelPaths> {
    let dir = models_dir.join(KWS_EXTRACTED_DIR);
    let encoder = dir.join(KWS_ENCODER_FILE);
    let decoder = dir.join(KWS_DECODER_FILE);
    let joiner = dir.join(KWS_JOINER_FILE);
    let tokens = dir.join(KWS_TOKENS_FILE);
    if encoder.is_file() && decoder.is_file() && joiner.is_file() && tokens.is_file() {
        Some(KwsModelPaths {
            dir,
            encoder,
            decoder,
            joiner,
            tokens,
        })
    } else {
        None
    }
}

/// Verifies `silero-vad` and `sherpa-onnx-kws-zipformer-en` against `manifest.json`
/// in `models_dir`, including extracted KWS model file presence.
#[must_use]
pub fn verify_speech_models(models_dir: &Path) -> Vec<SpeechModelCheck> {
    let manifest_path = models_dir.join("manifest.json");
    let manifest = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Manifest>(&raw).ok());

    let targets = [
        (SILERO_VAD_ID, SILERO_VAD_FILENAME, false),
        (KWS_MODEL_ID, KWS_ARCHIVE_FILENAME, true),
    ];

    targets
        .into_iter()
        .map(|(id, default_filename, check_extracted)| {
            let entry = manifest
                .as_ref()
                .and_then(|m| m.models.iter().find(|e| e.id == id));
            let filename =
                entry.map_or_else(|| default_filename.to_string(), |e| e.filename.clone());
            let file_path = models_dir.join(&filename);
            let present = file_path.is_file();
            let extracted_dir_present = if check_extracted {
                resolve_kws_assets(models_dir).is_some()
            } else {
                present
            };

            let (verified, message) = match entry {
                None => (
                    false,
                    if manifest.is_none() {
                        format!(
                            "manifest.json missing or unreadable at {}",
                            manifest_path.display()
                        )
                    } else {
                        format!("manifest.json does not contain entry '{id}'")
                    },
                ),
                Some(e) if !is_valid_sha256_hex(&e.sha256) => (
                    false,
                    format!("manifest sha256 is not pinned ({})", e.sha256),
                ),
                Some(_) if !present => (
                    false,
                    format!("model file missing: {}", file_path.display()),
                ),
                Some(e) => match sha256_file_hex(&file_path) {
                    Ok(actual) if actual.eq_ignore_ascii_case(&e.sha256) => {
                        if check_extracted && !extracted_dir_present {
                            (
                                false,
                                "Archive SHA-256 verified, but extracted KWS int8 directory is missing or incomplete"
                                    .to_string(),
                            )
                        } else {
                            (
                                true,
                                "SHA-256 verified (archive pinned; runtime currently uses energy VAD + OS TTS)"
                                    .to_string(),
                            )
                        }
                    }
                    Ok(actual) => (
                        false,
                        format!("SHA-256 mismatch: expected {}, got {actual}", e.sha256),
                    ),
                    Err(err) => (false, format!("failed reading model file: {err}")),
                },
            };

            SpeechModelCheck {
                id: id.to_string(),
                filename,
                present,
                verified,
                extracted_dir_present,
                message,
            }
        })
        .collect()
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_manifest(dir: &Path, vad_sha: &str, kws_sha: &str) {
        let json = serde_json::json!({
            "manifestVersion": 1,
            "models": [
                { "id": SILERO_VAD_ID, "filename": SILERO_VAD_FILENAME, "sha256": vad_sha },
                { "id": KWS_MODEL_ID, "filename": KWS_ARCHIVE_FILENAME, "sha256": kws_sha }
            ]
        });
        fs::write(dir.join("manifest.json"), json.to_string()).unwrap();
    }

    #[test]
    fn verifies_valid_tampered_and_missing_models() {
        let tmp = tempfile::tempdir().unwrap();
        let vad_bytes = b"fake-silero-vad";
        let kws_bytes = b"fake-kws-archive";
        fs::write(tmp.path().join(SILERO_VAD_FILENAME), vad_bytes).unwrap();
        fs::write(tmp.path().join(KWS_ARCHIVE_FILENAME), kws_bytes).unwrap();

        let vad_sha = hex::encode(Sha256::digest(vad_bytes));
        let kws_sha = hex::encode(Sha256::digest(kws_bytes));
        write_manifest(tmp.path(), &vad_sha, &kws_sha);

        // Create extracted KWS files.
        let ext = tmp.path().join(KWS_EXTRACTED_DIR);
        fs::create_dir_all(&ext).unwrap();
        for f in [
            KWS_ENCODER_FILE,
            KWS_DECODER_FILE,
            KWS_JOINER_FILE,
            KWS_TOKENS_FILE,
        ] {
            fs::write(ext.join(f), b"ok").unwrap();
        }

        let checks = verify_speech_models(tmp.path());
        assert_eq!(checks.len(), 2);
        assert!(checks
            .iter()
            .all(|c| c.present && c.verified && c.extracted_dir_present));
        assert!(resolve_kws_assets(tmp.path()).is_some());

        // Tamper with VAD file.
        fs::write(tmp.path().join(SILERO_VAD_FILENAME), b"tampered").unwrap();
        let checks = verify_speech_models(tmp.path());
        assert!(!checks[0].verified);
        assert!(checks[0].message.contains("mismatch"));
        assert!(checks[1].verified);

        // Remove KWS archive and one extracted file.
        fs::remove_file(tmp.path().join(KWS_ARCHIVE_FILENAME)).unwrap();
        fs::remove_file(ext.join(KWS_TOKENS_FILE)).unwrap();
        let checks = verify_speech_models(tmp.path());
        assert!(!checks[1].present);
        assert!(!checks[1].verified);
        assert!(!checks[1].extracted_dir_present);
        assert!(resolve_kws_assets(tmp.path()).is_none());
    }

    #[test]
    fn verifies_missing_manifest() {
        let tmp = tempfile::tempdir().unwrap();
        let checks = verify_speech_models(tmp.path());
        assert_eq!(checks.len(), 2);
        assert!(checks.iter().all(|c| !c.verified && !c.present));
    }

    #[test]
    fn verifies_real_workspace_models_when_present() {
        let models_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models");
        if models_dir.join(SILERO_VAD_FILENAME).is_file()
            && models_dir.join(KWS_ARCHIVE_FILENAME).is_file()
        {
            let checks = verify_speech_models(&models_dir);
            assert_eq!(checks.len(), 2);
            assert!(checks[0].verified, "vad: {:?}", checks[0]);
            assert!(checks[1].verified, "kws: {:?}", checks[1]);
        }
    }
}
