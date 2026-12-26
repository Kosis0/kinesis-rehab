use crate::types::SpeechDeviceInfo;

/// Enumerates available audio input devices on the default native host.
#[must_use]
pub fn list_input_devices() -> Vec<SpeechDeviceInfo> {
    #[cfg(feature = "native-audio")]
    {
        native::list_input_devices()
    }
    #[cfg(not(feature = "native-audio"))]
    {
        Vec::new()
    }
}

#[cfg(feature = "native-audio")]
pub use native::{AudioCaptureHandle, CaptureFormat};

#[cfg(feature = "native-audio")]
mod native {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use std::thread::{self, JoinHandle};

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{Sample, SampleFormat};

    use crate::error::SpeechError;
    use crate::types::SpeechDeviceInfo;

    /// Stream format reported when native capture starts successfully.
    #[derive(Debug, Clone)]
    pub struct CaptureFormat {
        pub device_id: String,
        pub device_name: String,
        pub sample_rate_hz: u32,
        pub channels: u16,
    }

    /// Lists available input devices using `cpal::default_host()`.
    pub fn list_input_devices() -> Vec<SpeechDeviceInfo> {
        let host = cpal::default_host();
        let default_id = host
            .default_input_device()
            .and_then(|d| d.id().ok())
            .map(|id| id.to_string());

        let Ok(devices) = host.input_devices() else {
            return Vec::new();
        };

        let mut out = Vec::new();
        for (idx, device) in devices.enumerate() {
            let Ok(cfg) = device.default_input_config() else {
                continue;
            };
            let id = device
                .id()
                .map(|d| d.to_string())
                .unwrap_or_else(|_| format!("input-{idx}"));
            let name = device.to_string();
            let is_default = default_id.as_deref() == Some(id.as_str());
            out.push(SpeechDeviceInfo {
                id,
                name,
                is_default,
                sample_rate_hz: cfg.sample_rate(),
                channels: cfg.channels(),
            });
        }
        out
    }

    /// Owns a live `cpal` input stream on a dedicated control thread so the handle
    /// is unconditionally `Send` across all platforms and stops deterministically on `Drop`.
    pub struct AudioCaptureHandle {
        running: Arc<AtomicBool>,
        stop_tx: Option<mpsc::Sender<()>>,
        join: Option<JoinHandle<()>>,
        format: CaptureFormat,
    }

    impl AudioCaptureHandle {
        /// Starts capturing interleaved audio (converted to normalized `f32`) from `device_id`
        /// or the host's default input device when `device_id` is `None`.
        pub fn start<F, E>(
            device_id: Option<String>,
            on_samples: F,
            on_error: E,
        ) -> Result<Self, SpeechError>
        where
            F: FnMut(&[f32], u32, u16) + Send + 'static,
            E: Fn(String) + Send + Sync + 'static,
        {
            let (ready_tx, ready_rx) = mpsc::channel::<Result<CaptureFormat, SpeechError>>();
            let (stop_tx, stop_rx) = mpsc::channel::<()>();
            let running = Arc::new(AtomicBool::new(true));
            let running_bg = Arc::clone(&running);

            let join = thread::Builder::new()
                .name("kinesis-audio-capture".to_string())
                .spawn(move || {
                    let init = build_and_play(device_id.as_deref(), on_samples, on_error);
                    match init {
                        Ok((stream, fmt)) => {
                            let _ = ready_tx.send(Ok(fmt));
                            // Park until stop signal is sent or sender drops.
                            let _ = stop_rx.recv();
                            running_bg.store(false, Ordering::SeqCst);
                            let _ = stream.pause();
                            drop(stream);
                        }
                        Err(err) => {
                            running_bg.store(false, Ordering::SeqCst);
                            let _ = ready_tx.send(Err(err));
                        }
                    }
                })
                .map_err(|e| {
                    SpeechError::AudioStream(format!("failed spawning audio thread: {e}"))
                })?;

            match ready_rx.recv() {
                Ok(Ok(format)) => Ok(Self {
                    running,
                    stop_tx: Some(stop_tx),
                    join: Some(join),
                    format,
                }),
                Ok(Err(err)) => {
                    let _ = join.join();
                    Err(err)
                }
                Err(_) => {
                    let _ = join.join();
                    Err(SpeechError::AudioStream(
                        "audio capture thread exited unexpectedly during startup".to_string(),
                    ))
                }
            }
        }

