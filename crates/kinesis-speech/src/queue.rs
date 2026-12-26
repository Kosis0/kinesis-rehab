use std::collections::HashMap;

use crate::types::{CuePriority, SpeechCueRequest};

/// Decision returned by [`CueSpeechQueue::enqueue`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CueAction {
    /// Start speaking immediately (no active utterance was playing).
    Speak(SpeechCueRequest),
    /// Interrupt the currently active utterance and speak immediately.
    Preempt(SpeechCueRequest),
    /// Accepted into the pending queue behind a higher-priority active cue.
    Queued,
    /// Rejected due to per-code cooldown, empty text, or full higher-priority queue.
    Dropped,
}

#[derive(Debug, Clone)]
struct QueuedCue {
    req: SpeechCueRequest,
    seq: u64,
}

/// 4-level priority TTS cue queue with immediate preemption, per-code cooldowns,
/// and bounded pending depth (`2`).
#[derive(Debug, Clone)]
pub struct CueSpeechQueue {
    max_pending: usize,
    active: Option<SpeechCueRequest>,
    pending: Vec<QueuedCue>,
    last_enqueued_ms: HashMap<String, f64>,
    next_seq: u64,
}

impl Default for CueSpeechQueue {
    fn default() -> Self {
        Self::new(2)
    }
}

impl CueSpeechQueue {
    /// Creates a cue queue holding at most `max_pending` waiting cues.
    #[must_use]
    pub fn new(max_pending: usize) -> Self {
        Self {
            max_pending,
            active: None,
            pending: Vec::with_capacity(max_pending),
            last_enqueued_ms: HashMap::new(),
            next_seq: 0,
        }
    }

    /// Default per-code cooldown duration in milliseconds for `priority`.
    #[must_use]
    pub const fn cooldown_ms(priority: CuePriority) -> f64 {
        match priority {
            CuePriority::Info => 2000.0,
            CuePriority::FormCorrection => 3500.0,
            CuePriority::FatigueWarning => 4000.0,
            CuePriority::SafetyPause => 0.0,
        }
    }

    /// Currently active (speaking) cue, if any.
    #[must_use]
    pub fn active(&self) -> Option<&SpeechCueRequest> {
        self.active.as_ref()
    }

