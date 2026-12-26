use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::audio_input::list_input_devices;
#[cfg(feature = "native-audio")]
use crate::audio_input::AudioCaptureHandle;
use crate::echo::EchoSuppressor;
use crate::error::SpeechError;
use crate::grammar::{match_clinical_phrase, CommandRouter};
use crate::kws::{KeywordSpotter, NullSpotter};
use crate::models::verify_speech_models;
use crate::queue::{CueAction, CueSpeechQueue};
use crate::resampler::{FrameChunker, Resampler16k};
use crate::tts_engine::{default_speaker, TtsSpeaker};
#[cfg(any(test, not(feature = "native-audio")))]
use crate::types::SpeechBackendKind;
use crate::types::{
    SpeechConfig, SpeechCueRequest, SpeechDeviceInfo, SpeechLifecycleState, SpeechModelCheck,
    SpeechStatus, VoiceCommand, VoiceCommandEvent, VoiceCommandSource,
};
use crate::vad::{EnergyVad, VadEngine};

/// Minimum interval between routine status emissions (`<= 15 Hz`) during live capture.
const STATUS_THROTTLE_MS: f64 = 1000.0 / 15.0;
/// Grace period after invoking OS TTS before trusting `is_speaking() == Some(false)`.
const TTS_START_GRACE_MS: f64 = 250.0;

/// Observer receiving dispatched commands and throttled status updates.
///
/// Callbacks are always invoked outside internal pipeline locks so observers may
/// safely inspect status or emit IPC events without risking lock-order inversion.
pub trait SpeechObserver: Send + Sync {
    fn on_command(&self, event: VoiceCommandEvent);
    fn on_status(&self, status: SpeechStatus);
}

/// No-op observer used by default when no listener is attached.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopObserver;

impl SpeechObserver for NoopObserver {
    fn on_command(&self, _event: VoiceCommandEvent) {}
    fn on_status(&self, _status: SpeechStatus) {}
}

struct AudioPipeline {
    resampler: Option<Resampler16k>,
    chunker: FrameChunker,
    scratch_16k: Vec<f32>,
    vad: Box<dyn VadEngine>,
    spotter: Box<dyn KeywordSpotter>,
    router: CommandRouter,
    last_status_emit_ms: f64,
    last_emitted_vad: bool,
    last_emitted_echo: bool,
    last_emitted_state: SpeechLifecycleState,
}

struct TtsState {
    speaker: Box<dyn TtsSpeaker>,
    queue: CueSpeechQueue,
    echo: EchoSuppressor,
    started_at_ms: Option<f64>,
    deadline_ms: Option<f64>,
    shutdown: bool,
}

/// Lock-free single-producer single-consumer sample ring buffer so the OS real-time
/// `cpal` audio callback never blocks on mutexes, allocates memory, or emits IPC.
#[cfg(feature = "native-audio")]
struct SpscRing {
    buf: Box<[std::cell::UnsafeCell<f32>]>,
    cap: usize,
    head: AtomicUsize,
    tail: AtomicUsize,
}

#[cfg(feature = "native-audio")]
// Safety: strictly single producer (`cpal` callback) and single consumer (DSP thread).
unsafe impl Sync for SpscRing {}
#[cfg(feature = "native-audio")]
unsafe impl Send for SpscRing {}

#[cfg(feature = "native-audio")]
impl SpscRing {
    fn new(capacity: usize) -> Self {
        let cap = capacity.max(2048);
        let mut v = Vec::with_capacity(cap);
        for _ in 0..cap {
            v.push(std::cell::UnsafeCell::new(0.0));
        }
        Self {
            buf: v.into_boxed_slice(),
            cap,
            head: AtomicUsize::new(0),
            tail: AtomicUsize::new(0),
        }
    }

    fn push_slice(&self, src: &[f32]) -> usize {
        let mut head = self.head.load(Ordering::Relaxed);
        let tail = self.tail.load(Ordering::Acquire);
        let free = self.cap.saturating_sub(head.wrapping_sub(tail));
        let count = src.len().min(free);
        for &sample in &src[..count] {
            let slot = head % self.cap;
            unsafe {
                *self.buf[slot].get() = sample;
            }
            head = head.wrapping_add(1);
        }
        self.head.store(head, Ordering::Release);
        count
    }

    fn pop_into(&self, dst: &mut [f32]) -> usize {
        let head = self.head.load(Ordering::Acquire);
        let mut tail = self.tail.load(Ordering::Relaxed);
        let avail = head.wrapping_sub(tail);
        let count = dst.len().min(avail);
        for out in &mut dst[..count] {
            let slot = tail % self.cap;
            *out = unsafe { *self.buf[slot].get() };
            tail = tail.wrapping_add(1);
        }
        self.tail.store(tail, Ordering::Release);
        count
    }
}

/// Thread-safe mirror of status shared between the controller, audio DSP thread, and TTS watcher.
struct SharedState {
    status: Mutex<SpeechStatus>,
    tts: Mutex<TtsState>,
    tts_wake: Condvar,
    observer: Arc<dyn SpeechObserver>,
    frame_duration_ms: f64,
    // Lock-free atomic echo-suppression mirror so audio DSP never locks `tts`.
    echo_speaking: AtomicBool,
    echo_suppress_until_ms: AtomicU64,
    echo_hangover_ms: f64,
    echo_barge_in_rms: AtomicU32,
}

