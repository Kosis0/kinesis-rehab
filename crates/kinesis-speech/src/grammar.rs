use std::collections::{HashMap, HashSet};

use crate::types::{VoiceCommand, VoiceCommandEvent, VoiceCommandSource};

const SENTENCEPIECE_SPACE: char = '\u{2581}';

/// Matched clinical command candidate prior to confidence/cooldown routing.
#[derive(Debug, Clone, PartialEq)]
pub struct CommandMatch {
    pub command: VoiceCommand,
    pub raw_phrase: String,
    pub confidence: f32,
}

/// Normalizes a raw spotted phrase or user string into lowercase single-spaced ASCII tokens.
#[must_use]
pub fn normalize_phrase(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        let mapped = if ch == SENTENCEPIECE_SPACE || ch == '_' || ch == '-' {
            ' '
        } else if ch.is_ascii_alphanumeric() {
            ch.to_ascii_lowercase()
        } else if ch.is_whitespace() {
            ' '
        } else {
            continue;
        };

        if mapped == ' ' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(mapped);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

/// Maps a raw phrase or alias to its canonical [`VoiceCommand`].
#[must_use]
pub fn match_clinical_phrase(raw: &str) -> Option<VoiceCommand> {
    let normalized = normalize_phrase(raw);
    match normalized.as_str() {
        "stop" | "stop now" | "halt" => Some(VoiceCommand::Stop),
        "pause" | "hold on" | "wait" => Some(VoiceCommand::Pause),
        "i feel pain" | "pain" | "that hurts" | "hurts" | "ow" | "ouch" => Some(VoiceCommand::Pain),
        "start" | "begin" | "go" => Some(VoiceCommand::Start),
        "next" | "skip" => Some(VoiceCommand::Next),
        "repeat" | "again" => Some(VoiceCommand::Repeat),
        "calibrate" => Some(VoiceCommand::Calibrate),
        "resume" | "continue" => Some(VoiceCommand::Resume),
        "reset" | "restart" => Some(VoiceCommand::Reset),
        _ => None,
    }
}

/// Filters, thresholds, and debounces spotted phrases into [`VoiceCommandEvent`]s.
#[derive(Debug, Clone)]
pub struct CommandRouter {
    normal_cooldown_ms: f64,
    safety_cooldown_ms: f64,
    normal_confidence_threshold: f32,
    safety_confidence_threshold: f32,
    last_emitted_ms: HashMap<VoiceCommand, f64>,
}

impl Default for CommandRouter {
    fn default() -> Self {
        Self::new(1500.0, 400.0, 0.55, 0.45)
    }
}

impl CommandRouter {
    #[must_use]
    pub fn new(
        normal_cooldown_ms: f64,
        safety_cooldown_ms: f64,
        normal_confidence_threshold: f32,
        safety_confidence_threshold: f32,
    ) -> Self {
        Self {
            normal_cooldown_ms: normal_cooldown_ms.max(0.0),
            safety_cooldown_ms: safety_cooldown_ms.max(0.0),
            normal_confidence_threshold: normal_confidence_threshold.clamp(0.0, 1.0),
            safety_confidence_threshold: safety_confidence_threshold.clamp(0.0, 1.0),
            last_emitted_ms: HashMap::new(),
        }
    }

    /// Attempts to route a spotted phrase from KWS into a [`VoiceCommandEvent`].
    pub fn accept(
        &mut self,
        raw_phrase: &str,
        confidence: f32,
        latency_ms: f64,
        ts_ms: f64,
    ) -> Option<VoiceCommandEvent> {
        let confidence = if confidence.is_finite() {
            confidence.clamp(0.0, 1.0)
        } else {
            return None;
        };
        let command = match_clinical_phrase(raw_phrase)?;
        let min_conf = if command.is_safety_critical() {
            self.safety_confidence_threshold
        } else {
            self.normal_confidence_threshold
        };
        if confidence < min_conf {
            return None;
        }

        let cooldown = if command.is_safety_critical() {
            self.safety_cooldown_ms
        } else {
            self.normal_cooldown_ms
        };
        if let Some(&prev_ts) = self.last_emitted_ms.get(&command) {
            if ts_ms >= prev_ts && (ts_ms - prev_ts) < cooldown {
                return None;
            }
        }

        self.last_emitted_ms.insert(command, ts_ms);
        Some(VoiceCommandEvent {
            command,
            raw_phrase: normalize_phrase(raw_phrase),
            confidence,
            latency_ms: if latency_ms.is_finite() {
                latency_ms.max(0.0)
            } else {
                0.0
            },
            source: VoiceCommandSource::Kws,
            ts_ms,
        })
    }

    /// Clears cooldown history.
    pub fn reset(&mut self) {
        self.last_emitted_ms.clear();
    }
}

/// Canonical `(phrase, boosting_score, trigger_threshold)` entries for `sherpa-onnx` KWS.
/// Safety-critical phrases receive slightly higher boosting scores and slightly lower thresholds.
const CLINICAL_KEYWORDS: &[(&str, f32, f32)] = &[
    ("STOP", 2.0, 0.25),
    ("STOP NOW", 2.0, 0.25),
    ("I FEEL PAIN", 2.2, 0.25),
    ("THAT HURTS", 2.0, 0.25),
    ("PAIN", 1.8, 0.30),
    ("PAUSE", 1.5, 0.35),
    ("HOLD ON", 1.5, 0.35),
    ("START", 1.5, 0.35),
    ("NEXT", 1.5, 0.35),
    ("REPEAT", 1.5, 0.35),
    ("CALIBRATE", 1.6, 0.35),
    ("RESUME", 1.5, 0.35),
    ("RESET", 1.5, 0.35),
];

/// Parses the token vocabulary column from a `sherpa-onnx` `tokens.txt` file.
#[must_use]
pub fn parse_tokens_vocab(tokens_txt: &str) -> HashSet<String> {
    let mut vocab = HashSet::new();
    for line in tokens_txt.lines() {
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            continue;
        }
        // Lines look like `<token> <id>`. Note `▁ 20` starts with U+2581 followed by space.
        if let Some((tok, _id)) = trimmed.rsplit_once(char::is_whitespace) {
            if !tok.is_empty() {
                vocab.insert(tok.to_string());
            }
        }
    }
    vocab
}

