//! Deterministic synthetic ground-truth patient generator, noise/occlusion
//! injector, and 5 clinical personas for zero-webcam verification and CI tests.

pub mod generators;
pub mod personas;
pub mod rng;

pub use generators::{
    generate_shoulder_abduction_stream, generate_thumb_opposition_stream, generate_tremor_stream,
};
pub use personas::ClinicalPersona;
pub use rng::SplitMix64;