impl SharedState {
    fn sync_echo_atomics(&self, echo: &EchoSuppressor, now_ms: f64) {
        let speaking = echo.is_speaking();
        self.echo_speaking.store(speaking, Ordering::Release);
        let until = if speaking {
            f64::INFINITY
        } else if echo.should_suppress(now_ms, 0.0) {
            now_ms + self.echo_hangover_ms
        } else {
            0.0
        };
        self.echo_suppress_until_ms
            .store(until.to_bits(), Ordering::Release);
    }

    fn is_echo_suppressed_atomic(&self, now_ms: f64, rms: f32) -> bool {
        let barge_in = f32::from_bits(self.echo_barge_in_rms.load(Ordering::Acquire));
        if rms >= barge_in {
            return false;
        }
        if self.echo_speaking.load(Ordering::Acquire) {
            return true;
        }
        let until = f64::from_bits(self.echo_suppress_until_ms.load(Ordering::Acquire));
        now_ms < until
    }
    fn snapshot(&self) -> SpeechStatus {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn update_lifecycle(status: &mut SpeechStatus) {
        if status.error.is_some() && !status.listening {
            status.state = SpeechLifecycleState::Error;
        } else if status.speaking {
            status.state = SpeechLifecycleState::Speaking;
        } else if status.listening {
            status.state = SpeechLifecycleState::Listening;
        } else {
            status.state = SpeechLifecycleState::Idle;
        }
    }

    fn poll_tts_completion(&self, now_ms: f64) -> Option<SpeechStatus> {
        let tts = self.tts.lock().unwrap_or_else(|e| e.into_inner());
        let (started_at, deadline) = match (tts.started_at_ms, tts.deadline_ms) {
            (Some(s), Some(d)) => (s, d),
            _ => {
                // Still check whether echo-suppression hangover just expired.
                let still_suppressed = tts.echo.should_suppress(now_ms, 0.0);
                drop(tts);
                let mut status = self.status.lock().unwrap_or_else(|e| e.into_inner());
                if status.echo_suppressed != still_suppressed {
                    status.echo_suppressed = still_suppressed;
                    return Some(status.clone());
                }
                return None;
            }
        };

        let past_grace = now_ms - started_at >= TTS_START_GRACE_MS;
        let backend_done = past_grace && tts.speaker.is_speaking() == Some(false);
        let expired = now_ms >= deadline;
        if !backend_done && !expired {
            return None;
        }

        drop(tts);
        Some(self.finish_active_utterance(now_ms))
    }

    fn finish_active_utterance(&self, now_ms: f64) -> SpeechStatus {
        let mut tts = self.tts.lock().unwrap_or_else(|e| e.into_inner());
        let muted = self.status.lock().unwrap_or_else(|e| e.into_inner()).muted;

        let next = tts.queue.on_finished();
        let (speaking, err_msg) = if let Some(req) = next {
            if muted {
                tts.queue.clear();
                tts.echo.set_speaking(false, now_ms);
                tts.started_at_ms = None;
                tts.deadline_ms = None;
                (false, None)
            } else if !tts.speaker.is_available() {
                tts.echo.set_speaking(false, now_ms);
                tts.started_at_ms = None;
                tts.deadline_ms = None;
                (false, None)
            } else {
                match tts.speaker.speak(&req.text, false) {
                    Ok(()) => {
                        let est = estimate_utterance_ms(&req.text);
                        tts.echo.set_speaking(true, now_ms);
                        tts.started_at_ms = Some(now_ms);
                        tts.deadline_ms = Some(now_ms + est);
                        self.tts_wake.notify_all();
                        (true, None)
                    }
                    Err(err) => {
                        // Drop only the failing cue so higher-priority pending safety cues survive.
                        tts.echo.set_speaking(false, now_ms);
                        tts.started_at_ms = None;
                        tts.deadline_ms = None;
                        (false, Some(err.to_string()))
                    }
                }
            }
        } else {
            tts.echo.set_speaking(false, now_ms);
            tts.started_at_ms = None;
            tts.deadline_ms = None;
            (false, None)
        };
        self.sync_echo_atomics(&tts.echo, now_ms);
        let echo_suppressed = tts.echo.should_suppress(now_ms, 0.0);
        drop(tts);

        let mut status = self.status.lock().unwrap_or_else(|e| e.into_inner());
        status.speaking = speaking;
        status.echo_suppressed = echo_suppressed;
        if let Some(msg) = err_msg {
            status.error = Some(msg);
        }
        Self::update_lifecycle(&mut status);
        status.clone()
    }
}

/// Orchestrates offline audio capture, resampling, VAD, echo suppression,
/// keyword spotting, priority TTS queueing, and status/command emission.
pub struct SpeechController {
    config: SpeechConfig,
    pipeline: Arc<Mutex<AudioPipeline>>,
    shared: Arc<SharedState>,
    #[cfg(feature = "native-audio")]
    capture: Option<AudioCaptureHandle>,
    #[cfg(feature = "native-audio")]
    dsp_stop: Option<Arc<AtomicBool>>,
    #[cfg(feature = "native-audio")]
    dsp_thread: Option<JoinHandle<()>>,
    enable_watcher: bool,
    tts_watcher: Option<JoinHandle<()>>,
}

impl SpeechController {
    /// Creates a new controller with default local VAD, KWS (when enabled and model
    /// assets exist), and OS TTS speaker.
    #[must_use]
    pub fn new(config: SpeechConfig, observer: Arc<dyn SpeechObserver>) -> Self {
        let vad: Box<dyn VadEngine> = Box::new(EnergyVad::new(config.vad_threshold));
        let spotter: Box<dyn KeywordSpotter> = default_spotter(&config);
        let speaker = default_speaker();
        let mut ctrl = Self::with_components(config, vad, spotter, speaker, observer);
        ctrl.enable_watcher = true;
        ctrl
    }