/// Greedily encodes a single uppercase ASCII word with leading `▁` using tokens present in `vocab`.
fn encode_word_bpe(word: &str, vocab: &HashSet<String>) -> Option<Vec<String>> {
    let prefixed = format!("{SENTENCEPIECE_SPACE}{word}");
    let chars: Vec<char> = prefixed.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let mut matched: Option<usize> = None;
        for end in (i + 1..=chars.len()).rev() {
            let candidate: String = chars[i..end].iter().collect();
            if vocab.contains(&candidate) {
                matched = Some(end);
                tokens.push(candidate);
                break;
            }
        }
        i = matched?;
    }
    Some(tokens)
}

/// Generates a `sherpa-onnx` Zipformer KWS `keywords.txt` using real BPE tokens from `tokens_txt`.
///
/// Format per line follows `sherpa-onnx` keyword spotter syntax:
/// `<tok1> <tok2> ... :boost #threshold @RAW_PHRASE`
/// Every emitted BPE token is guaranteed to exist in `tokens_txt`.
#[must_use]
pub fn generate_clinical_keywords_txt(tokens_txt: &str) -> String {
    let vocab = parse_tokens_vocab(tokens_txt);
    let mut lines = Vec::with_capacity(CLINICAL_KEYWORDS.len());

    for &(phrase, boost, threshold) in CLINICAL_KEYWORDS {
        let mut all_tokens = Vec::new();
        let mut ok = true;
        for word in phrase.split_whitespace() {
            let upper = word.to_ascii_uppercase();
            if let Some(wtoks) = encode_word_bpe(&upper, &vocab) {
                all_tokens.extend(wtoks);
            } else {
                ok = false;
                break;
            }
        }
        if ok && !all_tokens.is_empty() {
            lines.push(format!(
                "{} :{boost:.2} #{threshold:.2} @{phrase}",
                all_tokens.join(" ")
            ));
        }
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_matches_aliases() {
        assert_eq!(normalize_phrase("  ▁I  FEEL---PAIN!  "), "i feel pain");
        assert_eq!(match_clinical_phrase("STOP NOW"), Some(VoiceCommand::Stop));
        assert_eq!(match_clinical_phrase("halt"), Some(VoiceCommand::Stop));
        assert_eq!(match_clinical_phrase("hold on"), Some(VoiceCommand::Pause));
        assert_eq!(match_clinical_phrase("wait"), Some(VoiceCommand::Pause));
        assert_eq!(
            match_clinical_phrase("I feel pain"),
            Some(VoiceCommand::Pain)
        );
        assert_eq!(
            match_clinical_phrase("that hurts!"),
            Some(VoiceCommand::Pain)
        );
        assert_eq!(match_clinical_phrase("ouch"), Some(VoiceCommand::Pain));
        assert_eq!(match_clinical_phrase("ow"), Some(VoiceCommand::Pain));
        assert_eq!(match_clinical_phrase("begin"), Some(VoiceCommand::Start));
        assert_eq!(match_clinical_phrase("skip"), Some(VoiceCommand::Next));
        assert_eq!(match_clinical_phrase("again"), Some(VoiceCommand::Repeat));
        assert_eq!(
            match_clinical_phrase("calibrate"),
            Some(VoiceCommand::Calibrate)
        );
        assert_eq!(
            match_clinical_phrase("continue"),
            Some(VoiceCommand::Resume)
        );
        assert_eq!(match_clinical_phrase("restart"), Some(VoiceCommand::Reset));
        assert_eq!(match_clinical_phrase("hello world"), None);
    }

    #[test]
    fn router_enforces_thresholds_and_cooldowns() {
        let mut router = CommandRouter::default();

        // Normal command needs >= 0.55.
        assert!(router.accept("pause", 0.50, 12.0, 1000.0).is_none());
        let ev = router.accept("pause", 0.60, 12.0, 1000.0).unwrap();
        assert_eq!(ev.command, VoiceCommand::Pause);
        assert_eq!(ev.source, VoiceCommandSource::Kws);

        // Cooldown 1500 ms blocks same command, allows different command.
        assert!(router.accept("hold on", 0.90, 10.0, 2400.0).is_none());
        assert!(router.accept("next", 0.90, 10.0, 2400.0).is_some());
        assert!(router.accept("pause", 0.90, 10.0, 2500.0).is_some());

        // Safety-critical allows >= 0.45 and 400 ms cooldown.
        assert!(router.accept("stop", 0.44, 5.0, 3000.0).is_none());
        assert!(router.accept("stop", 0.45, 5.0, 3000.0).is_some());
        assert!(router.accept("stop", 0.95, 5.0, 3399.0).is_none());
        assert!(router.accept("stop", 0.95, 5.0, 3400.0).is_some());
    }

    fn assert_keywords_valid_for_tokens(tokens_txt: &str, require_all: bool) {
        let vocab = parse_tokens_vocab(tokens_txt);
        let kw = generate_clinical_keywords_txt(tokens_txt);
        let lines: Vec<&str> = kw.lines().collect();
        if require_all {
            assert_eq!(
                lines.len(),
                CLINICAL_KEYWORDS.len(),
                "every clinical keyword must encode with provided tokens.txt"
            );
        } else {
            assert!(!lines.is_empty());
        }

        for line in &lines {
            let (before_at, _label) = line.split_once(" @").expect("contains @label");
            let parts: Vec<&str> = before_at.split_whitespace().collect();
            let bpe_tokens: Vec<&str> = parts
                .into_iter()
                .take_while(|p| !p.starts_with(':') && !p.starts_with('#'))
                .collect();
            assert!(!bpe_tokens.is_empty());
            for tok in bpe_tokens {
                assert!(
                    vocab.contains(tok),
                    "token {tok:?} in line {line:?} missing from tokens.txt"
                );
            }
        }
    }

    #[test]
    fn generates_valid_keywords_from_synthetic_tokens_vocab() {
        let mut tokens = String::from("<blk> 0\n▁ 1\n▁ST 2\n▁I 3\n▁FEEL 4\nAIN 5\n▁PA 6\n");
        for (i, ch) in ('A'..='Z').enumerate() {
            tokens.push_str(&format!("{ch} {}\n", 10 + i));
        }
        assert_keywords_valid_for_tokens(&tokens, true);
        let kw = generate_clinical_keywords_txt(&tokens);
        assert!(kw.contains("▁ST O P :2.00 #0.25 @STOP"));
        assert!(kw.contains("▁I ▁FEEL ▁PA I N :2.20 #0.25 @I FEEL PAIN"));
        assert!(kw.contains(":1.50 #0.35 @PAUSE"));
    }

    #[test]
    fn generates_valid_keywords_against_bundled_tokens_txt_when_present() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/tokens.txt");
        if let Ok(tokens_txt) = std::fs::read_to_string(&path) {
            let vocab = parse_tokens_vocab(&tokens_txt);
            assert_eq!(vocab.len(), 500);
            assert_keywords_valid_for_tokens(&tokens_txt, true);
            let kw = generate_clinical_keywords_txt(&tokens_txt);
            assert!(kw.contains(":2.00 #0.25 @STOP"));
            assert!(kw.contains(":2.20 #0.25 @I FEEL PAIN"));
            assert!(kw.contains(":1.50 #0.35 @PAUSE"));
        }
    }
}
