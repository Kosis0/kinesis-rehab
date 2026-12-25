//! Closed-loop adaptive dosing (Silbernagel Traffic-Light Pain-Monitoring Model with Rule #3),
//! standardized Patient-Reported Outcome Measures (PROMs) with MCID thresholds, and
//! domain-separated offline `.kinesis-rx` prescription schema.

pub mod prescription;
pub mod proms;
pub mod silbernagel;

pub use prescription::{PrescriptionError, PrescriptionItem, SignedPrescription};
pub use proms::{
    is_mcid_improved, score_koos_jr, score_ndi, score_psfs, score_quickdash, KoosJrResult,
    NdiResult, PromError, PsfsResult, QuickDashResult, MCID_KOOS_JR, MCID_NDI_PCT, MCID_PSFS,
    MCID_QUICKDASH,
};
pub use silbernagel::{
    adapt_prescription, adapt_prescription_v2, DailyDose, DoseDecision, SessionSymptomInput,
    SilbernagelZone,
};