    /// Creates a controller with explicitly injected engines (disables background TTS
    /// timer threads for deterministic unit testing).
    #[must_use]
    pub fn with_components(
        config: SpeechConfig,
        vad: Box<dyn VadEngine>,
        spotter: Box<dyn KeywordSpotter>,
        speaker: Box<dyn TtsSpeaker>,
        observer: Arc<dyn SpeechObserver>,
    ) -> Self {
        let frame_len = config.frame_samples.max(1);
        let sample_rate = config.target_sample_rate_hz.max(1);
        let frame_duration_ms = (frame_len as f64) * 1000.0 / f64::from(sample_rate);
        let backend = spotter.backend_kind();
        let tts_available = speaker.is_available();

        let models_verified = config.models_dir.as_deref().is_some_and(|dir| {
            let checks = verify_speech_models(dir);
            !checks.is_empty() && checks.iter().all(|c| c.verified && c.extracted_dir_present)
        });

        let initial_status = SpeechStatus {
            state: SpeechLifecycleState::Idle,
            backend,
            listening: false,
            muted: false,
            speaking: false,
            vad_active: false,
            echo_suppressed: false,
            mic_level_01: 0.0,
            input_device: config.device_id.clone(),
            models_verified,
            tts_available,
            last_command: None,
            error: None,
        };

        let chunker = FrameChunker::new(frame_len).expect("frame_len >= 1");
        let router = CommandRouter::new(
            config.normal_cooldown_ms,
            config.safety_cooldown_ms,
            config.normal_confidence_threshold,
            config.safety_confidence_threshold,
        );
        let pipeline = AudioPipeline {
            resampler: None,
            chunker,
            scratch_16k: Vec::with_capacity(frame_len * 2),
            vad,
            spotter,
            router,
            last_status_emit_ms: f64::NEG_INFINITY,
            last_emitted_vad: false,
            last_emitted_echo: false,
            last_emitted_state: SpeechLifecycleState::Idle,
        };
        let tts_state = TtsState {
            speaker,
            queue: CueSpeechQueue::default(),
            echo: EchoSuppressor::new(config.hangover_ms, config.barge_in_rms),
            started_at_ms: None,
            deadline_ms: None,
            shutdown: false,
        };

        Self {
            config: config.clone(),
            pipeline: Arc::new(Mutex::new(pipeline)),
            shared: Arc::new(SharedState {
                status: Mutex::new(initial_status),
                tts: Mutex::new(tts_state),
                tts_wake: Condvar::new(),
                observer,
                frame_duration_ms,
                echo_speaking: AtomicBool::new(false),
                echo_suppress_until_ms: AtomicU64::new(0.0_f64.to_bits()),
                echo_hangover_ms: config.hangover_ms,
                echo_barge_in_rms: AtomicU32::new(config.barge_in_rms.to_bits()),
            }),
            #[cfg(feature = "native-audio")]
            capture: None,
            #[cfg(feature = "native-audio")]
            dsp_stop: None,
            #[cfg(feature = "native-audio")]
            dsp_thread: None,
            enable_watcher: false,
            tts_watcher: None,
        }
    }

    /// Returns the current status snapshot.
    #[must_use]
    pub fn status(&self) -> SpeechStatus {
        self.shared.snapshot()
    }

    /// Checks whether an active utterance has completed at `now_ms`, advancing the
    /// queue and notifying observers when state changes.
    pub fn poll_speech_at(&mut self, now_ms: f64) -> SpeechStatus {
        if let Some(updated) = self.shared.poll_tts_completion(now_ms) {
            self.shared.observer.on_status(updated.clone());
            updated
        } else {
            self.shared.snapshot()
        }
    }

    /// Checks utterance completion using the current wall-clock timestamp.
    pub fn poll_speech(&mut self) -> SpeechStatus {
        self.poll_speech_at(now_epoch_ms())
    }

    /// Enumerates available native audio input devices.
    #[must_use]
    pub fn list_devices(&self) -> Vec<SpeechDeviceInfo> {
        list_input_devices()
    }

    /// Verifies `silero-vad` and `sherpa-onnx-kws-zipformer-en` inside `models_dir`
    /// and updates `status.models_verified`.
    pub fn verify_models(&mut self) -> Vec<SpeechModelCheck> {
        let checks = match self.config.models_dir.as_deref() {
            Some(dir) => verify_speech_models(dir),
            None => Vec::new(),
        };
        let all_ok =
            !checks.is_empty() && checks.iter().all(|c| c.verified && c.extracted_dir_present);
        let snapshot = {
            let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
            status.models_verified = all_ok;
            status.clone()
        };
        self.shared.observer.on_status(snapshot);
        checks
    }

