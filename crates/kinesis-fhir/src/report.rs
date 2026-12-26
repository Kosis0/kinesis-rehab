use std::collections::BTreeMap;
use std::fmt::Write as _;

use kinesis_core::{summarize_progression, MdcStatus, SessionSnapshot};
use kinesis_rx::{is_mcid_improved, MCID_KOOS_JR, MCID_NDI_PCT, MCID_PSFS, MCID_QUICKDASH};

use crate::bundle::sanitize_f64;
use crate::models::{ClinicalReportInput, ClinicalSessionInput, PromSummary};

/// Escapes dynamic strings for safe HTML5 interpolation (prevents XSS).
pub fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn prom_mcid_spec(kind: &str) -> Option<(f64, bool)> {
    match kind.trim().to_ascii_uppercase().as_str() {
        "PSFS" => Some((MCID_PSFS, true)),
        "QUICKDASH" => Some((MCID_QUICKDASH, false)),
        "KOOS-JR" | "KOOS_JR" | "KOOSJR" => Some((MCID_KOOS_JR, true)),
        "NDI" => Some((MCID_NDI_PCT, false)),
        _ => None,
    }
}

/// Renders a 100% self-contained, CSP-hardened, print-ready SOAP clinical HTML5 report with
/// zero external scripts/CSS/fonts and an inline SVG ROM trend chart with ±MDC95 band,
/// peak ROM overlay, Theil-Sen trendline, horizontal gridlines, and accessible tooltips.
pub fn render_soap_html_report(input: &ClinicalReportInput) -> String {
    let mdc95 = sanitize_f64(input.mdc95);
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
    let prog = summarize_progression(&snaps, mdc95);
    let unit_esc = escape_html(&input.ucum_unit);

    let (delta_str, delta_sub, slope_str, slope_sub, badge_label, badge_class) = match &prog {
        Some(p) => {
            let (label, cls) = match p.mdc_status {
                MdcStatus::MeaningfulGain => ("Meaningful Gain (>= MDC95)", "badge-gain"),
                MdcStatus::WithinVariance => ("Within Measurement Variance", "badge-neutral"),
                MdcStatus::MeaningfulDecline => ("Meaningful Decline (Review)", "badge-warn"),
            };
            (
                format!("{:+.1} {}", sanitize_f64(p.delta_rom_deg), unit_esc),
                format!(
                    "{:.1} &rarr; {:.1} {} (&plusmn;{:.1})",
                    sanitize_f64(p.baseline_rom_deg),
                    sanitize_f64(p.latest_rom_deg),
                    unit_esc,
                    mdc95
                ),
                format!(
                    "{:+.1} {}/wk",
                    sanitize_f64(p.rom_slope_deg_per_week),
                    unit_esc
                ),
                format!(
                    "OLS {:+.1} | R&sup2;={:.2}",
                    sanitize_f64(p.ols_slope_deg_per_week),
                    sanitize_f64(p.r_squared)
                ),
                label,
                cls,
            )
        }
        None => (
            "—".into(),
            "Need &ge;2 sessions".into(),
            "—".into(),
            "—".into(),
            "Insufficient Data",
            "badge-neutral",
        ),
    };

    let latest_ldlj = prog
        .as_ref()
        .and_then(|p| p.ldlj_delta)
        .filter(|v| v.is_finite())
        .map_or_else(|| "—".into(), |d| format!("{d:+.2}"));
    let latest_lsi = prog
        .as_ref()
        .and_then(|p| p.latest_lsi_pct)
        .filter(|v| v.is_finite())
        .map_or_else(|| "—".into(), |v| format!("{v:.1}%"));

    let svg_chart = build_svg_rom_chart(input, prog.as_ref());

    let mut session_rows = String::new();
    for s in &input.sessions {
        let comps = if s.compensations.is_empty() {
            "None".to_string()
        } else {
            escape_html(&s.compensations.join(", "))
        };
        let nprs_rpe = match (s.post_nprs, s.post_rpe) {
            (Some(n), Some(r)) => format!("{}/10 / {}", n.min(10), r.min(10)),
            (Some(n), None) => format!("{}/10 / —", n.min(10)),
            (None, Some(r)) => format!("— / {}", r.min(10)),
            (None, None) => "—".into(),
        };
        let _ = writeln!(
            session_rows,
            "<tr><td>{}</td><td>{:.0}</td><td>{:.1} {}</td><td>{:.1} {}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{:.0}%</td><td>{}</td></tr>",
            escape_html(&s.recorded_at_iso),
            sanitize_f64(s.day_index),
            sanitize_f64(s.mean_rom_deg),
            unit_esc,
            sanitize_f64(s.peak_rom_deg),
            unit_esc,
            s.rep_count,
            s.mean_ldlj.filter(|v| v.is_finite()).map_or_else(|| "—".into(), |v| format!("{v:.2}")),
            s.mean_lsi_pct.filter(|v| v.is_finite()).map_or_else(|| "—".into(), |v| format!("{v:.1}%")),
            nprs_rpe,
            sanitize_f64(s.mean_confidence).clamp(0.0, 1.0) * 100.0,
            comps
        );
    }

    let prom_items = build_prom_html(&input.proms);
    let safety_html = build_safety_html(input);
    let notes_html = if input.clinician_notes.trim().is_empty() {
        "None recorded.".to_string()
    } else {
        escape_html(&input.clinician_notes)
    };

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';" />
<title>KINESIS Clinical Summary — {alias}</title>
<style>
  @page {{ size: letter; margin: 14mm; }}
  body {{ font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #1c1917; background: #fafaf9; margin: 0; padding: 24px; line-height: 1.45; }}
  .sheet {{ max-width: 920px; margin: 0 auto; background: #fff; border: 1px solid #d6d3d1; border-radius: 10px; padding: 28px 32px; }}
  header {{ display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f766e; padding-bottom: 14px; margin-bottom: 18px; }}
  h1 {{ font-size: 20px; margin: 0 0 4px 0; }}
  h2 {{ font-size: 14px; margin: 20px 0 8px 0; color: #0f766e; text-transform: uppercase; letter-spacing: 0.04em; break-after: avoid; }}
  .meta {{ font-size: 12px; color: #57534e; }}
  .banner {{ background: #fef3c7; border: 1px solid #f59e0b; color: #78350f; padding: 10px 14px; border-radius: 6px; font-size: 12px; margin-bottom: 16px; break-inside: avoid; }}
  .kpis {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 14px 0; break-inside: avoid; }}
  .kpi {{ border: 1px solid #e7e5e4; border-radius: 8px; padding: 10px 12px; background: #fafaf9; }}
  .kpi-label {{ font-size: 11px; color: #57534e; text-transform: uppercase; }}
  .kpi-val {{ font-size: 18px; font-weight: 700; margin-top: 2px; }}
  .kpi-sub {{ font-size: 11px; color: #78716c; margin-top: 2px; }}
  .badge {{ display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; }}
  .badge-gain {{ background: #d1fae5; color: #065f46; }}
  .badge-neutral {{ background: #e7e5e4; color: #44403c; }}
  .badge-warn {{ background: #fee2e2; color: #991b1b; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 11.5px; margin-top: 8px; break-inside: auto; }}
  tr {{ break-inside: avoid; }}
  th, td {{ border: 1px solid #e7e5e4; padding: 6px 8px; text-align: left; }}
  th {{ background: #f5f5f4; font-weight: 600; }}
  .chart-wrap {{ margin: 12px 0; border: 1px solid #e7e5e4; border-radius: 8px; padding: 12px; background: #fff; break-inside: avoid; }}
  .notes {{ white-space: pre-wrap; font-size: 12.5px; }}
  footer {{ margin-top: 20px; padding-top: 10px; border-top: 1px solid #e7e5e4; font-size: 11px; color: #78716c; }}
  @media print {{ body {{ background: #fff; padding: 0; }} .sheet {{ border: none; padding: 6px; }} }}
</style>
</head>
<body>
<div class="sheet">
  <header>
    <div>
      <h1>KINESIS Home Exercise Progress Summary (SOAP)</h1>
      <div class="meta">Profile: <strong>{alias}</strong> &middot; Protocol: {proto_name} (<code>{proto_id}</code>)</div>
      <div class="meta">LOINC: <code>{loinc}</code> &middot; SNOMED Body Site: <code>{snomed}</code> &middot; MDC95: {mdc:.1} {unit}</div>
    </div>
    <div class="meta" style="text-align:right">Generated<br /><strong>{gen_at}</strong></div>
  </header>

  <div class="banner">
    <strong>Non-Diagnostic Companion Notice:</strong> Measurements derive from on-device markerless monocular vision with rigid-bone IK smoothing. Intended strictly to support clinician-guided exercise tracking — not a standalone diagnostic device.
  </div>

  <h2>S — Subjective (PROMs &amp; Comfort)</h2>
  <ul>{prom_items}</ul>
  {safety_html}

  <h2>O — Objective (Longitudinal Kinematics)</h2>
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">ROM Change</div><div class="kpi-val">{delta_str}</div><div class="kpi-sub">{delta_sub}</div></div>
    <div class="kpi"><div class="kpi-label">Theil-Sen Slope</div><div class="kpi-val">{slope_str}</div><div class="kpi-sub">{slope_sub}</div></div>
    <div class="kpi"><div class="kpi-label">LDLJ Delta</div><div class="kpi-val">{latest_ldlj}</div><div class="kpi-sub">&gt; 0 = smoother</div></div>
    <div class="kpi"><div class="kpi-label">Latest LSI</div><div class="kpi-val">{latest_lsi}</div><div class="kpi-sub">Symmetry %</div></div>
  </div>
  <div class="chart-wrap">{svg_chart}</div>
  <table>
    <thead><tr><th>Date</th><th>Day</th><th>Mean ROM</th><th>Peak ROM</th><th>Reps</th><th>LDLJ</th><th>LSI</th><th>NPRS / RPE</th><th>Confidence</th><th>Compensations</th></tr></thead>
    <tbody>{session_rows}</tbody>
  </table>

  <h2>A — Assessment</h2>
  <p><span class="badge {badge_class}">{badge_label}</span> &nbsp; (LDLJ delta &gt; 0 indicates smoother movement; MDC95 threshold = {mdc:.1} {unit}.)</p>

  <h2>P — Plan &amp; Clinician Notes</h2>
  <p class="notes">{notes}</p>

  <footer>Generated 100% offline by KINESIS v{ver}. Zero raw video, audio, or external network requests.</footer>
</div>
</body>
</html>
"#,
        alias = escape_html(&input.patient_alias),
        proto_name = escape_html(&input.protocol_name),
        proto_id = escape_html(&input.protocol_id),
        loinc = escape_html(&input.loinc),
        snomed = escape_html(&input.snomed_body_site),
        mdc = mdc95,
        unit = unit_esc,
        gen_at = escape_html(&input.generated_at_iso),
        prom_items = prom_items,
        safety_html = safety_html,
        delta_str = delta_str,
        delta_sub = delta_sub,
        slope_str = slope_str,
        slope_sub = slope_sub,
        latest_ldlj = latest_ldlj,
        latest_lsi = latest_lsi,
        svg_chart = svg_chart,
        session_rows = session_rows,
        badge_class = badge_class,
        badge_label = badge_label,
        notes = notes_html,
        ver = env!("CARGO_PKG_VERSION"),
    )
}

fn build_prom_html(proms: &[PromSummary]) -> String {
    if proms.is_empty() {
        return "<li>No PROM questionnaires recorded yet.</li>".to_string();
    }
    let mut grouped: BTreeMap<String, Vec<&PromSummary>> = BTreeMap::new();
    for p in proms {
        grouped
            .entry(p.prom_kind.trim().to_ascii_uppercase())
            .or_default()
            .push(p);
    }
    let mut out = String::new();
    for p in proms {
        let _ = writeln!(
            out,
            "<li><strong>{}</strong> ({}): {:.1}</li>",
            escape_html(&p.prom_kind),
            escape_html(&p.recorded_at_iso),
            sanitize_f64(p.score)
        );
    }
    for (norm_kind, mut items) in grouped {
        if items.len() < 2 {
            continue;
        }
        items.sort_by(|a, b| a.recorded_at_iso.cmp(&b.recorded_at_iso));
        if let Some((mcid, higher_is_better)) = prom_mcid_spec(&norm_kind) {
            let base = sanitize_f64(items[0].score);
            let latest = sanitize_f64(items[items.len() - 1].score);
            let delta = latest - base;
            let met = is_mcid_improved(base, latest, mcid, higher_is_better);
            let (badge, cls) = if met {
                ("MCID Met", "badge-gain")
            } else {
                ("Below MCID", "badge-neutral")
            };
            let _ = writeln!(
                out,
                "<li><em>{} change:</em> {:.1} &rarr; {:.1} ({:+.1}, MCID {:.1}) <span class=\"badge {}\">{}</span></li>",
                escape_html(&norm_kind),
                base,
                latest,
                delta,
                mcid,
                cls,
                badge
            );
        }
    }
    out
}

fn build_safety_html(input: &ClinicalReportInput) -> String {
    if input.safety_events.is_empty() {
        return "<p class=\"meta\">No strain-guardian pause events recorded.</p>".to_string();
    }
    let mut out = format!(
        "<p class=\"meta\">{} safety/comfort event(s) logged.</p>\n<table><thead><tr><th>Session</th><th>Time (ms)</th><th>Event</th><th>NPRS</th><th>Action</th></tr></thead><tbody>",
        input.safety_events.len()
    );
    for ev in &input.safety_events {
        let nprs = ev
            .user_nprs
            .map_or_else(|| "—".into(), |n| format!("{}/10", n.min(10)));
        let _ = writeln!(
            out,
            "<tr><td>{}</td><td>{:.0}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
            escape_html(&ev.session_id),
            sanitize_f64(ev.ts_ms),
            escape_html(&ev.event_type),
            nprs,
            escape_html(&ev.action_taken)
        );
    }
    out.push_str("</tbody></table>");
    out
}

fn build_svg_rom_chart(
    input: &ClinicalReportInput,
    prog: Option<&kinesis_core::ProgressionSummary>,
) -> String {
    let w = 680.0;
    let h = 215.0;
    let pad_l = 48.0;
    let pad_r = 22.0;
    let pad_t = 22.0;
    let pad_b = 46.0;
    let plot_w = w - pad_l - pad_r;
    let plot_h = h - pad_t - pad_b;

    if input.sessions.is_empty() {
        return format!(
            r##"<svg viewBox="0 0 {w} {h}" width="100%" role="img" aria-label="No sessions recorded"><text x="340" y="105" text-anchor="middle" fill="#78716c" font-size="13">No session data available yet</text></svg>"##
        );
    }

    let mut sorted: Vec<&ClinicalSessionInput> = input.sessions.iter().collect();
    sorted.sort_by(|a, b| sanitize_f64(a.day_index).total_cmp(&sanitize_f64(b.day_index)));

    let mdc95 = sanitize_f64(input.mdc95);
    let baseline = prog
        .map(|p| sanitize_f64(p.baseline_rom_deg))
        .unwrap_or_else(|| sanitize_f64(sorted[0].mean_rom_deg));
    let min_day = sanitize_f64(sorted[0].day_index);
    let max_day = sanitize_f64(sorted[sorted.len() - 1].day_index);
    let day_span = (max_day - min_day).max(1.0);

    let mut min_y = baseline - mdc95;
    let mut max_y = baseline + mdc95;
    for s in &sorted {
        let m = sanitize_f64(s.mean_rom_deg);
        let pk = sanitize_f64(s.peak_rom_deg);
        min_y = min_y.min(m).min(pk);
        max_y = max_y.max(m).max(pk);
    }
    min_y -= 5.0;
    max_y += 5.0;
    let y_span = (max_y - min_y).max(1.0);

    let map_x = |d: f64| {
        if sorted.len() == 1 {
            pad_l + plot_w * 0.5
        } else {
            pad_l + ((d - min_day) / day_span) * plot_w
        }
    };
    let map_y = |v: f64| pad_t + plot_h - ((v - min_y) / y_span) * plot_h;

    let band_top = map_y(baseline + mdc95);
    let band_bot = map_y(baseline - mdc95);
    let band_h = (band_bot - band_top).max(1.0);

    let mut grid = String::new();
    for step in 0..=2 {
        let frac = step as f64 * 0.5;
        let val = min_y + frac * y_span;
        let gy = map_y(val);
        let _ = write!(
            grid,
            r##"<line x1="{pad_l}" y1="{gy:.1}" x2="{x_end}" y2="{gy:.1}" stroke="#f5f5f4" stroke-width="1" /><text x="{lbl_x}" y="{ty:.1}" font-size="10" fill="#57534e" text-anchor="end">{val:.0}</text>"##,
            x_end = pad_l + plot_w,
            lbl_x = pad_l - 6.0,
            ty = gy + 3.0
        );
    }

    let mut mean_poly = String::new();
    let mut peak_poly = String::new();
    let mut dots = String::new();
    let unit_esc = escape_html(&input.ucum_unit);
    for s in &sorted {
        let d = sanitize_f64(s.day_index);
        let m = sanitize_f64(s.mean_rom_deg);
        let pk = sanitize_f64(s.peak_rom_deg);
        let x = map_x(d);
        let ym = map_y(m);
        let yp = map_y(pk);
        let _ = write!(mean_poly, "{x:.1},{ym:.1} ");
        let _ = write!(peak_poly, "{x:.1},{yp:.1} ");
        let title = escape_html(&format!(
            "Day {:.0} ({}): mean {:.1} {}, peak {:.1} {}",
            d, s.recorded_at_iso, m, input.ucum_unit, pk, input.ucum_unit
        ));
        let _ = write!(
            dots,
            r##"<circle cx="{x:.1}" cy="{ym:.1}" r="4.5" fill="#0f766e" stroke="#fff" stroke-width="1.5"><title>{title}</title></circle>"##
        );
    }

    let trend_line = if sorted.len() >= 2 {
        prog.map(|p| {
            let slope_per_day = sanitize_f64(p.rom_slope_deg_per_week) / 7.0;
            let mut intercepts: Vec<f64> = sorted
                .iter()
                .map(|s| sanitize_f64(s.mean_rom_deg) - slope_per_day * sanitize_f64(s.day_index))
                .collect();
            intercepts.sort_by(|a, b| a.total_cmp(b));
            let mid = intercepts.len() / 2;
            let intercept = if intercepts.len() % 2 == 1 {
                intercepts[mid]
            } else {
                0.5 * (intercepts[mid - 1] + intercepts[mid])
            };
            let y0 = intercept + slope_per_day * min_day;
            let y1 = intercept + slope_per_day * max_day;
            format!(
                r##"<line x1="{x0:.1}" y1="{py0:.1}" x2="{x1:.1}" y2="{py1:.1}" clip-path="url(#rom-plot-clip)" stroke="#d97706" stroke-width="1.6" stroke-dasharray="5,4" />"##,
                x0 = map_x(min_day),
                py0 = map_y(y0),
                x1 = map_x(max_day),
                py1 = map_y(y1)
            )
        })
        .unwrap_or_default()
    } else {
        String::new()
    };

    let polylines = if sorted.len() >= 2 {
        format!(
            r##"<polyline fill="none" stroke="#99f6e4" stroke-width="1.8" stroke-dasharray="4,3" points="{peak_poly}" />
  <polyline fill="none" stroke="#0f766e" stroke-width="2.5" points="{mean_poly}" />"##
        )
    } else {
        String::new()
    };

    format!(
        r##"<svg viewBox="0 0 {w} {h}" width="100%" role="img" aria-label="ROM progression chart with MDC95 band">
  <defs><clipPath id="rom-plot-clip"><rect x="{pad_l}" y="{pad_t}" width="{plot_w}" height="{plot_h}" /></clipPath></defs>
  <rect x="{pad_l}" y="{band_top:.1}" width="{plot_w}" height="{band_h:.1}" fill="#ccfbf1" opacity="0.55" />
  {grid}
  <line x1="{pad_l}" y1="{pad_t}" x2="{pad_l}" y2="{y_end}" stroke="#a8a29e" stroke-width="1" />
  <line x1="{pad_l}" y1="{y_end}" x2="{x_end}" y2="{y_end}" stroke="#a8a29e" stroke-width="1" />
  {polylines}
  {trend_line}
  {dots}
  <text x="{mid_x:.1}" y="{x_lbl_y}" font-size="10" fill="#57534e" text-anchor="middle">Baseline &plusmn; MDC95 ({mdc95:.1} {unit_esc}) shaded &middot; Days {min_day:.0}&ndash;{max_day:.0}</text>
  <g font-size="9.5" fill="#57534e">
    <line x1="{leg_x}" y1="{leg_y}" x2="{leg_x1}" y2="{leg_y}" stroke="#0f766e" stroke-width="2.5" /><text x="{leg_t1}" y="{leg_ty}">Mean ROM</text>
    <line x1="{leg_x2}" y1="{leg_y}" x2="{leg_x3}" y2="{leg_y}" stroke="#99f6e4" stroke-width="2" stroke-dasharray="4,3" /><text x="{leg_t2}" y="{leg_ty}">Peak ROM</text>
    <line x1="{leg_x4}" y1="{leg_y}" x2="{leg_x5}" y2="{leg_y}" stroke="#d97706" stroke-width="1.6" stroke-dasharray="5,4" /><text x="{leg_t3}" y="{leg_ty}">Theil-Sen Trend</text>
  </g>
</svg>"##,
        y_end = pad_t + plot_h,
        x_end = pad_l + plot_w,
        mid_x = pad_l + plot_w * 0.5,
        x_lbl_y = h - 22.0,
        leg_x = pad_l,
        leg_x1 = pad_l + 18.0,
        leg_t1 = pad_l + 23.0,
        leg_x2 = pad_l + 96.0,
        leg_x3 = pad_l + 114.0,
        leg_t2 = pad_l + 119.0,
        leg_x4 = pad_l + 190.0,
        leg_x5 = pad_l + 208.0,
        leg_t3 = pad_l + 213.0,
        leg_y = h - 8.0,
        leg_ty = h - 5.0,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bundle::tests::sample_input;

    #[test]
    fn test_soap_html_is_self_contained_and_escapes_xss() {
        let html = render_soap_html_report(&sample_input());
        assert!(!html.contains("<script"));
        assert!(!html.contains("href=\"http"));
        assert!(!html.contains("src=\"http"));
        assert!(html.contains("Content-Security-Policy"));
        assert!(html.contains("@page"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("&lt;b&gt;next ceiling&lt;/b&gt;"));
        assert!(html.contains("resumed_after_&lt;rest&gt;"));
        assert!(html.contains("MCID Met"));
        assert!(html.contains("Theil-Sen Slope"));
        assert!(html.contains("<svg "));
        assert!(html.contains("<title>Day 0"));
        assert!(html.contains("MDC95"));
        assert!(html.contains("Non-Diagnostic Companion Notice"));
    }

    #[test]
    fn test_soap_html_handles_single_session_and_nan() {
        let mut input = sample_input();
        input.sessions.truncate(1);
        input.sessions[0].mean_rom_deg = f64::NAN;
        input.clinician_notes.clear();
        let html = render_soap_html_report(&input);
        assert!(!html.contains("NaN"));
        assert!(html.contains("None recorded."));
        assert!(html.contains("<svg "));
    }
}