        /// Format of the active input stream.
        #[must_use]
        pub fn format(&self) -> &CaptureFormat {
            &self.format
        }

        /// Whether the capture loop is still flagged running.
        #[must_use]
        pub fn is_running(&self) -> bool {
            self.running.load(Ordering::SeqCst)
        }

        /// Stops the audio stream and joins the owner thread.
        pub fn stop(&mut self) {
            self.running.store(false, Ordering::SeqCst);
            if let Some(tx) = self.stop_tx.take() {
                let _ = tx.send(());
            }
            if let Some(handle) = self.join.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for AudioCaptureHandle {
        fn drop(&mut self) {
            self.stop();
        }
    }

    fn select_device(device_id: Option<&str>) -> Result<cpal::Device, SpeechError> {
        let host = cpal::default_host();
        if let Some(target) = device_id {
            let devices = host
                .input_devices()
                .map_err(|e| SpeechError::AudioStream(e.to_string()))?;
            for (idx, device) in devices.enumerate() {
                let id_matches = device
                    .id()
                    .map(|id| id.to_string())
                    .ok()
                    .as_deref()
                    .unwrap_or(&format!("input-{idx}"))
                    == target;
                let name_matches = device.to_string() == target;
                if id_matches || name_matches {
                    return Ok(device);
                }
            }
            Err(SpeechError::AudioDeviceNotFound(target.to_string()))
        } else {
            host.default_input_device()
                .ok_or_else(|| SpeechError::AudioDeviceNotFound("default input device".to_string()))
        }
    }

    fn build_and_play<F, E>(
        device_id: Option<&str>,
        mut on_samples: F,
        on_error: E,
    ) -> Result<(cpal::Stream, CaptureFormat), SpeechError>
    where
        F: FnMut(&[f32], u32, u16) + Send + 'static,
        E: Fn(String) + Send + Sync + 'static,
    {
        let device = select_device(device_id)?;
        let supported = device
            .default_input_config()
            .map_err(|e| SpeechError::AudioStream(e.to_string()))?;

        let sample_format = supported.sample_format();
        let sample_rate_hz = supported.sample_rate();
        let channels = supported.channels();
        let resolved_id = device
            .id()
            .map(|id| id.to_string())
            .unwrap_or_else(|_| device.to_string());
        let resolved_name = device.to_string();
        let config: cpal::StreamConfig = supported.into();

        let err_cb = Arc::new(on_error);
        let err_cb_stream = Arc::clone(&err_cb);
        let err_fn = move |err: cpal::Error| {
            err_cb_stream(err.to_string());
        };

        let stream = match sample_format {
            SampleFormat::F32 => device.build_input_stream(
                config,
                move |data: &[f32], _: &cpal::InputCallbackInfo| {
                    on_samples(data, sample_rate_hz, channels);
                },
                err_fn,
                None,
            ),
            SampleFormat::I16 => {
                let mut scratch = Vec::<f32>::with_capacity(2048);
                device.build_input_stream(
                    config,
                    move |data: &[i16], _: &cpal::InputCallbackInfo| {
                        scratch.clear();
                        scratch.extend(data.iter().map(|&s| s.to_sample::<f32>()));
                        on_samples(&scratch, sample_rate_hz, channels);
                    },
                    err_fn,
                    None,
                )
            }
            SampleFormat::U16 => {
                let mut scratch = Vec::<f32>::with_capacity(2048);
                device.build_input_stream(
                    config,
                    move |data: &[u16], _: &cpal::InputCallbackInfo| {
                        scratch.clear();
                        scratch.extend(data.iter().map(|&s| s.to_sample::<f32>()));
                        on_samples(&scratch, sample_rate_hz, channels);
                    },
                    err_fn,
                    None,
                )
            }
            other => {
                return Err(SpeechError::AudioStream(format!(
                    "unsupported input sample format: {other:?}"
                )));
            }
        }
        .map_err(|e| SpeechError::AudioStream(e.to_string()))?;

        stream
            .play()
            .map_err(|e| SpeechError::AudioStream(e.to_string()))?;

        Ok((
            stream,
            CaptureFormat {
                device_id: resolved_id,
                device_name: resolved_name,
                sample_rate_hz,
                channels,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_input_devices_does_not_panic() {
        let _devices = list_input_devices();
    }

    #[cfg(feature = "native-audio")]
    #[test]
    fn capture_handle_is_send() {
        fn assert_send<T: Send>() {}
        assert_send::<AudioCaptureHandle>();
    }
}
