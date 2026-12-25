//! HL7 FHIR R4 Bundle generator (`LOINC`, `SNOMED CT`, `UCUM`), structural validator,
//! and self-contained, CSP-hardened, XSS-safe, print-ready SOAP clinical HTML report renderer.

pub mod bundle;
pub mod models;
pub mod report;

pub use bundle::{build_fhir_r4_bundle, validate_fhir_bundle};
pub use models::{ClinicalReportInput, ClinicalSessionInput, PromSummary, SafetyEventSummary};
pub use report::{escape_html, render_soap_html_report};
