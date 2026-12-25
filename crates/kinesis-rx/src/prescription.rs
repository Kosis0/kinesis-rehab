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

impl SignedPrescription {
    pub const CURRENT_VERSION: u32 = 1;

    pub fn validate_structure(&self) -> Result<(), PrescriptionError> {
        if self.schema_version != Self::CURRENT_VERSION {
            return Err(PrescriptionError::UnsupportedVersion(self.schema_version));
        }
        if self.items.is_empty() {
            return Err(PrescriptionError::EmptyItems);
        }
        if let Some(exp) = &self.expires_at_iso {
            if exp.is_empty() || exp.as_str() < self.issued_at_iso.as_str() {
                return Err(PrescriptionError::InvalidExpiry(exp.clone()));
            }
        }
        for item in &self.items {
            if item.protocol_id.is_empty()
                || !item.target_rom_deg.is_finite()
                || !item.clinician_ceiling_deg.is_finite()
                || item.target_rom_deg < 0.0
                || item.clinician_ceiling_deg < item.target_rom_deg
                || item.sets == 0
                || item.reps_per_set == 0
                || !(1..=7).contains(&item.days_per_week)
            {
                return Err(PrescriptionError::InvalidItem(item.protocol_id.clone()));
            }
        }
        Ok(())
    }

    /// Returns `true` if `expires_at_iso` is set and `<= now_iso` (ISO-8601 UTC string compare).
    pub fn is_expired(&self, now_iso: &str) -> bool {
        self.expires_at_iso
            .as_deref()
            .is_some_and(|exp| exp <= now_iso)
    }

    /// Domain-separated canonical unsigned bytes signed/verified via Ed25519.
    pub fn canonical_unsigned_bytes(&self) -> Result<Vec<u8>, serde_json::Error> {
        #[derive(Serialize)]
        struct Unsigned<'a> {
            schema_version: u32,
            clinician_label: &'a str,
            issued_at_iso: &'a str,
            expires_at_iso: &'a Option<String>,
            patient_alias: &'a str,
            items: &'a [PrescriptionItem],
        }
        let body = serde_json::to_vec(&Unsigned {
            schema_version: self.schema_version,
            clinician_label: &self.clinician_label,
            issued_at_iso: &self.issued_at_iso,
            expires_at_iso: &self.expires_at_iso,
            patient_alias: &self.patient_alias,
            items: &self.items,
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