    /// Starts live microphone capture (when `native-audio` is enabled).
    pub fn start(&mut self, device_id: Option<String>) -> Result<SpeechStatus, SpeechError> {
        let target_device = device_id.or_else(|| self.config.device_id.clone());

        #[cfg(feature = "native-audio")]
        {
            // Stop any existing stream & DSP worker first.
            if let Some(mut old) = self.capture.take() {
                old.stop();
            }
            if let Some(stop_flag) = self.dsp_stop.take() {
                stop_flag.store(true, Ordering::Release);
            }
            if let Some(handle) = self.dsp_thread.take() {
                let _ = handle.join();
            }

            {
                let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
                status.state = SpeechLifecycleState::Starting;
                status.error = None;
            }

            let ring = Arc::new(SpscRing::new(32_768));
            let ring_cb = Arc::clone(&ring);
            let sample_rate_atom = Arc::new(AtomicU32::new(48_000));
            let channels_atom = Arc::new(AtomicU32::new(1));
            let sr_cb = Arc::clone(&sample_rate_atom);
            let ch_cb = Arc::clone(&channels_atom);
            let shared_err = Arc::clone(&self.shared);

            match AudioCaptureHandle::start(
                target_device.clone(),
                move |interleaved, sample_rate, channels| {
                    // Real-time audio callback: ZERO mutexes, ZERO allocations, ZERO IPC.
                    sr_cb.store(sample_rate, Ordering::Relaxed);
                    ch_cb.store(u32::from(channels), Ordering::Relaxed);
                    let _ = ring_cb.push_slice(interleaved);
                },
                move |err_msg| {
                    let snapshot = {
                        let mut status =
                            shared_err.status.lock().unwrap_or_else(|e| e.into_inner());
                        status.error = Some(err_msg);
                        status.listening = false;
                        status.vad_active = false;
                        status.mic_level_01 = 0.0;
                        SharedState::update_lifecycle(&mut status);
                        status.clone()
                    };
                    shared_err.observer.on_status(snapshot);
                },
            ) {
                Ok(handle) => {
                    let dev_label = handle.format().device_name.clone();
                    let rate = handle.format().sample_rate_hz;
                    let channels = handle.format().channels;
                    sample_rate_atom.store(rate, Ordering::Relaxed);
                    channels_atom.store(u32::from(channels), Ordering::Relaxed);
                    if let Ok(mut p) = self.pipeline.lock() {
                        p.resampler = Resampler16k::new(rate, channels).ok();
                        p.chunker.reset();
                        p.vad.reset();
                        p.spotter.reset();
                    }

                    let dsp_stop = Arc::new(AtomicBool::new(false));
                    let dsp_stop_bg = Arc::clone(&dsp_stop);
                    let pipeline_bg = Arc::clone(&self.pipeline);
                    let shared_bg = Arc::clone(&self.shared);
                    let dsp_handle = thread::Builder::new()
                        .name("kinesis-speech-dsp".to_string())
                        .spawn(move || {
                            let mut buf = vec![0.0_f32; 2048];
                            while !dsp_stop_bg.load(Ordering::Acquire) {
                                let n = ring.pop_into(&mut buf);
                                if n > 0 {
                                    let sr = sample_rate_atom.load(Ordering::Relaxed);
                                    let ch = channels_atom.load(Ordering::Relaxed) as u16;
                                    let _ = process_interleaved_inner(
                                        &pipeline_bg,
                                        &shared_bg,
                                        &buf[..n],
                                        sr,
                                        ch.max(1),
                                        now_epoch_ms(),
                                    );
                                } else {
                                    thread::sleep(Duration::from_millis(8));
                                }
                            }
                        })
                        .ok();
                    self.dsp_stop = Some(dsp_stop);
                    self.dsp_thread = dsp_handle;

                    self.config.device_id = Some(handle.format().device_id.clone());
                    self.capture = Some(handle);
                    let snapshot = {
                        let mut status =
                            self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
                        status.listening = true;
                        status.input_device = Some(dev_label);
                        status.error = None;
                        SharedState::update_lifecycle(&mut status);
                        status.clone()
                    };
                    self.shared.observer.on_status(snapshot.clone());
                    Ok(snapshot)
                }
                Err(err) => {
                    let snapshot = {
                        let mut status =
                            self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
                        status.listening = false;
                        status.vad_active = false;
                        status.mic_level_01 = 0.0;
                        status.error = Some(err.to_string());
                        SharedState::update_lifecycle(&mut status);
                        status.clone()
                    };
                    self.shared.observer.on_status(snapshot);
                    Err(err)
                }
            }
        }

        #[cfg(not(feature = "native-audio"))]
        {
            let _ = target_device;
            let err = SpeechError::AudioBackendUnavailable(
                "compiled without `native-audio` feature".to_string(),
            );
            let snapshot = {
                let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
                status.listening = false;
                status.backend = SpeechBackendKind::Unavailable;
                status.error = Some(err.to_string());
                SharedState::update_lifecycle(&mut status);
                status.clone()
            };
            self.shared.observer.on_status(snapshot);
            Err(err)
        }
    }

    /// Stops live microphone capture and resets DSP buffers. Safe to call repeatedly.
    pub fn stop(&mut self) -> SpeechStatus {
        #[cfg(feature = "native-audio")]
        {
            if let Some(mut handle) = self.capture.take() {
                handle.stop();
            }
        }

        if let Ok(mut p) = self.pipeline.lock() {
            p.resampler = None;
            p.chunker.reset();
            p.scratch_16k.clear();
            p.vad.reset();
            p.spotter.reset();
            p.last_emitted_vad = false;
            p.last_emitted_echo = false;
            p.last_status_emit_ms = f64::NEG_INFINITY;
        }

        let snapshot = {
            let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
            status.listening = false;
            status.vad_active = false;
            status.mic_level_01 = 0.0;
            status.error = None;
            SharedState::update_lifecycle(&mut status);
            status.clone()
        };
        self.shared.observer.on_status(snapshot.clone());
        snapshot
    }

