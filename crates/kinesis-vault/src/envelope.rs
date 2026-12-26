use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use zeroize::Zeroizing;

use crate::crypto::{derive_backup_key, Argon2Config};
use crate::error::VaultError;

pub const MAGIC: &[u8; 4] = b"KVLT";
pub const VERSION: u16 = 1;
pub const VERSION_V2: u16 = 2;
pub const HEADER_LEN: usize = 8; // v1: 4B magic + 2B version LE + 2B flags LE
pub const HEADER_LEN_V2: usize = 16; // v2: 4B magic + 2B version LE + 2B flags LE + 8B epoch_seq LE
pub const FLAG_PADDED: u16 = 1;
pub const BUCKET_BYTES: usize = 65_536;
pub const NONCE_LEN: usize = 24;
pub const TAG_LEN: usize = 16;

pub const BACKUP_MAGIC: &[u8; 4] = b"KBAK";
pub const BACKUP_VERSION: u16 = 1;
pub const BACKUP_HEADER_LEN: usize = 34; // 4B magic + 2B ver + 4B m + 4B t + 4B p + 16B salt

/// Result of authenticating and opening a `KVLT` v1 or v2 envelope.
pub struct OpenedEnvelope {
    pub version: u16,
    pub epoch_seq: u64,
    pub plaintext: Zeroizing<Vec<u8>>,
}

pub fn backup_path_for(path: &Path) -> PathBuf {
    append_suffix(path, ".bak")
}

pub fn temp_path_for(path: &Path) -> PathBuf {
    append_suffix(path, ".tmp")
}

pub fn lock_path_for(path: &Path) -> PathBuf {
    append_suffix(path, ".lock")
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("kinesis.kvault")
        .to_string();
    name.push_str(suffix);
    path.with_file_name(name)
}

fn open_private_write(path: &Path, truncate: bool) -> Result<File, VaultError> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(truncate);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    Ok(opts.open(path)?)
}

/// Acquires an exclusive non-blocking OS lock file guarding concurrent vault access.
pub fn acquire_lock(path: &Path) -> Result<File, VaultError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let lock_path = lock_path_for(path);
    let mut opts = OpenOptions::new();
    opts.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(&lock_path)?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => Err(VaultError::VaultLocked),
        Err(TryLockError::Error(e)) => Err(VaultError::Io(e)),
    }
}

/// Pads `plaintext` with a 4-byte LE length prefix and CSPRNG filler up to a 64 KiB multiple.
pub fn pad_to_bucket(plaintext: &[u8]) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    let len_u32 = u32::try_from(plaintext.len())
        .map_err(|_| VaultError::InvalidInput("payload exceeds 4 GiB".into()))?;
    let raw_len = 4usize
        .checked_add(plaintext.len())
        .ok_or_else(|| VaultError::InvalidInput("payload length overflow".into()))?;
    let buckets = raw_len.div_ceil(BUCKET_BYTES).max(1);
    let padded_len = buckets * BUCKET_BYTES;
    let mut buf = Zeroizing::new(vec![0u8; padded_len]);
    buf[0..4].copy_from_slice(&len_u32.to_le_bytes());
    buf[4..4 + plaintext.len()].copy_from_slice(plaintext);
    if padded_len > raw_len {
        getrandom::getrandom(&mut buf[raw_len..padded_len])
            .map_err(|e| VaultError::Rng(e.to_string()))?;
    }
    Ok(buf)
}

/// Strips 64 KiB bucket padding after AEAD authentication.
pub fn unpad_from_bucket(buf: Zeroizing<Vec<u8>>) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    if buf.len() < 4 {
        return Err(VaultError::InvalidEnvelope);
    }
    let len = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    let end = 4usize.checked_add(len).ok_or(VaultError::InvalidEnvelope)?;
    if end > buf.len() {
        return Err(VaultError::InvalidEnvelope);
    }
    Ok(Zeroizing::new(buf[4..end].to_vec()))
}

/// Legacy `KVLT` v1 seal (preserved for backwards-compatibility tests).
pub fn seal(dek: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, VaultError> {
    let cipher = XChaCha20Poly1305::new(dek.into());
    let mut header = [0u8; HEADER_LEN];
    header[0..4].copy_from_slice(MAGIC);
    header[4..6].copy_from_slice(&VERSION.to_le_bytes());
    header[6..8].copy_from_slice(&0u16.to_le_bytes());

    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce_bytes).map_err(|e| VaultError::Rng(e.to_string()))?;
    let nonce = XNonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: &header,
            },
        )
        .map_err(|_| VaultError::AuthenticationFailed)?;

    let mut out = Vec::with_capacity(HEADER_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Verifies legacy `KVLT` v1 envelope header, version, and Poly1305 tag.
pub fn open(dek: &[u8; 32], bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    if bytes.len() < HEADER_LEN + NONCE_LEN + TAG_LEN {
        return Err(VaultError::InvalidEnvelope);
    }
    let header = &bytes[0..HEADER_LEN];
    if &header[0..4] != MAGIC {
        return Err(VaultError::InvalidEnvelope);
    }
    let ver = u16::from_le_bytes([header[4], header[5]]);
    if ver != VERSION {
        return Err(VaultError::UnsupportedVersion(ver));
    }

    let nonce = XNonce::from_slice(&bytes[HEADER_LEN..HEADER_LEN + NONCE_LEN]);
    let ciphertext = &bytes[HEADER_LEN + NONCE_LEN..];

    let cipher = XChaCha20Poly1305::new(dek.into());
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: ciphertext,
                aad: header,
            },
        )
        .map_err(|_| VaultError::AuthenticationFailed)?;
    Ok(Zeroizing::new(plaintext))
}

