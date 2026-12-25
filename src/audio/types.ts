export type VoiceCommand =
  | 'stop'
  | 'pause'
  | 'pain'
  | 'start'
  | 'next'
  | 'repeat'
  | 'calibrate'
  | 'resume'
  | 'reset';

export type VoiceCommandSource =
  | 'kws'
  | 'hotkey'
  | 'gesture'
  | 'simulated'
  | 'ui';

export interface VoiceCommandEvent {
  command: VoiceCommand;
  rawPhrase: string;
  confidence: number;
  latencyMs: number;
  source: VoiceCommandSource;
  tsMs: number;
}

export type SpeechBackendKind =
  | 'native_sherpa_kws'
  | 'native_energy_vad_only'
  | 'browser_fallback'
  | 'unavailable';

export type SpeechLifecycleState =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'speaking'
  | 'paused'
  | 'error';

export interface SpeechDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
  sampleRateHz: number;
  channels: number;
}

export interface SpeechModelCheck {
  id: string;
  filename: string;
  present: boolean;
  verified: boolean;
  extractedDirPresent: boolean;
  message: string;
}

export interface SpeechStatus {
  state: SpeechLifecycleState;
  backend: SpeechBackendKind;
  listening: boolean;
  muted: boolean;
  speaking: boolean;
  vadActive: boolean;
  echoSuppressed: boolean;
  micLevel01: number;
  inputDevice: string | null;
  modelsVerified: boolean;
  ttsAvailable: boolean;
  lastCommand: VoiceCommandEvent | null;
  error: string | null;
}

export type CuePriority = 'info' | 'form_correction' | 'fatigue_warning' | 'safety_pause';

export interface SpeechCueRequest {
  code: string;
  text: string;
  priority: CuePriority;
  interrupt?: boolean;
}

export type SonificationMode = 'harmonic' | 'minimal' | 'off';

export interface SonificationConfig {
  enabled: boolean;
  volume: number;
  mode: SonificationMode;
  baseFreqHz: number;
}

export interface SonificationFrame {
  angleDeg: number;
  restDeg: number;
  targetDeg: number;
  fsmState: string;
  holdProgress: number;
  suggestPause: boolean;
  hasCompensation: boolean;
}