    /// Mutes or unmutes TTS playback (muting also cancels any active/pending cue).
    pub fn set_muted(&mut self, muted: bool) -> SpeechStatus {
        let now_ms = now_epoch_ms();
        {
            let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
            status.muted = muted;
        }
        if muted {
            self.cancel_speech_at(now_ms)
        } else {
            let snapshot = self.shared.snapshot();
            self.shared.observer.on_status(snapshot.clone());
            snapshot
        }
    }

    /// Enqueues a spoken cue using the current wall-clock timestamp.
    pub fn speak_cue(&mut self, req: SpeechCueRequest) -> Result<CueAction, SpeechError> {
        self.speak_cue_at(req, now_epoch_ms())
    }

    /// Deterministic version of [`Self::speak_cue`] accepting an explicit `now_ms`.
    pub fn speak_cue_at(
        &mut self,
        req: SpeechCueRequest,
        now_ms: f64,
    ) -> Result<CueAction, SpeechError> {
        let mut tts = self.shared.tts.lock().unwrap_or_else(|e| e.into_inner());
        let muted = self
            .shared
            .status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .muted;
        if muted {
            return Ok(CueAction::Dropped);
        }

        let action = tts.queue.enqueue(req, now_ms);
        let mut speak_err: Option<SpeechError> = None;
        let mut started_real = false;
        let mut should_emit = false;

        match &action {
            CueAction::Speak(cue) | CueAction::Preempt(cue) => {
                if !tts.speaker.is_available() {
                    tts.echo.set_speaking(false, now_ms);
                    tts.started_at_ms = None;
                    tts.deadline_ms = None;
                    started_real = false;
                    should_emit = true;
                } else {
                    let interrupt = matches!(action, CueAction::Preempt(_)) || cue.interrupt;
                    match tts.speaker.speak(&cue.text, interrupt) {
                        Ok(()) => {
                            let est = estimate_utterance_ms(&cue.text);
                            tts.echo.set_speaking(true, now_ms);
                            tts.started_at_ms = Some(now_ms);
                            tts.deadline_ms = Some(now_ms + est);
                            started_real = true;
                            should_emit = true;
                            self.shared.tts_wake.notify_all();
                        }
                        Err(err) => {
                            // Do not discard higher-priority pending cues on transient TTS error.
                            tts.echo.set_speaking(false, now_ms);
                            tts.started_at_ms = None;
                            tts.deadline_ms = None;
                            should_emit = true;
                            speak_err = Some(err);
                        }
                    }
                }
            }
            CueAction::Queued | CueAction::Dropped => {}
        }
        self.shared.sync_echo_atomics(&tts.echo, now_ms);
        let speaking = tts.echo.is_speaking();
        let echo_suppressed = tts.echo.should_suppress(now_ms, 0.0);
        drop(tts);

        if should_emit {
            let snapshot = {
                let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
                status.speaking = speaking;
                status.echo_suppressed = echo_suppressed;
                if let Some(err) = &speak_err {
                    status.error = Some(err.to_string());
                } else {
                    status.error = None;
                }
                SharedState::update_lifecycle(&mut status);
                status.clone()
            };
            self.shared.observer.on_status(snapshot);
        }

        if started_real && self.enable_watcher {
            self.ensure_tts_watcher();
        }

        match speak_err {
            Some(err) => Err(err),
            None => Ok(action),
        }
    }

    /// Cancels active and pending TTS playback immediately, clearing `speaking` and
    /// arming echo-suppression hangover.
    pub fn cancel_speech(&mut self) -> SpeechStatus {
        self.cancel_speech_at(now_epoch_ms())
    }

    /// Deterministic version of [`Self::cancel_speech`] accepting an explicit `now_ms`.
    pub fn cancel_speech_at(&mut self, now_ms: f64) -> SpeechStatus {
        let echo_suppressed = {
            let mut tts = self.shared.tts.lock().unwrap_or_else(|e| e.into_inner());
            tts.speaker.stop();
            tts.queue.clear();
            tts.echo.set_speaking(false, now_ms);
            tts.started_at_ms = None;
            tts.deadline_ms = None;
            self.shared.sync_echo_atomics(&tts.echo, now_ms);
            self.shared.tts_wake.notify_all();
            tts.echo.should_suppress(now_ms, 0.0)
        };
        let snapshot = {
            let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
            status.speaking = false;
            status.echo_suppressed = echo_suppressed;
            SharedState::update_lifecycle(&mut status);
            status.clone()
        };
        self.shared.observer.on_status(snapshot.clone());
        snapshot
    }

    /// Signals that the active TTS utterance has finished, promoting any queued cue.
    pub fn notify_speech_finished(&mut self) -> SpeechStatus {
        self.notify_speech_finished_at(now_epoch_ms())
    }

    /// Deterministic version of [`Self::notify_speech_finished`] accepting `now_ms`.
    pub fn notify_speech_finished_at(&mut self, now_ms: f64) -> SpeechStatus {
        let snapshot = self.shared.finish_active_utterance(now_ms);
        self.shared.observer.on_status(snapshot.clone());
        snapshot
    }

    /// Emits a simulated command event (for UI testing and accessibility verification).
    pub fn simulate_command(&mut self, command: &str) -> Result<VoiceCommandEvent, SpeechError> {
        self.simulate_command_at(command, now_epoch_ms())
    }