    /// Number of cues currently waiting in the pending queue.
    #[must_use]
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }

    /// Enqueues a cue at `now_ms`, returning the immediate action to take.
    pub fn enqueue(&mut self, req: SpeechCueRequest, now_ms: f64) -> CueAction {
        if req.text.trim().is_empty() {
            return CueAction::Dropped;
        }

        let cooldown = Self::cooldown_ms(req.priority);
        if cooldown > 0.0 && !req.code.is_empty() {
            if let Some(&prev_ts) = self.last_enqueued_ms.get(&req.code) {
                if now_ms >= prev_ts && (now_ms - prev_ts) < cooldown {
                    return CueAction::Dropped;
                }
            }
        }

        if let Some(current) = &self.active {
            let should_preempt = req.priority > current.priority
                || (req.interrupt && req.priority >= current.priority);
            if should_preempt {
                self.record_code(&req.code, now_ms);
                self.active = Some(req.clone());
                return CueAction::Preempt(req);
            }

            if self.max_pending == 0 {
                return CueAction::Dropped;
            }

            if self.pending.len() >= self.max_pending {
                // Find the lowest-priority, oldest entry.
                let victim_idx = self
                    .pending
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, q)| (q.req.priority, q.seq))
                    .map(|(i, _)| i);
                if let Some(idx) = victim_idx {
                    if self.pending[idx].req.priority > req.priority {
                        return CueAction::Dropped;
                    }
                    self.pending.remove(idx);
                }
            }

            self.record_code(&req.code, now_ms);
            let seq = self.next_seq;
            self.next_seq = self.next_seq.wrapping_add(1);
            self.pending.push(QueuedCue { req, seq });
            CueAction::Queued
        } else {
            self.record_code(&req.code, now_ms);
            self.active = Some(req.clone());
            CueAction::Speak(req)
        }
    }

    /// Marks the active utterance as finished and promotes the highest-priority
    /// (oldest on tie) pending cue, if any.
    pub fn on_finished(&mut self) -> Option<SpeechCueRequest> {
        self.active = None;
        let next_idx = self
            .pending
            .iter()
            .enumerate()
            .max_by(|(_, a), (_, b)| {
                a.req
                    .priority
                    .cmp(&b.req.priority)
                    .then_with(|| b.seq.cmp(&a.seq))
            })
            .map(|(i, _)| i)?;
        let next = self.pending.remove(next_idx).req;
        self.active = Some(next.clone());
        Some(next)
    }

    /// Clears both active and pending cues (cooldown history is preserved).
    pub fn clear(&mut self) {
        self.active = None;
        self.pending.clear();
    }

    fn record_code(&mut self, code: &str, now_ms: f64) {
        if self.last_enqueued_ms.len() >= 128 {
            self.last_enqueued_ms
                .retain(|_, &mut ts| now_ms >= ts && (now_ms - ts) < 60_000.0);
        }
        if !code.is_empty() && self.last_enqueued_ms.len() < 128 {
            self.last_enqueued_ms.insert(code.to_string(), now_ms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(code: &str, priority: CuePriority, interrupt: bool) -> SpeechCueRequest {
        SpeechCueRequest {
            code: code.to_string(),
            text: format!("Say {code}"),
            priority,
            interrupt,
        }
    }

    #[test]
    fn preempts_higher_priority_and_interrupt_equal_priority() {
        let mut q = CueSpeechQueue::default();
        assert!(matches!(
            q.enqueue(cue("rep_1", CuePriority::Info, false), 0.0),
            CueAction::Speak(_)
        ));
        // Equal priority without interrupt queues.
        assert_eq!(
            q.enqueue(cue("rep_2", CuePriority::Info, false), 100.0),
            CueAction::Queued
        );
        // Equal priority with interrupt preempts.
        assert!(matches!(
            q.enqueue(cue("rep_3", CuePriority::Info, true), 200.0),
            CueAction::Preempt(_)
        ));
        assert_eq!(q.active().unwrap().code, "rep_3");

        // Higher priority preempts without explicit interrupt flag.
        assert!(matches!(
            q.enqueue(cue("pause", CuePriority::SafetyPause, false), 300.0),
            CueAction::Preempt(_)
        ));
        assert_eq!(q.active().unwrap().code, "pause");

        // Lower priority with interrupt must NOT preempt higher active cue.
        assert_eq!(
            q.enqueue(cue("form", CuePriority::FormCorrection, true), 350.0),
            CueAction::Queued
        );
        assert_eq!(q.active().unwrap().code, "pause");
    }

    #[test]
    fn enforces_cooldowns_and_zero_cooldown_for_safety() {
        let mut q = CueSpeechQueue::default();
        assert!(matches!(
            q.enqueue(cue("info_a", CuePriority::Info, false), 1000.0),
            CueAction::Speak(_)
        ));
        assert_eq!(
            q.enqueue(cue("info_a", CuePriority::Info, false), 2999.0),
            CueAction::Dropped
        );
        assert_eq!(
            q.enqueue(cue("info_a", CuePriority::Info, false), 3000.0),
            CueAction::Queued
        );

        assert!(matches!(
            q.enqueue(cue("stop", CuePriority::SafetyPause, false), 3100.0),
            CueAction::Preempt(_)
        ));
        assert!(matches!(
            q.enqueue(cue("stop", CuePriority::SafetyPause, true), 3101.0),
            CueAction::Preempt(_)
        ));
    }

    #[test]
    fn evicts_lowest_priority_oldest_at_max_depth_two_and_drains_by_priority() {
        let mut q = CueSpeechQueue::default();
        let _ = q.enqueue(cue("active_hi", CuePriority::FatigueWarning, false), 0.0);
        assert_eq!(
            q.enqueue(cue("i1", CuePriority::Info, false), 10.0),
            CueAction::Queued
        );
        assert_eq!(
            q.enqueue(cue("f1", CuePriority::FormCorrection, false), 20.0),
            CueAction::Queued
        );
        assert_eq!(q.pending_len(), 2);

        // Adding another FormCorrection evicts `i1` (lowest priority).
        assert_eq!(
            q.enqueue(cue("f2", CuePriority::FormCorrection, false), 30.0),
            CueAction::Queued
        );
        assert_eq!(q.pending_len(), 2);

        // Adding lower-priority Info when two FormCorrections wait is dropped.
        assert_eq!(
            q.enqueue(cue("i2", CuePriority::Info, false), 40.0),
            CueAction::Dropped
        );

        assert_eq!(q.on_finished().unwrap().code, "f1");
        assert_eq!(q.on_finished().unwrap().code, "f2");
        assert!(q.on_finished().is_none());
    }
}
