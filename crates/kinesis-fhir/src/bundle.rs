use std::collections::{HashMap, HashSet};

use kinesis_core::{summarize_progression, MdcStatus, SessionSnapshot};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::models::ClinicalReportInput;
use crate::report::escape_html;

const CONFIDENTIALITY_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/v3-Confidentiality";

/// Replaces non-finite floats (`NaN`, `±Inf`) with `0.0` so JSON serialization never emits `null`.
pub(crate) fn sanitize_f64(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(-1e6, 1e6)
    } else {
        0.0
    }
}

fn strip_xml_illegal_chars(s: &str) -> String {
    s.chars()
        .filter(|&c| !matches!(c as u32, 0x00..=0x08 | 0x0B | 0x0C | 0x0E..=0x1F))
        .collect()
}

fn is_valid_rfc3339(ts: &str) -> bool {
    let b = ts.as_bytes();
    b.len() >= 20
        && b[4] == b'-'
        && b[7] == b'-'
        && (b[10] == b'T' || b[10] == b't')
        && b[13] == b':'
        && b[16] == b':'
        && (ts.ends_with('Z')
            || ts.ends_with('z')
            || (b.len() >= 25 && (b[b.len() - 6] == b'+' || b[b.len() - 6] == b'-')))
}

fn normalize_instant(ts: &str) -> String {
    if is_valid_rfc3339(ts) {
        ts.to_string()
    } else if ts.len() == 10 && ts.as_bytes()[4] == b'-' && ts.as_bytes()[7] == b'-' {
        format!("{ts}T00:00:00Z")
    } else {
        "1970-01-01T00:00:00Z".to_string()
    }
}