    /// Deterministic version of [`Self::simulate_command`] accepting `now_ms`.
    pub fn simulate_command_at(
        &mut self,
        command: &str,
        ts_ms: f64,
    ) -> Result<VoiceCommandEvent, SpeechError> {
        let parsed: VoiceCommand = match_clinical_phrase(command)
            .ok_or_else(|| SpeechError::UnknownCommand(command.to_string()))?;
        let event = VoiceCommandEvent {
            command: parsed,
            raw_phrase: parsed.as_str().to_string(),
            confidence: 1.0,
            latency_ms: 0.0,
            source: VoiceCommandSource::Simulated,
            ts_ms,
        };
        let snapshot = {
            let mut status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
            status.last_command = Some(event.clone());
            status.clone()
        };
        self.shared.observer.on_command(event.clone());
        self.shared.observer.on_status(snapshot);
        Ok(event)
    }

    /// Feeds mono `16_000 Hz` PCM directly through the chunker, VAD, echo suppressor,
    /// keyword spotter, and command router at `now_ms`. Returns any emitted events.
    pub fn process_samples_16k(
        &mut self,
        samples_16k: &[f32],
        now_ms: f64,
    ) -> Vec<VoiceCommandEvent> {
        process_mono_16k_inner(&self.pipeline, &self.shared, samples_16k, now_ms)
    }

    fn ensure_tts_watcher(&mut self) {
        if self.tts_watcher.is_some() {
            return;
        }
        let shared = Arc::clone(&self.shared);
        if let Ok(handle) = thread::Builder::new()
            .name("kinesis-tts-watcher".to_string())
            .spawn(move || loop {
                // Single lock acquisition across predicate check and Condvar wait (no TOCTOU lost wakeup).
                {
                    let tts = shared.tts.lock().unwrap_or_else(|e| e.into_inner());
                    if tts.shutdown {
                        break;
                    }
                    let wait_dur = if tts.deadline_ms.is_some() {
                        Some(Duration::from_millis(80))
                    } else if tts.echo.should_suppress(now_epoch_ms(), 0.0) {
                        Some(Duration::from_millis(60))
                    } else {
                        None
                    };
                    let _guard = match wait_dur {
                        Some(dur) => {
                            shared
                                .tts_wake
                                .wait_timeout(tts, dur)
                                .unwrap_or_else(|e| e.into_inner())
                                .0
                        }
                        None => shared.tts_wake.wait(tts).unwrap_or_else(|e| e.into_inner()),
                    };
                    if _guard.shutdown {
                        break;
                    }
                }

                if let Some(updated) = shared.poll_tts_completion(now_epoch_ms()) {
                    shared.observer.on_status(updated);
                }
            })
        {
            self.tts_watcher = Some(handle);
        }
    }
}

impl Drop for SpeechController {
    fn drop(&mut self) {
        let _ = self.stop();
        #[cfg(feature = "native-audio")]
        {
            if let Some(stop_flag) = self.dsp_stop.take() {
                stop_flag.store(true, Ordering::Release);
            }
            if let Some(handle) = self.dsp_thread.take() {
                let _ = handle.join();
            }
        }
        {
            let mut tts = self.shared.tts.lock().unwrap_or_else(|e| e.into_inner());
            tts.shutdown = true;
            tts.speaker.stop();
            tts.queue.clear();
            self.shared.tts_wake.notify_all();
        }
        if let Some(handle) = self.tts_watcher.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(feature = "native-audio")]
fn process_interleaved_inner(
    pipeline: &Arc<Mutex<AudioPipeline>>,
    shared: &Arc<SharedState>,
    interleaved: &[f32],
    sample_rate: u32,
    channels: u16,
    now_ms: f64,
) -> Vec<VoiceCommandEvent> {
    let mono_buf = {
        let mut p = pipeline.lock().unwrap_or_else(|e| e.into_inner());
        let needs_new = p.resampler.as_ref().is_none_or(|r| {
            r.input_sample_rate() != sample_rate || r.channels() != usize::from(channels)
        });
        if needs_new {
            match Resampler16k::new(sample_rate, channels) {
                Ok(r) => p.resampler = Some(r),
                Err(_) => return Vec::new(),
            }
        }
        let mut scratch = std::mem::take(&mut p.scratch_16k);
        scratch.clear();
        if let Some(r) = p.resampler.as_mut() {
            r.process_interleaved(interleaved, &mut scratch);
        }
        scratch
    };

    let events = process_mono_16k_inner(pipeline, shared, &mono_buf, now_ms);

    if let Ok(mut p) = pipeline.lock() {
        p.scratch_16k = mono_buf;
    }
    events
}

fn process_mono_16k_inner(
    pipeline: &Arc<Mutex<AudioPipeline>>,
    shared: &Arc<SharedState>,
    samples_16k: &[f32],
    now_ms: f64,
) -> Vec<VoiceCommandEvent> {
    if samples_16k.is_empty() {
        return Vec::new();
    }

    let mut events = Vec::new();
    let mut emit_status: Option<SpeechStatus> = None;

    {
        let mut p_guard = pipeline.lock().unwrap_or_else(|e| e.into_inner());
        let AudioPipeline {
            chunker,
            vad,
            spotter,
            router,
            last_status_emit_ms,
            last_emitted_vad,
            last_emitted_echo,
            last_emitted_state,
            ..
        } = &mut *p_guard;
        let frame_dur = shared.frame_duration_ms;

        let mut latest_rms = 0.0_f32;
        let mut latest_vad = false;
        let mut latest_suppressed = false;
        let mut any_frame = false;

        chunker.push(samples_16k, |frame| {
            any_frame = true;
            // Compute raw RMS and check lock-free echo suppression BEFORE running VAD so
            // loudspeaker TTS never poisons EnergyVad's adaptive noise floor.
            let raw_rms = if frame.is_empty() {
                0.0
            } else {
                let sum_sq: f32 = frame.iter().map(|s| s * s).sum();
                (sum_sq / frame.len() as f32).sqrt()
            };
            latest_rms = raw_rms;

            let suppressed = shared.is_echo_suppressed_atomic(now_ms, raw_rms);
            latest_suppressed = suppressed;

            if suppressed {
                latest_vad = false;
                return;
            }

            let decision = vad.process_frame(frame);
            latest_rms = decision.rms;
            latest_vad = decision.is_speech;
            spotter.feed_samples(frame);
            while let Some(hit) = spotter.poll_hit() {
                if let Some(ev) = router.accept(&hit.keyword, hit.confidence, frame_dur, now_ms) {
                    events.push(ev);
                }
            }
        });

        if any_frame {
            // Map RMS roughly into [0, 1] with mild gain for UI level meter responsiveness.
            let mic_level_01 = (latest_rms * 4.0).clamp(0.0, 1.0);
            let snapshot = {
                let mut status = shared.status.lock().unwrap_or_else(|e| e.into_inner());
                status.vad_active = latest_vad;
                status.echo_suppressed = latest_suppressed;
                status.mic_level_01 = mic_level_01;
                if let Some(last) = events.last() {
                    status.last_command = Some(last.clone());
                }
                SharedState::update_lifecycle(&mut status);
                status.clone()
            };

            let state_changed = snapshot.vad_active != *last_emitted_vad
                || snapshot.echo_suppressed != *last_emitted_echo
                || snapshot.state != *last_emitted_state
                || !events.is_empty();
            let due = now_ms < *last_status_emit_ms
                || (now_ms - *last_status_emit_ms) >= STATUS_THROTTLE_MS;

            if state_changed || due {
                *last_emitted_vad = snapshot.vad_active;
                *last_emitted_echo = snapshot.echo_suppressed;
                *last_emitted_state = snapshot.state;
                *last_status_emit_ms = now_ms;
                emit_status = Some(snapshot);
            }
        }
    }

    for ev in &events {
        shared.observer.on_command(ev.clone());
    }
    if let Some(st) = emit_status {
        shared.observer.on_status(st);
    }

    events
}

fn default_spotter(_config: &SpeechConfig) -> Box<dyn KeywordSpotter> {
    Box::new(NullSpotter)
}

fn estimate_utterance_ms(text: &str) -> f64 {
    let words = text.split_whitespace().count().max(1) as f64;
    (words * 420.0 + 400.0).clamp(900.0, 12_000.0)
}

fn now_epoch_ms() -> f64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::f32::consts::PI;