/// Seals plaintext SQLite bytes into a `KVLT` v2 envelope with 64 KiB bucket padding
/// and an authenticated `epoch_seq` rollback-resistance counter.
pub fn seal_v2(
    envelope_key: &[u8; 32],
    epoch_seq: u64,
    plaintext: &[u8],
) -> Result<Vec<u8>, VaultError> {
    let padded = pad_to_bucket(plaintext)?;
    let mut header = [0u8; HEADER_LEN_V2];
    header[0..4].copy_from_slice(MAGIC);
    header[4..6].copy_from_slice(&VERSION_V2.to_le_bytes());
    header[6..8].copy_from_slice(&FLAG_PADDED.to_le_bytes());
    header[8..16].copy_from_slice(&epoch_seq.to_le_bytes());

    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce_bytes).map_err(|e| VaultError::Rng(e.to_string()))?;

    let cipher = XChaCha20Poly1305::new(envelope_key.into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &padded,
                aad: &header,
            },
        )
        .map_err(|_| VaultError::AuthenticationFailed)?;

    let mut out = Vec::with_capacity(HEADER_LEN_V2 + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Opens either a legacy `KVLT` v1 envelope (using `master_dek`) or a `KVLT` v2 envelope
/// (using HKDF-derived `envelope_key`).
pub fn open_any(
    master_dek: &[u8; 32],
    envelope_key: &[u8; 32],
    bytes: &[u8],
) -> Result<OpenedEnvelope, VaultError> {
    if bytes.len() < 8 || &bytes[0..4] != MAGIC {
        return Err(VaultError::InvalidEnvelope);
    }
    let ver = u16::from_le_bytes([bytes[4], bytes[5]]);
    match ver {
        VERSION => {
            let plaintext = open(master_dek, bytes)?;
            Ok(OpenedEnvelope {
                version: VERSION,
                epoch_seq: 0,
                plaintext,
            })
        }
        VERSION_V2 => {
            if bytes.len() < HEADER_LEN_V2 + NONCE_LEN + TAG_LEN {
                return Err(VaultError::InvalidEnvelope);
            }
            let header = &bytes[0..HEADER_LEN_V2];
            let flags = u16::from_le_bytes([header[6], header[7]]);
            if flags & !FLAG_PADDED != 0 {
                return Err(VaultError::InvalidEnvelope);
            }
            let epoch_seq = u64::from_le_bytes([
                header[8], header[9], header[10], header[11], header[12], header[13], header[14],
                header[15],
            ]);
            let nonce = XNonce::from_slice(&bytes[HEADER_LEN_V2..HEADER_LEN_V2 + NONCE_LEN]);
            let ciphertext = &bytes[HEADER_LEN_V2 + NONCE_LEN..];
            let cipher = XChaCha20Poly1305::new(envelope_key.into());
            let raw = Zeroizing::new(
                cipher
                    .decrypt(
                        nonce,
                        Payload {
                            msg: ciphertext,
                            aad: header,
                        },
                    )
                    .map_err(|_| VaultError::AuthenticationFailed)?,
            );
            let plaintext = if flags & FLAG_PADDED != 0 {
                unpad_from_bucket(raw)?
            } else {
                raw
            };
            Ok(OpenedEnvelope {
                version: VERSION_V2,
                epoch_seq,
                plaintext,
            })
        }
        other => Err(VaultError::UnsupportedVersion(other)),
    }
}

/// Seals a portable passphrase-protected backup (`KBAK` v1) using Argon2id + XChaCha20-Poly1305.
pub fn seal_backup(
    passphrase: &str,
    cfg: Argon2Config,
    plaintext: &[u8],
) -> Result<Vec<u8>, VaultError> {
    if passphrase.chars().count() < 12 {
        return Err(VaultError::WeakPassphrase);
    }
    cfg.validate_bounds()?;
    let mut salt = [0u8; 16];
    getrandom::getrandom(&mut salt).map_err(|e| VaultError::Rng(e.to_string()))?;
    let key = derive_backup_key(passphrase, &salt, cfg)?;
    let padded = pad_to_bucket(plaintext)?;

    let mut header = [0u8; BACKUP_HEADER_LEN];
    header[0..4].copy_from_slice(BACKUP_MAGIC);
    header[4..6].copy_from_slice(&BACKUP_VERSION.to_le_bytes());
    header[6..10].copy_from_slice(&cfg.m_cost_kib.to_le_bytes());
    header[10..14].copy_from_slice(&cfg.t_cost.to_le_bytes());
    header[14..18].copy_from_slice(&cfg.p_cost.to_le_bytes());
    header[18..34].copy_from_slice(&salt);

    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce_bytes).map_err(|e| VaultError::Rng(e.to_string()))?;
    let cipher = XChaCha20Poly1305::new(key.as_ref().into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &padded,
                aad: &header,
            },
        )
        .map_err(|_| VaultError::AuthenticationFailed)?;

    let mut out = Vec::with_capacity(BACKUP_HEADER_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Opens and authenticates a portable `KBAK` v1 encrypted backup archive.
pub fn open_backup(passphrase: &str, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    if bytes.len() < BACKUP_HEADER_LEN + NONCE_LEN + TAG_LEN {
        return Err(VaultError::InvalidEnvelope);
    }
    let header = &bytes[0..BACKUP_HEADER_LEN];
    if &header[0..4] != BACKUP_MAGIC {
        return Err(VaultError::InvalidEnvelope);
    }
    let ver = u16::from_le_bytes([header[4], header[5]]);
    if ver != BACKUP_VERSION {
        return Err(VaultError::UnsupportedVersion(ver));
    }
    let cfg = Argon2Config {
        m_cost_kib: u32::from_le_bytes([header[6], header[7], header[8], header[9]]),
        t_cost: u32::from_le_bytes([header[10], header[11], header[12], header[13]]),
        p_cost: u32::from_le_bytes([header[14], header[15], header[16], header[17]]),
    };
    cfg.validate_bounds()?;
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&header[18..34]);

    let key = derive_backup_key(passphrase, &salt, cfg)?;
    let nonce = XNonce::from_slice(&bytes[BACKUP_HEADER_LEN..BACKUP_HEADER_LEN + NONCE_LEN]);
    let ciphertext = &bytes[BACKUP_HEADER_LEN + NONCE_LEN..];
    let cipher = XChaCha20Poly1305::new(key.as_ref().into());
    let raw = Zeroizing::new(
        cipher
            .decrypt(
                nonce,
                Payload {
                    msg: ciphertext,
                    aad: header,
                },
            )
            .map_err(|_| VaultError::AuthenticationFailed)?,
    );
    unpad_from_bucket(raw)
}