/// Derives a deterministic RFC 9562 UUIDv8 `urn:uuid:...` URI using SHA-256.
fn deterministic_urn_uuid(namespace: &str, name: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(namespace.as_bytes());
    hasher.update([0u8]);
    hasher.update(name.as_bytes());
    let digest = hasher.finalize();
    let mut b = [0u8; 16];
    b.copy_from_slice(&digest[..16]);
    b[6] = (b[6] & 0x0f) | 0x80; // RFC 9562 version 8 (custom SHA-256)
    b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122/9562 variant
    format!(
        "urn:uuid:{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

fn security_restricted() -> Value {
    json!([{
        "system": CONFIDENTIALITY_SYSTEM,
        "code": "R",
        "display": "restricted"
    }])
}

/// Generates a valid HL7 FHIR R4 `Bundle` (`type: "collection"`) containing:
/// - `Patient` (pseudonymized alias with `identifier`, `meta.security`, generated `text`; no invalid `note`)
/// - `Device` (KINESIS non-diagnostic companion metadata)
/// - `Observation` per session (`LOINC`, `SNOMED CT`, `UCUM`, reps, NPRS `72514-3`, RPE, compensations)
/// - `Observation` per safety/pain event linked via `derivedFrom`
/// - `Observation` per PROM score
/// - `DiagnosticReport` (`PT` category, `effectivePeriod`, Theil-Sen/OLS/`R²` conclusion)
pub fn build_fhir_r4_bundle(input: &ClinicalReportInput) -> Value {
    let ns = format!(
        "urn:kinesis:bundle:{}:{}",
        input.protocol_id, input.generated_at_iso
    );
    let patient_ref = deterministic_urn_uuid(&ns, "patient");
    let device_ref = deterministic_urn_uuid(&ns, "device");
    let report_ref = deterministic_urn_uuid(&ns, "diagnostic-report");
    let bundle_id = deterministic_urn_uuid(&ns, "bundle")
        .trim_start_matches("urn:uuid:")
        .to_string();

    let mut entries = Vec::new();
    let mut observation_refs = Vec::new();
    let mut session_lookup: HashMap<&str, (String, &str)> = HashMap::new();

    let escaped_alias = escape_html(&strip_xml_illegal_chars(&input.patient_alias));
    let bundle_instant = normalize_instant(&input.generated_at_iso);
    entries.push(json!({
        "fullUrl": patient_ref,
        "resource": {
            "resourceType": "Patient",
            "id": "kinesis-patient",
            "meta": { "security": security_restricted() },
            "identifier": [{
                "system": "urn:kinesis:local-profile",
                "value": input.patient_alias
            }],
            "name": [{ "text": input.patient_alias }],
            "text": {
                "status": "generated",
                "div": format!("<div xmlns=\"http://www.w3.org/1999/xhtml\">Pseudonymized KINESIS local profile: {escaped_alias}</div>")
            }
        }
    }));

    entries.push(json!({
        "fullUrl": device_ref,
        "resource": {
            "resourceType": "Device",
            "id": "kinesis-companion",
            "deviceName": [{
                "name": "KINESIS Home Exercise & Movement Tracking Companion",
                "type": "user-friendly-name"
            }],
            "version": [{ "value": env!("CARGO_PKG_VERSION") }],
            "note": [{
                "text": "Non-diagnostic markerless monocular vision tracking companion. Not cleared as a standalone medical diagnostic device."
            }]
        }
    }));

    for (idx, s) in input.sessions.iter().enumerate() {
        let obs_id = format!("obs-session-{}", idx + 1);
        let full_url = deterministic_urn_uuid(&ns, &format!("session:{}:{}", s.session_id, idx));
        observation_refs.push(json!({ "reference": full_url }));
        session_lookup.insert(
            s.session_id.as_str(),
            (full_url.clone(), s.recorded_at_iso.as_str()),
        );

        let mean_rom = sanitize_f64(s.mean_rom_deg);
        let peak_rom = sanitize_f64(s.peak_rom_deg);
        let conf = sanitize_f64(s.mean_confidence).clamp(0.0, 1.0);
        let mdc95 = sanitize_f64(input.mdc95);

        let mut components = vec![
            json!({
                "code": { "text": "Peak Active Range of Motion" },
                "valueQuantity": {
                    "value": peak_rom,
                    "unit": input.ucum_unit,
                    "system": "http://unitsofmeasure.org",
                    "code": input.ucum_unit
                }
            }),
            json!({
                "code": { "text": "Tracking Confidence Score (0-1)" },
                "valueQuantity": {
                    "value": conf,
                    "unit": "1",
                    "system": "http://unitsofmeasure.org",
                    "code": "1"
                }
            }),
            json!({
                "code": { "text": "Repetition Count" },
                "valueQuantity": {
                    "value": s.rep_count,
                    "unit": "{count}",
                    "system": "http://unitsofmeasure.org",
                    "code": "{count}"
                }
            }),
        ];
        if let Some(ldlj) = s.mean_ldlj.filter(|v| v.is_finite()) {
            components.push(json!({
                "code": { "text": "Log Dimensionless Jerk (LDLJ Smoothness; less negative = smoother)" },
                "valueQuantity": {
                    "value": ldlj,
                    "unit": "1",
                    "system": "http://unitsofmeasure.org",
                    "code": "1"
                }
            }));
        }
        if let Some(lsi) = s.mean_lsi_pct.filter(|v| v.is_finite()) {
            components.push(json!({
                "code": { "text": "Limb Symmetry Index (LSI)" },
                "valueQuantity": {
                    "value": lsi,
                    "unit": "%",
                    "system": "http://unitsofmeasure.org",
                    "code": "%"
                }
            }));
        }
        if let Some(dtw) = s.mean_dtw_score.filter(|v| v.is_finite()) {
            components.push(json!({
                "code": { "text": "DTW Trajectory Fidelity Score (0-100)" },
                "valueQuantity": {
                    "value": dtw,
                    "unit": "1",
                    "system": "http://unitsofmeasure.org",
                    "code": "1"
                }
            }));
        }
        if let Some(nprs) = s.post_nprs {
            components.push(json!({
                "code": {
                    "coding": [{
                        "system": "http://loinc.org",
                        "code": "72514-3",
                        "display": "Pain severity - 0-10 verbal numeric rating [Score] - Reported"
                    }],
                    "text": "Pain severity - 0-10 verbal numeric rating"
                },
                "valueQuantity": {
                    "value": nprs.min(10),
                    "unit": "{score}",
                    "system": "http://unitsofmeasure.org",
                    "code": "{score}"
                }
            }));
        }
        if let Some(rpe) = s.post_rpe {
            components.push(json!({
                "code": { "text": "Borg CR10 RPE" },
                "valueQuantity": {
                    "value": rpe.min(10),
                    "unit": "{score}",
                    "system": "http://unitsofmeasure.org",
                    "code": "{score}"
                }
            }));
        }
        if !s.compensations.is_empty() {
            components.push(json!({
                "code": { "text": "Observed Movement Compensations" },
                "valueString": s.compensations.join(", ")
            }));
        }

        entries.push(json!({
            "fullUrl": full_url,
            "resource": {
                "resourceType": "Observation",
                "id": obs_id,
                "status": "final",
                "category": [{
                    "coding": [{
                        "system": "http://terminology.hl7.org/CodeSystem/observation-category",
                        "code": "exam",
                        "display": "Exam"
                    }]
                }],
                "code": {
                    "coding": [{
                        "system": "http://loinc.org",
                        "code": input.loinc,
                        "display": input.protocol_name
                    }],
                    "text": input.protocol_name
                },
                "subject": { "reference": patient_ref },
                "device": { "reference": device_ref },
                "effectiveDateTime": s.recorded_at_iso,
                "bodySite": {
                    "coding": [{
                        "system": "http://snomed.info/sct",
                        "code": input.snomed_body_site
                    }]
                },
                "valueQuantity": {
                    "value": mean_rom,
                    "unit": input.ucum_unit,
                    "system": "http://unitsofmeasure.org",
                    "code": input.ucum_unit
                },
                "method": {
                    "text": "Markerless monocular vision with rigid-bone IK — non-diagnostic companion tracking"
                },
                "note": [{
                    "text": format!(
                        "Protocol {} | Reps: {} | Confidence: {:.2} | MDC95: {:.1} {}",
                        input.protocol_id, s.rep_count, conf, mdc95, input.ucum_unit
                    )
                }],
                "component": components
            }
        }));
    }

    for (idx, ev) in input.safety_events.iter().enumerate() {
        let obs_id = format!("obs-safety-{}", idx + 1);
        let full_url = deterministic_urn_uuid(&ns, &format!("safety:{}:{}", ev.session_id, idx));
        observation_refs.push(json!({ "reference": full_url }));

        let mut resource = json!({
            "resourceType": "Observation",
            "id": obs_id,
            "status": "final",
            "category": [{
                "coding": [{
                    "system": "http://terminology.hl7.org/CodeSystem/observation-category",
                    "code": "survey",
                    "display": "Survey"
                }]
            }],
            "code": { "text": format!("Session Safety / Comfort Event ({})", ev.event_type) },
            "subject": { "reference": patient_ref },
            "device": { "reference": device_ref },
            "note": [{
                "text": format!(
                    "Session {} @ {:.0} ms | Action: {} | Self-reported NPRS: {}",
                    ev.session_id,
                    sanitize_f64(ev.ts_ms),
                    ev.action_taken,
                    ev.user_nprs.map_or_else(|| "none".into(), |n| format!("{}/10", n.min(10)))
                )
            }]
        });
        if let Some(nprs) = ev.user_nprs {
            resource["valueQuantity"] = json!({
                "value": nprs.min(10),
                "unit": "{score}",
                "system": "http://unitsofmeasure.org",
                "code": "{score}"
            });
        } else {
            resource["dataAbsentReason"] = json!({
                "coding": [{
                    "system": "http://terminology.hl7.org/CodeSystem/data-absent-reason",
                    "code": "not-asked",
                    "display": "Not Asked"
                }]
            });
        }
        if let Some((sess_urn, sess_iso)) = session_lookup.get(ev.session_id.as_str()) {
            resource["effectiveDateTime"] = json!(normalize_instant(sess_iso));
            resource["derivedFrom"] = json!([{ "reference": sess_urn }]);
        } else {
            resource["effectiveDateTime"] = json!(bundle_instant);
        }

        entries.push(json!({
            "fullUrl": full_url,
            "resource": resource
        }));
    }

    for (idx, prom) in input.proms.iter().enumerate() {
        let obs_id = format!("obs-prom-{}", idx + 1);
        let full_url = deterministic_urn_uuid(&ns, &format!("prom:{}:{}", prom.prom_kind, idx));
        observation_refs.push(json!({ "reference": full_url }));

        entries.push(json!({
            "fullUrl": full_url,
            "resource": {
                "resourceType": "Observation",
                "id": obs_id,
                "status": "final",
                "category": [{
                    "coding": [{
                        "system": "http://terminology.hl7.org/CodeSystem/observation-category",
                        "code": "survey",
                        "display": "Survey"
                    }]
                }],
                "code": { "text": format!("PROM Questionnaire: {}", prom.prom_kind) },
                "subject": { "reference": patient_ref },
                "effectiveDateTime": prom.recorded_at_iso,
                "valueQuantity": {
                    "value": sanitize_f64(prom.score),
                    "unit": "1",
                    "system": "http://unitsofmeasure.org",
                    "code": "1"
                }
            }
        }));
    }

    let snaps: Vec<SessionSnapshot> = input
        .sessions
        .iter()
        .map(|s| SessionSnapshot {
            day_index: sanitize_f64(s.day_index),
            mean_rom_deg: sanitize_f64(s.mean_rom_deg),
            mean_ldlj: s.mean_ldlj.filter(|v| v.is_finite()),
            mean_lsi_pct: s.mean_lsi_pct.filter(|v| v.is_finite()),
            pause_events: s.pause_events,
        })
        .collect();
    let mdc95 = sanitize_f64(input.mdc95);
    let conclusion = summarize_progression(&snaps, mdc95).map_or_else(
        || "Insufficient sessions to evaluate MDC95 progression.".to_string(),
        |p| {
            let status_label = match p.mdc_status {
                MdcStatus::MeaningfulGain => "Meaningful Gain (>= MDC95)",
                MdcStatus::WithinVariance => "Within Measurement Variance (< MDC95)",
                MdcStatus::MeaningfulDecline => "Meaningful Decline (<= -MDC95)",
            };
            format!(
                "{status_label}: {:+.1} {} ({:.1} -> {:.1}), Theil-Sen slope {:+.1} {}/week, OLS slope {:+.1} {}/week, R²={:.2}. Non-diagnostic tracking summary.",
                sanitize_f64(p.delta_rom_deg),
                input.ucum_unit,
                sanitize_f64(p.baseline_rom_deg),
                sanitize_f64(p.latest_rom_deg),
                sanitize_f64(p.rom_slope_deg_per_week),
                input.ucum_unit,
                sanitize_f64(p.ols_slope_deg_per_week),
                input.ucum_unit,
                sanitize_f64(p.r_squared)
            )
        },
    );

    let mut report = json!({
        "resourceType": "DiagnosticReport",
        "id": "kinesis-summary",
        "status": "final",
        "category": [{
            "coding": [{
                "system": "http://terminology.hl7.org/CodeSystem/v2-0074",
                "code": "PT",
                "display": "Physical Therapy"
            }]
        }],
        "code": {
            "coding": [{
                "system": "http://loinc.org",
                "code": input.loinc,
                "display": input.protocol_name
            }],
            "text": format!("KINESIS Home Exercise Summary — {}", input.protocol_name)
        },
        "subject": { "reference": patient_ref },
        "issued": bundle_instant,
        "result": observation_refs,
        "conclusion": conclusion
    });
    if !input.sessions.is_empty() {
        let mut by_day = input.sessions.iter().collect::<Vec<_>>();
        by_day.sort_by(|a, b| sanitize_f64(a.day_index).total_cmp(&sanitize_f64(b.day_index)));
        let start = normalize_instant(&by_day[0].recorded_at_iso);
        let end = normalize_instant(&by_day[by_day.len() - 1].recorded_at_iso);
        report["effectivePeriod"] = json!({ "start": start, "end": end });
    }

    entries.push(json!({
        "fullUrl": report_ref,
        "resource": report
    }));

    json!({
        "resourceType": "Bundle",
        "id": bundle_id,
        "identifier": {
            "system": "urn:kinesis:bundle",
            "value": bundle_id
        },
        "meta": {
            "lastUpdated": bundle_instant,
            "security": security_restricted()
        },
        "type": "collection",
        "timestamp": bundle_instant,
        "entry": entries
    })
}

/// Validates structural, coding, and referential integrity of an HL7 FHIR R4 Bundle.
pub fn validate_fhir_bundle(bundle: &Value) -> Result<(), Vec<String>> {
    let mut errors = Vec::new();
    if bundle.get("resourceType").and_then(Value::as_str) != Some("Bundle") {
        errors.push("bundle.resourceType must be 'Bundle'".into());
    }
    if bundle.get("type").and_then(Value::as_str) != Some("collection") {
        errors.push("bundle.type must be 'collection'".into());
    }
    let Some(entries) = bundle.get("entry").and_then(Value::as_array) else {
        errors.push("bundle.entry must be an array".into());
        return Err(errors);
    };

    let mut urls = HashSet::new();
    for (idx, entry) in entries.iter().enumerate() {
        let full_url = entry.get("fullUrl").and_then(Value::as_str);
        match full_url {
            Some(u)
                if u.starts_with("urn:uuid:")
                    || u.starts_with("http://")
                    || u.starts_with("https://") =>
            {
                if !urls.insert(u.to_string()) {
                    errors.push(format!("entry[{idx}].fullUrl '{u}' is duplicated"));
                }
            }
            _ => errors.push(format!(
                "entry[{idx}].fullUrl must be an absolute URI (urn:uuid:, http://, or https://)"
            )),
        }

        let Some(res) = entry.get("resource").and_then(Value::as_object) else {
            errors.push(format!("entry[{idx}].resource must be an object"));
            continue;
        };
        let rtype = res.get("resourceType").and_then(Value::as_str);
        if rtype.is_none_or(str::is_empty) {
            errors.push(format!("entry[{idx}].resource.resourceType is required"));
        }
        if res
            .get("id")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
        {
            errors.push(format!("entry[{idx}].resource.id is required"));
        }

        if rtype == Some("Patient") && res.contains_key("note") {
            errors.push(format!(
                "entry[{idx}] Patient resource must not contain invalid FHIR R4 'note' field"
            ));
        }
        if rtype == Some("Observation") {
            if res
                .get("status")
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
            {
                errors.push(format!("entry[{idx}] Observation.status is required"));
            }
            if res.get("code").is_none() {
                errors.push(format!("entry[{idx}] Observation.code is required"));
            }
            if res
                .get("subject")
                .and_then(|s| s.get("reference"))
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
            {
                errors.push(format!(
                    "entry[{idx}] Observation.subject.reference is required"
                ));
            }
            if let Some(vq) = res.get("valueQuantity") {
                if !vq.get("value").is_some_and(Value::is_number) {
                    errors.push(format!(
                        "entry[{idx}] Observation.valueQuantity.value must be a non-null number"
                    ));
                }
                if vq.get("system").and_then(Value::as_str) == Some("http://unitsofmeasure.org")
                    && vq
                        .get("code")
                        .and_then(Value::as_str)
                        .is_none_or(str::is_empty)
                {
                    errors.push(format!(
                        "entry[{idx}] Observation.valueQuantity.code is required with UCUM system"
                    ));
                }
            }
            if let Some(comps) = res.get("component").and_then(Value::as_array) {
                for (cidx, comp) in comps.iter().enumerate() {
                    if let Some(vq) = comp.get("valueQuantity") {
                        if !vq.get("value").is_some_and(Value::is_number) {
                            errors.push(format!(
                                "entry[{idx}].component[{cidx}].valueQuantity.value must be a non-null number"
                            ));
                        }
                    }
                }
            }
        }
        if rtype == Some("DiagnosticReport") {
            if res
                .get("status")
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
            {
                errors.push(format!("entry[{idx}] DiagnosticReport.status is required"));
            }
            if res.get("code").is_none() {
                errors.push(format!("entry[{idx}] DiagnosticReport.code is required"));
            }
            if res
                .get("subject")
                .and_then(|s| s.get("reference"))
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
            {
                errors.push(format!(
                    "entry[{idx}] DiagnosticReport.subject.reference is required"
                ));
            }
        }
    }

    for (idx, entry) in entries.iter().enumerate() {
        if let Some(res) = entry.get("resource") {
            check_references(res, &urls, idx, &mut errors);
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

fn check_references(
    val: &Value,
    known_urls: &HashSet<String>,
    idx: usize,
    errors: &mut Vec<String>,
) {
    match val {
        Value::Object(map) => {
            if let Some(Value::String(r)) = map.get("reference") {
                if !known_urls.contains(r) {
                    errors.push(format!("entry[{idx}] contains unresolved reference '{r}'"));
                }
            }
            for child in map.values() {
                check_references(child, known_urls, idx, errors);
            }
        }
        Value::Array(items) => {
            for child in items {
                check_references(child, known_urls, idx, errors);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::models::{ClinicalSessionInput, PromSummary, SafetyEventSummary};

    pub(crate) fn sample_input() -> ClinicalReportInput {
        ClinicalReportInput {
            patient_alias: "Alex <script>alert(1)</script>".into(),
            generated_at_iso: "2026-12-18T14:00:00Z".into(),
            protocol_id: "ortho_shoulder_abduction".into(),
            protocol_name: "Shoulder Abduction (Coronal Raise)".into(),
            loinc: "41357-5".into(),
            snomed_body_site: "16982005".into(),
            ucum_unit: "deg".into(),
            mdc95: 5.0,
            sessions: vec![
                ClinicalSessionInput {
                    session_id: "s1".into(),
                    day_index: 0.0,
                    recorded_at_iso: "2026-12-10T10:00:00Z".into(),
                    mean_rom_deg: 98.0,
                    peak_rom_deg: 102.0,
                    rep_count: 8,
                    mean_ldlj: Some(-8.2),
                    mean_lsi_pct: Some(82.0),
                    mean_dtw_score: Some(78.0),
                    mean_confidence: 0.91,
                    post_nprs: Some(3),
                    post_rpe: Some(4),
                    pause_events: 0,
                    compensations: vec!["shoulder_hike".into()],
                },
                ClinicalSessionInput {
                    session_id: "s2".into(),
                    day_index: 7.0,
                    recorded_at_iso: "2026-12-17T10:00:00Z".into(),
                    mean_rom_deg: 106.5,
                    peak_rom_deg: 112.0,
                    rep_count: 10,
                    mean_ldlj: Some(-6.8),
                    mean_lsi_pct: Some(89.5),
                    mean_dtw_score: Some(87.0),
                    mean_confidence: 0.94,
                    post_nprs: Some(2),
                    post_rpe: Some(4),
                    pause_events: 1,
                    compensations: vec![],
                },
            ],
            safety_events: vec![SafetyEventSummary {
                session_id: "s2".into(),
                ts_ms: 12000.0,
                event_type: "pain_check_in".into(),
                user_nprs: Some(2),
                action_taken: "resumed_after_<rest>".into(),
            }],
            proms: vec![
                PromSummary {
                    prom_kind: "QuickDASH".into(),
                    recorded_at_iso: "2026-12-10T10:15:00Z".into(),
                    score: 52.0,
                },
                PromSummary {
                    prom_kind: "QuickDASH".into(),
                    recorded_at_iso: "2026-12-17T10:15:00Z".into(),
                    score: 34.1,
                },
            ],
            clinician_notes: "Review scapular control & <b>next ceiling</b>.".into(),
        }
    }

    #[test]
    fn test_fhir_r4_bundle_structure_and_codings() {
        let bundle = build_fhir_r4_bundle(&sample_input());
        validate_fhir_bundle(&bundle).expect("generated bundle must pass validator");
        assert_eq!(bundle["resourceType"], "Bundle");
        assert_eq!(bundle["type"], "collection");
        let entries = bundle["entry"].as_array().unwrap();
        for e in entries {
            assert!(e["fullUrl"].as_str().unwrap().starts_with("urn:uuid:"));
        }
        assert!(entries[0]["resource"].get("note").is_none());

        let types: Vec<&str> = entries
            .iter()
            .filter_map(|e| e["resource"]["resourceType"].as_str())
            .collect();
        assert!(types.contains(&"Patient"));
        assert!(types.contains(&"Device"));
        assert!(types.contains(&"DiagnosticReport"));
        assert_eq!(types.iter().filter(|&&t| t == "Observation").count(), 5);

        let first_obs = &entries[2]["resource"];
        assert_eq!(first_obs["code"]["coding"][0]["system"], "http://loinc.org");
        assert_eq!(first_obs["code"]["coding"][0]["code"], "41357-5");
        assert_eq!(
            first_obs["bodySite"]["coding"][0]["system"],
            "http://snomed.info/sct"
        );
        assert_eq!(
            first_obs["valueQuantity"]["system"],
            "http://unitsofmeasure.org"
        );
        assert_eq!(first_obs["valueQuantity"]["code"], "deg");
        let comps = first_obs["component"].as_array().unwrap();
        assert!(comps.iter().any(|c| {
            c["code"]["coding"][0]["code"] == "72514-3" && c["valueQuantity"]["value"] == 3
        }));

        let diag = entries
            .iter()
            .find(|e| e["resource"]["resourceType"] == "DiagnosticReport")
            .unwrap();
        assert_eq!(diag["resource"]["category"][0]["coding"][0]["code"], "PT");
        assert!(diag["resource"]["conclusion"]
            .as_str()
            .unwrap()
            .contains("R²="));
    }

    #[test]
    fn test_fhir_nan_sanitization_and_validator_rejection() {
        let mut input = sample_input();
        input.sessions[0].mean_rom_deg = f64::NAN;
        input.sessions[0].peak_rom_deg = f64::INFINITY;
        input.sessions[0].mean_ldlj = Some(f64::NAN);
        let bundle = build_fhir_r4_bundle(&input);
        validate_fhir_bundle(&bundle).expect("sanitized bundle remains valid");
        let json = serde_json::to_string(&bundle).unwrap();
        assert!(!json.contains("\"value\":null"));

        // Validator catches invalid Patient.note and unresolved reference.
        let mut bad = bundle;
        bad["entry"][0]["resource"]["note"] = json!([{ "text": "invalid" }]);
        bad["entry"][2]["resource"]["subject"]["reference"] = json!("urn:uuid:missing");
        let errs = validate_fhir_bundle(&bad).unwrap_err();
        assert!(errs.iter().any(|e| e.contains("note")));
        assert!(errs.iter().any(|e| e.contains("unresolved reference")));
    }
}