    use super::*;
    use crate::kws::KwsHit;
    use crate::tts_engine::NoopSpeaker;
    use crate::types::CuePriority;

    #[derive(Default)]
    struct RecordingObserver {
        commands: Mutex<Vec<VoiceCommandEvent>>,
        statuses: Mutex<Vec<SpeechStatus>>,
    }

    impl SpeechObserver for RecordingObserver {
        fn on_command(&self, event: VoiceCommandEvent) {
            self.commands.lock().unwrap().push(event);
        }

        fn on_status(&self, status: SpeechStatus) {
            self.statuses.lock().unwrap().push(status);
        }
    }

    #[derive(Default)]
    struct FakeSpotter {
        queued_hits: VecDeque<KwsHit>,
        frames_seen: usize,
    }

    impl KeywordSpotter for FakeSpotter {
        fn feed_samples(&mut self, _samples_16k: &[f32]) {
            self.frames_seen += 1;
        }

        fn poll_hit(&mut self) -> Option<KwsHit> {
            self.queued_hits.pop_front()
        }

        fn reset(&mut self) {
            self.queued_hits.clear();
        }

        fn backend_kind(&self) -> SpeechBackendKind {
            SpeechBackendKind::NativeSherpaKws
        }
    }

    struct FakeSpeaker {
        spoken: Arc<Mutex<Vec<(String, bool)>>>,
        stops: Arc<Mutex<usize>>,
    }

    impl TtsSpeaker for FakeSpeaker {
        fn speak(&mut self, text: &str, interrupt: bool) -> Result<(), SpeechError> {
            self.spoken
                .lock()
                .unwrap()
                .push((text.to_string(), interrupt));
            Ok(())
        }

        fn stop(&mut self) {
            *self.stops.lock().unwrap() += 1;
        }

        fn is_available(&self) -> bool {
            true
        }
    }

    fn tone_frame(amp: f32) -> Vec<f32> {
        (0..512)
            .map(|i| amp * (2.0 * PI * 500.0 * (i as f32) / 16_000.0).sin())
            .collect()
    }

