use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Domain-separation prefix prepended before Ed25519 signing/verification so
/// prescription signatures can never collide with other JSON payloads.
const PRESCRIPTION_DOMAIN_TAG: &[u8] = b"KINESIS-RX-V1\n";

/// Errors validating an offline `.kinesis-rx` prescription bundle.
#[derive(Debug, Error, PartialEq)]
pub enum PrescriptionError {
    #[error("unsupported prescription schema version: {0}")]
    UnsupportedVersion(u32),
    #[error("prescription contains no exercise items")]
    EmptyItems,
    #[error("item '{0}' has invalid target ROM ceiling or sets/reps")]
    InvalidItem(String),
    #[error("invalid expiry timestamp '{0}' (must be non-empty and >= issued_at_iso)")]
    InvalidExpiry(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrescriptionItem {
    pub protocol_id: String,
    pub target_rom_deg: f64,
    pub clinician_ceiling_deg: f64,
    pub sets: u32,
    pub reps_per_set: u32,
    pub hold_ms: u32,
    pub days_per_week: u8,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SignedPrescription {
    pub schema_version: u32,
    pub clinician_label: String,
    pub issued_at_iso: String,
    pub expires_at_iso: Option<String>,
    pub patient_alias: String,
    pub items: Vec<PrescriptionItem>,
    pub ed25519_public_key_b64: String,
    pub signature_b64: String,
}

fn parse_rfc3339_utc_secs(ts: &str) -> Option<i64> {
    let b = ts.as_bytes();
    if b.len() < 20
        || b[4] != b'-'
        || b[7] != b'-'
        || (b[10] != b'T' && b[10] != b't')
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let parse_u = |s: &str| s.parse::<i64>().ok();
    let y = parse_u(&ts[0..4])?;
    let m = parse_u(&ts[5..7])?;
    let d = parse_u(&ts[8..10])?;
    let h = parse_u(&ts[11..13])?;
    let min = parse_u(&ts[14..16])?;
    let sec = parse_u(&ts[17..19])?;
    if !(1970..=2999).contains(&y)
        || !(1..=12).contains(&m)
        || !(1..=31).contains(&d)
        || !(0..=23).contains(&h)
        || !(0..=59).contains(&min)
        || !(0..=59).contains(&sec)
    {
        return None;
    }
    let rest = &ts[19..];
    let tz = if let Some(stripped) = rest.strip_prefix('.') {
        let frac_end = stripped
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(stripped.len());
        if frac_end == 0 {
            return None;
        }
        &stripped[frac_end..]
    } else {
        rest
    };
    let tz_offset_s = if tz == "Z" || tz == "z" {
        0
    } else if tz.len() == 6
        && (tz.starts_with('+') || tz.starts_with('-'))
        && tz.as_bytes()[3] == b':'
    {
        let sign = if tz.starts_with('+') { 1 } else { -1 };
        let th = parse_u(&tz[1..3])?;
        let tm = parse_u(&tz[4..6])?;
        if !(0..=23).contains(&th) || !(0..=59).contains(&tm) {
            return None;
        }
        sign * (th * 3600 + tm * 60)
    } else {
        return None;
    };
    // Howard Hinnant days_from_civil algorithm
    let y_adj = y - if m <= 2 { 1 } else { 0 };
    let era = y_adj.div_euclid(400);
    let yoe = y_adj.rem_euclid(400);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + min * 60 + sec - tz_offset_s)
}

/// Formats finite floats identically to JavaScript `JSON.stringify` (rounded to 2 decimals,
/// stripping trailing `.0` / `0`), ensuring byte-identical cross-language Ed25519 signatures.
fn serialize_canonical_deg<S: serde::Serializer>(val: &f64, s: S) -> Result<S::Ok, S::Error> {
    let rounded = (val * 100.0).round() / 100.0;
    if rounded.fract().abs() < 1e-9 {
        s.serialize_i64(rounded as i64)
    } else {
        s.serialize_f64(rounded)
    }
}

impl SignedPrescription {
    pub const CURRENT_VERSION: u32 = 1;

    pub fn validate_structure(&self) -> Result<(), PrescriptionError> {
        if self.schema_version != Self::CURRENT_VERSION {
            return Err(PrescriptionError::UnsupportedVersion(self.schema_version));
        }
        if self.items.is_empty() {
            return Err(PrescriptionError::EmptyItems);
        }
        let Some(issued_s) = parse_rfc3339_utc_secs(&self.issued_at_iso) else {
            return Err(PrescriptionError::InvalidExpiry(self.issued_at_iso.clone()));
        };
        if let Some(exp) = &self.expires_at_iso {
            let Some(exp_s) = parse_rfc3339_utc_secs(exp) else {
                return Err(PrescriptionError::InvalidExpiry(exp.clone()));
            };
            if exp_s < issued_s {
                return Err(PrescriptionError::InvalidExpiry(exp.clone()));
            }
        }
        if self.clinician_label.trim().is_empty() || self.patient_alias.trim().is_empty() {
            return Err(PrescriptionError::InvalidItem("missing label/alias".into()));
        }
        for item in &self.items {
            if item.protocol_id.is_empty()
                || !item.target_rom_deg.is_finite()
                || !item.clinician_ceiling_deg.is_finite()
                || item.target_rom_deg < 0.0
                || item.clinician_ceiling_deg > 180.0
                || item.clinician_ceiling_deg < item.target_rom_deg
                || item.sets == 0
                || item.sets > 20
                || item.reps_per_set == 0
                || item.reps_per_set > 100
                || !(1..=7).contains(&item.days_per_week)
            {
                return Err(PrescriptionError::InvalidItem(item.protocol_id.clone()));
            }
        }
        Ok(())
    }

    /// Returns `true` if `expires_at_iso` is set and `<= now_iso` (strict RFC 3339 UTC compare).
    /// Malformed expiry strings fail closed as expired (`true`).
    pub fn is_expired(&self, now_iso: &str) -> bool {
        let Some(exp) = self.expires_at_iso.as_deref() else {
            return false;
        };
        let (Some(exp_s), Some(now_s)) =
            (parse_rfc3339_utc_secs(exp), parse_rfc3339_utc_secs(now_iso))
        else {
            return true;
        };
        exp_s <= now_s
    }

    /// Domain-separated canonical unsigned bytes signed/verified via Ed25519.
    /// Uses `serialize_canonical_deg` so Rust and JS `JSON.stringify` emit identical bytes.
    pub fn canonical_unsigned_bytes(&self) -> Result<Vec<u8>, serde_json::Error> {
        #[derive(Serialize)]
        struct CanonItem<'a> {
            protocol_id: &'a str,
            #[serde(serialize_with = "serialize_canonical_deg")]
            target_rom_deg: f64,
            #[serde(serialize_with = "serialize_canonical_deg")]
            clinician_ceiling_deg: f64,
            sets: u32,
            reps_per_set: u32,
            hold_ms: u32,
            days_per_week: u8,
            notes: &'a str,
        }
        #[derive(Serialize)]
        struct Unsigned<'a> {
            schema_version: u32,
            clinician_label: &'a str,
            issued_at_iso: &'a str,
            expires_at_iso: &'a Option<String>,
            patient_alias: &'a str,
            items: Vec<CanonItem<'a>>,
        }
        let items = self
            .items
            .iter()
            .map(|it| CanonItem {
                protocol_id: &it.protocol_id,
                target_rom_deg: it.target_rom_deg,
                clinician_ceiling_deg: it.clinician_ceiling_deg,
                sets: it.sets,
                reps_per_set: it.reps_per_set,
                hold_ms: it.hold_ms,
                days_per_week: it.days_per_week,
                notes: &it.notes,
            })
            .collect();
        let body = serde_json::to_vec(&Unsigned {
            schema_version: self.schema_version,
            clinician_label: &self.clinician_label,
            issued_at_iso: &self.issued_at_iso,
            expires_at_iso: &self.expires_at_iso,
            patient_alias: &self.patient_alias,
            items,
        })?;
        let mut out = Vec::with_capacity(PRESCRIPTION_DOMAIN_TAG.len() + body.len());
        out.extend_from_slice(PRESCRIPTION_DOMAIN_TAG);
        out.extend_from_slice(&body);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_domain_separation_and_expiry() {
        let mut rx = SignedPrescription {
            schema_version: 1,
            clinician_label: "Dr. Example, PT".into(),
            issued_at_iso: "2026-12-18T12:00:00Z".into(),
            expires_at_iso: Some("2027-01-18T12:00:00Z".into()),
            patient_alias: "Patient-01".into(),
            items: vec![PrescriptionItem {
                protocol_id: "ortho_shoulder_abduction".into(),
                target_rom_deg: 95.0,
                clinician_ceiling_deg: 120.0,
                sets: 3,
                reps_per_set: 8,
                hold_ms: 1500,
                days_per_week: 4,
                notes: "Keep shoulder relaxed".into(),
            }],
            ed25519_public_key_b64: String::new(),
            signature_b64: String::new(),
        };
        assert!(rx.validate_structure().is_ok());
        assert!(!rx.is_expired("2026-12-20T00:00:00Z"));
        assert!(rx.is_expired("2027-02-01T00:00:00Z"));
        let bytes = rx.canonical_unsigned_bytes().unwrap();
        assert!(bytes.starts_with(b"KINESIS-RX-V1\n"));

        rx.expires_at_iso = Some("2025-01-01T00:00:00Z".into());
        assert!(matches!(
            rx.validate_structure(),
            Err(PrescriptionError::InvalidExpiry(_))
        ));
    }
}