/// Atomically persists bytes to `path` via atomic rolling encrypted `.bak`, temp file,
/// `sync_all()`, retryable rename (Windows AV/Defender sharing protection), and parent dir sync.
pub fn write_atomic(path: &Path, data: &[u8]) -> Result<(), VaultError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    if path.exists() {
        let prev = fs::read(path)?;
        let bak_path = backup_path_for(path);
        write_atomic_no_backup(&bak_path, &prev)?;
    }
    write_atomic_no_backup(path, data)
}

fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..5u32 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let retryable = cfg!(windows)
                    && matches!(
                        e.kind(),
                        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::WouldBlock
                    );
                last_err = Some(e);
                if !retryable || attempt == 4 {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(25 * (attempt as u64 + 1)));
            }
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("rename failed")))
}

/// Atomically writes `data` to `path` without touching the rolling `.bak` file.
pub fn write_atomic_no_backup(path: &Path, data: &[u8]) -> Result<(), VaultError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let tmp_path = temp_path_for(path);
    {
        let mut file = open_private_write(&tmp_path, true)?;
        file.write_all(data)?;
        file.sync_all()?;
    }
    if let Err(e) = rename_with_retry(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(VaultError::Io(e));
    }
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        let dir = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

/// Overwrites an existing file's full length with CSPRNG bytes, flushes, and deletes it.
pub fn shred_file(path: &Path) -> Result<(), VaultError> {
    if !path.exists() {
        return Ok(());
    }
    let len = fs::metadata(path)?.len();
    {
        let mut file = OpenOptions::new().write(true).open(path)?;
        let mut remaining = len;
        let mut buf = Zeroizing::new(vec![0u8; 64 * 1024]);
        while remaining > 0 {
            let chunk = remaining.min(buf.len() as u64) as usize;
            getrandom::getrandom(&mut buf[..chunk]).map_err(|e| VaultError::Rng(e.to_string()))?;
            file.write_all(&buf[..chunk])?;
            remaining -= chunk as u64;
        }
        file.sync_all()?;
    }
    fs::remove_file(path)?;
    Ok(())
}