    #[test]
    fn simulates_command_and_rejects_unknown() {
        let obs = Arc::new(RecordingObserver::default());
        let mut ctrl = SpeechController::with_components(
            SpeechConfig::default(),
            Box::new(EnergyVad::default()),
            Box::new(NullSpotter),
            Box::new(NoopSpeaker),
            obs.clone(),
        );

        assert!(ctrl.simulate_command_at("nonsense", 100.0).is_err());
        let ev = ctrl.simulate_command_at("I feel pain", 200.0).unwrap();
        assert_eq!(ev.command, VoiceCommand::Pain);
        assert_eq!(ev.source, VoiceCommandSource::Simulated);
        assert_eq!(obs.commands.lock().unwrap().len(), 1);
        assert_eq!(
            ctrl.status().last_command.unwrap().command,
            VoiceCommand::Pain
        );
    }

    #[test]
    fn echoes_are_suppressed_during_tts_and_barge_in_passes_through() {
        let obs = Arc::new(RecordingObserver::default());
        let mut spotter = FakeSpotter::default();
        spotter.queued_hits.push_back(KwsHit {
            keyword: "STOP".to_string(),
            confidence: 0.9,
        });
        let spoken = Arc::new(Mutex::new(Vec::new()));
        let stops = Arc::new(Mutex::new(0));
        let speaker = FakeSpeaker {
            spoken: Arc::clone(&spoken),
            stops: Arc::clone(&stops),
        };

        let mut ctrl = SpeechController::with_components(
            SpeechConfig::default(),
            Box::new(EnergyVad::default()),
            Box::new(spotter),
            Box::new(speaker),
            obs.clone(),
        );

        let action = ctrl
            .speak_cue_at(
                SpeechCueRequest {
                    code: "c1".into(),
                    text: "Slow down smoothly".into(),
                    priority: CuePriority::FormCorrection,
                    interrupt: false,
                },
                1000.0,
            )
            .unwrap();
        assert!(matches!(action, CueAction::Speak(_)));
        assert!(ctrl.status().speaking);
        assert_eq!(spoken.lock().unwrap().len(), 1);

        // Normal-volume frame during TTS is suppressed (spotter never fed).
        let quiet_speech = tone_frame(0.15);
        assert!(ctrl.process_samples_16k(&quiet_speech, 1100.0).is_empty());
        assert!(ctrl.status().echo_suppressed);

        // Loud shout (RMS > 0.35 -> peak ~0.65 => RMS ~0.46) barges through!
        let shout = tone_frame(0.65);
        let events = ctrl.process_samples_16k(&shout, 1150.0);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].command, VoiceCommand::Stop);
        assert!(!ctrl.status().echo_suppressed);

        // Cancel clears speaking and invokes speaker.stop().
        let st = ctrl.cancel_speech_at(1200.0);
        assert!(!st.speaking);
        assert!(st.echo_suppressed); // 250 ms hangover active
        assert_eq!(*stops.lock().unwrap(), 1);

        // After hangover expires, echo_suppressed clears.
        let st_after = ctrl.poll_speech_at(1500.0);
        assert!(!st_after.echo_suppressed);
    }

    #[test]
    fn cue_queue_advances_on_finish_and_mute_cancels() {
        let obs = Arc::new(RecordingObserver::default());
        let spoken = Arc::new(Mutex::new(Vec::new()));
        let stops = Arc::new(Mutex::new(0));
        let mut ctrl = SpeechController::with_components(
            SpeechConfig::default(),
            Box::new(EnergyVad::default()),
            Box::new(NullSpotter),
            Box::new(FakeSpeaker {
                spoken: Arc::clone(&spoken),
                stops: Arc::clone(&stops),
            }),
            obs,
        );

        let _ = ctrl
            .speak_cue_at(
                SpeechCueRequest {
                    code: "a".into(),
                    text: "First".into(),
                    priority: CuePriority::Info,
                    interrupt: false,
                },
                0.0,
            )
            .unwrap();
        let _ = ctrl
            .speak_cue_at(
                SpeechCueRequest {
                    code: "b".into(),
                    text: "Second".into(),
                    priority: CuePriority::Info,
                    interrupt: false,
                },
                10.0,
            )
            .unwrap();
        assert_eq!(spoken.lock().unwrap().len(), 1);

        let st = ctrl.notify_speech_finished_at(500.0);
        assert!(st.speaking);
        assert_eq!(spoken.lock().unwrap().len(), 2);
        assert_eq!(spoken.lock().unwrap()[1].0, "Second");

        let st_muted = ctrl.set_muted(true);
        assert!(st_muted.muted);
        assert!(!st_muted.speaking);
        assert_eq!(*stops.lock().unwrap(), 1);

        let dropped = ctrl
            .speak_cue_at(
                SpeechCueRequest {
                    code: "c".into(),
                    text: "Blocked while muted".into(),
                    priority: CuePriority::SafetyPause,
                    interrupt: true,
                },
                600.0,
            )
            .unwrap();
        assert_eq!(dropped, CueAction::Dropped);
    }

    #[test]
    fn throttles_routine_status_updates_and_drops_cleanly() {
        let obs = Arc::new(RecordingObserver::default());
        let mut ctrl = SpeechController::with_components(
            SpeechConfig::default(),
            Box::new(EnergyVad::default()),
            Box::new(NullSpotter),
            Box::new(NoopSpeaker),
            obs.clone(),
        );
        let silence = vec![0.0_f32; 512];
        for i in 0..10 {
            // 10 ms apart (< 66.7 ms throttle window)
            let _ = ctrl.process_samples_16k(&silence, 1000.0 + (i as f64) * 10.0);
        }
        let count = obs.statuses.lock().unwrap().len();
        assert!(
            count <= 2,
            "expected <= 2 throttled status emits, got {count}"
        );
        drop(ctrl);
    }
}
