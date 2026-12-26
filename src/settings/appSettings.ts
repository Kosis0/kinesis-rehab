import { useCallback, useEffect, useState } from 'react';
import {
  loadCloudTtsSettings,
  saveCloudTtsSettings,
  type NeuralVoiceId,
  type VoiceEngineMode,
} from '../audio/cloudTtsClient';
import {
  loadVoiceCoachVerbosity,
  saveVoiceCoachVerbosity,
  type VoiceCoachVerbosity,
} from '../audio/workoutVoiceCoach';
import type { VisionDelegate, VisionTier } from '../vision/types';

export interface AppSettings {
  cameraDeviceId: string;
  trackingQuality: VisionTier;
  trackingHardware: VisionDelegate;
  enableGestures: boolean;
  voiceVerbosity: VoiceCoachVerbosity;
  voiceEngineMode: VoiceEngineMode;
  neuralVoiceId: NeuralVoiceId;
}

const STORAGE_KEY = 'kinesis-app-settings-v1';
export const APP_SETTINGS_EVENT = 'kinesis-app-settings-changed';
let memoryFallbackSettings: Partial<AppSettings> = {};

export function loadAppSettings(): AppSettings {
  const tts = loadCloudTtsSettings();
  const verbosity = loadVoiceCoachVerbosity();
  const fallback: AppSettings = {
    cameraDeviceId: '',
    trackingQuality: 'lite',
    trackingHardware: 'GPU',
    enableGestures: false,
    voiceVerbosity: verbosity,
    voiceEngineMode: tts.engineMode,
    neuralVoiceId: tts.voiceId,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        ...fallback,
        ...(memoryFallbackSettings.cameraDeviceId !== undefined
          ? { cameraDeviceId: memoryFallbackSettings.cameraDeviceId }
          : {}),
        ...(memoryFallbackSettings.trackingQuality !== undefined
          ? { trackingQuality: memoryFallbackSettings.trackingQuality }
          : {}),
        ...(memoryFallbackSettings.trackingHardware !== undefined
          ? { trackingHardware: memoryFallbackSettings.trackingHardware }
          : {}),
        ...(memoryFallbackSettings.enableGestures !== undefined
          ? { enableGestures: memoryFallbackSettings.enableGestures }
          : {}),
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      cameraDeviceId: typeof parsed.cameraDeviceId === 'string' ? parsed.cameraDeviceId : '',
      trackingQuality: parsed.trackingQuality === 'full' ? 'full' : 'lite',
      trackingHardware: parsed.trackingHardware === 'CPU' ? 'CPU' : 'GPU',
      enableGestures: parsed.enableGestures === true,
      voiceVerbosity: verbosity,
      voiceEngineMode: tts.engineMode,
      neuralVoiceId: tts.voiceId,
    };
  } catch {
    return {
      ...fallback,
      ...(memoryFallbackSettings.cameraDeviceId !== undefined
        ? { cameraDeviceId: memoryFallbackSettings.cameraDeviceId }
        : {}),
      ...(memoryFallbackSettings.trackingQuality !== undefined
        ? { trackingQuality: memoryFallbackSettings.trackingQuality }
        : {}),
      ...(memoryFallbackSettings.trackingHardware !== undefined
        ? { trackingHardware: memoryFallbackSettings.trackingHardware }
        : {}),
      ...(memoryFallbackSettings.enableGestures !== undefined
        ? { enableGestures: memoryFallbackSettings.enableGestures }
        : {}),
    };
  }
}

export function saveAppSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadAppSettings();
  const next: AppSettings = {
    ...current,
    ...patch,
  };

  if (patch.voiceVerbosity !== undefined) {
    saveVoiceCoachVerbosity(patch.voiceVerbosity);
  }
  if (patch.voiceEngineMode !== undefined || patch.neuralVoiceId !== undefined) {
    const existing = loadCloudTtsSettings();
    saveCloudTtsSettings({
      ...existing,
      ...(patch.voiceEngineMode !== undefined ? { engineMode: patch.voiceEngineMode } : {}),
      ...(patch.neuralVoiceId !== undefined ? { voiceId: patch.neuralVoiceId } : {}),
    });
  }

  memoryFallbackSettings = {
    cameraDeviceId: next.cameraDeviceId,
    trackingQuality: next.trackingQuality,
    trackingHardware: next.trackingHardware,
    enableGestures: next.enableGestures,
  };

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(memoryFallbackSettings),
      );
    } catch {
      // Ignore storage restrictions; memoryFallbackSettings keeps values for this tab.
    }
    window.dispatchEvent(new CustomEvent<AppSettings>(APP_SETTINGS_EVENT, { detail: next }));
  }

  return next;
}

export function resetAppSettings(): AppSettings {
  return saveAppSettings({
    cameraDeviceId: '',
    trackingQuality: 'lite',
    trackingHardware: 'GPU',
    enableGestures: false,
    voiceVerbosity: 'full',
    voiceEngineMode: 'local_os',
    neuralVoiceId: 'en-US-Chirp3-HD-Aoede',
  });
}

export function useAppSettings(): [AppSettings, (patch: Partial<AppSettings>) => void] {
  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());

  useEffect(() => {
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent<AppSettings>).detail;
      setSettings(detail ?? loadAppSettings());
    };
    const onStorage = (ev: StorageEvent) => {
      if (
        ev.key === null ||
        ev.key === STORAGE_KEY ||
        ev.key === 'kinesis-cloud-tts-v1' ||
        ev.key === 'kinesis-voice-coach-verbosity-v1'
      ) {
        setSettings(loadAppSettings());
      }
    };
    window.addEventListener(APP_SETTINGS_EVENT, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(APP_SETTINGS_EVENT, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const update = useCallback((patch: Partial<AppSettings>) => {
    const next = saveAppSettings(patch);
    setSettings(next);
  }, []);

  return [settings, update];
}
