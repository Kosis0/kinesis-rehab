use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Minimal Clinically Important Difference (MCID) benchmarks from published literature.
pub const MCID_PSFS: f64 = 2.0;
pub const MCID_QUICKDASH: f64 = 15.9;
pub const MCID_KOOS_JR: f64 = 14.0;
pub const MCID_NDI_PCT: f64 = 15.0;

/// Checks whether a PROM score change meets or exceeds its published MCID threshold.
pub fn is_mcid_improved(baseline: f64, latest: f64, mcid: f64, higher_is_better: bool) -> bool {
    if !baseline.is_finite() || !latest.is_finite() || !mcid.is_finite() || mcid <= 0.0 {
        return false;
    }
    if higher_is_better {
        (latest - baseline) >= mcid
    } else {
        (baseline - latest) >= mcid
    }
}

/// Errors raised when validating standardized PROM responses.
#[derive(Debug, Error, PartialEq)]
pub enum PromError {
    #[error("PSFS requires between 1 and 5 activities, got {0}")]
    InvalidPsfsCount(usize),
    #[error("PROM item value {value} is outside valid range {min}..={max}")]
    OutOfRange { value: f64, min: f64, max: f64 },
    #[error("QuickDASH requires at least 10 answered items out of 11, got {0}")]
    QuickDashTooFewItems(usize),
    #[error("NDI requires at least 9 answered items out of 10, got {0}")]
    NdiTooFewItems(usize),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PsfsResult {
    pub mean_score_0_10: f64,
    pub item_count: usize,
}

pub fn score_psfs(activities: &[(&str, f64)]) -> Result<PsfsResult, PromError> {
    if !(1..=5).contains(&activities.len()) {
        return Err(PromError::InvalidPsfsCount(activities.len()));
    }
    let mut sum = 0.0;
    for &(_label, val) in activities {
        if !val.is_finite() || !(0.0..=10.0).contains(&val) {
            return Err(PromError::OutOfRange {
                value: val,
                min: 0.0,
                max: 10.0,
            });
        }
        sum += val;
    }
    Ok(PsfsResult {
        mean_score_0_10: sum / activities.len() as f64,
        item_count: activities.len(),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuickDashResult {
    pub disability_score_0_100: f64,
    pub answered_count: usize,
}

pub fn score_quickdash(responses: &[Option<u8>; 11]) -> Result<QuickDashResult, PromError> {
    let mut sum = 0.0;
    let mut n = 0usize;
    for v in responses.iter().flatten() {
        if !(1..=5).contains(v) {
            return Err(PromError::OutOfRange {
                value: *v as f64,
                min: 1.0,
                max: 5.0,
            });
        }
        sum += *v as f64;
        n += 1;
    }
    if n < 10 {
        return Err(PromError::QuickDashTooFewItems(n));
    }
    Ok(QuickDashResult {
        disability_score_0_100: ((sum / n as f64) - 1.0) * 25.0,
        answered_count: n,
    })
}

const KOOS_JR_INTERVAL_TABLE: [f64; 29] = [
    100.000, 91.975, 84.600, 79.914, 76.332, 73.342, 70.704, 68.284, 65.994, 63.776, 61.583,
    59.381, 57.140, 54.840, 52.465, 50.012, 47.487, 44.905, 42.281, 39.625, 36.931, 34.174, 31.307,
    28.251, 24.875, 20.941, 15.939, 8.291, 0.000,
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KoosJrResult {
    pub raw_sum_0_28: u8,
    pub interval_score_0_100: f64,
}

pub fn score_koos_jr(responses: &[u8; 7]) -> Result<KoosJrResult, PromError> {
    let mut raw: u8 = 0;
    for &v in responses {
        if v > 4 {
            return Err(PromError::OutOfRange {
                value: v as f64,
                min: 0.0,
                max: 4.0,
            });
        }
        raw += v;
    }
    Ok(KoosJrResult {
        raw_sum_0_28: raw,
        interval_score_0_100: KOOS_JR_INTERVAL_TABLE[raw as usize],
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NdiResult {
    pub raw_sum_0_50: u8,
    pub disability_pct_0_100: f64,
}

pub fn score_ndi_with_optional(responses: &[Option<u8>; 10]) -> Result<NdiResult, PromError> {
    let mut raw: u8 = 0;
    let mut answered = 0usize;
    for v in responses.iter().flatten() {
        if *v > 5 {
            return Err(PromError::OutOfRange {
                value: *v as f64,
                min: 0.0,
                max: 5.0,
            });
        }
        raw += *v;
        answered += 1;
    }
    if answered < 9 {
        return Err(PromError::NdiTooFewItems(answered));
    }
    let max_possible = (answered as f64) * 5.0;
    Ok(NdiResult {
        raw_sum_0_50: raw,
        disability_pct_0_100: (raw as f64 / max_possible) * 100.0,
    })
}

pub fn score_ndi(responses: &[u8; 10]) -> Result<NdiResult, PromError> {
    let opts: [Option<u8>; 10] = std::array::from_fn(|i| Some(responses[i]));
    score_ndi_with_optional(&opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_psfs_and_mcid() {
        let r = score_psfs(&[("Reach top shelf", 4.0), ("Put on coat", 6.0)]).unwrap();
        assert!((r.mean_score_0_10 - 5.0).abs() < 1e-6);
        assert!(is_mcid_improved(4.0, 6.0, MCID_PSFS, true));
        assert!(!is_mcid_improved(4.0, 5.5, MCID_PSFS, true));
        assert!(is_mcid_improved(50.0, 32.0, MCID_QUICKDASH, false));
        assert!(matches!(
            score_psfs(&[]),
            Err(PromError::InvalidPsfsCount(0))
        ));
    }

    #[test]
    fn test_quickdash_complete_and_partial() {
        assert!(
            (score_quickdash(&[Some(1); 11])
                .unwrap()
                .disability_score_0_100
                - 0.0)
                .abs()
                < 1e-6
        );
        assert!(
            (score_quickdash(&[Some(5); 11])
                .unwrap()
                .disability_score_0_100
                - 100.0)
                .abs()
                < 1e-6
        );
        let mut missing_one = [Some(3); 11];
        missing_one[10] = None;
        let partial = score_quickdash(&missing_one).unwrap();
        assert_eq!(partial.answered_count, 10);
        assert!((partial.disability_score_0_100 - 50.0).abs() < 1e-6);
        let mut missing_two = missing_one;
        missing_two[9] = None;
        assert!(matches!(
            score_quickdash(&missing_two),
            Err(PromError::QuickDashTooFewItems(9))
        ));
    }

    #[test]
    fn test_koos_jr_and_ndi() {
        assert!((score_koos_jr(&[0; 7]).unwrap().interval_score_0_100 - 100.0).abs() < 1e-6);
        assert!((score_koos_jr(&[4; 7]).unwrap().interval_score_0_100 - 0.0).abs() < 1e-6);
        assert!((score_ndi(&[5; 10]).unwrap().disability_pct_0_100 - 100.0).abs() < 1e-6);
    }
}
