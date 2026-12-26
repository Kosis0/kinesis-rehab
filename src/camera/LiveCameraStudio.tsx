import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAccessibility } from '../accessibility/AccessibilityContext';
import { SonificationEngine } from '../audio/sonification';
import { SpeechBridge } from '../audio/speechBridge';
import type {
  SonificationConfig,
  SonificationMode,
  SpeechStatus,
  VoiceCommand,
  VoiceCommandEvent,
} from '../audio/types';
import {
  loadVoiceCoachVerbosity,
  saveVoiceCoachVerbosity,
  WorkoutVoiceCoach,
  type VoiceCoachVerbosity,
} from '../audio/workoutVoiceCoach';
import { buildPostSetKrSummary, loadClinicalStore, type DoseDecision } from '../clinical/clinicalLogic';
import { getExerciseGuide, type ExerciseGuide } from '../demo/exerciseGuides';
import type { DemoPersona } from '../demo/poseSynth';
import { ALL_PROTOCOLS, findProtocol } from '../demo/protocols';
import type { RedFlagResult, RedFlagScreen, RepSummary } from '../demo/types';
import { useKinesisWasm } from '../demo/useKinesisWasm';
import type { KinesisWasmModule } from '../demo/wasm';
import {
  completeCurrentRoutineItem,
  createRoutineProgress,
  findWorkoutRoutine,
  WORKOUT_ROUTINES,
  type RoutineExerciseItem,
  type RoutineSessionProgress,
  type WorkoutRoutine,
} from '../demo/workoutRoutines';
import {
  classifyCameraError,
  isCameraSupported,
  listVideoDevices,
  startCameraStream,
  startVideoFrameLoop,
  stopCameraStream,
  type CameraError,
} from '../vision/camera';
import type {
  ActiveSide,
  ModelLoadProgress,
  VisionDelegate,
  VisionFrameOutput,
  VisionTier,
  VisionWorkerError,
} from '../vision/types';
import { VisionClient } from '../vision/visionClient';
import { DualTaskOverlay } from './DualTaskOverlay';
import { ExercisePickerSheet } from './ExercisePickerSheet';
import { ExercisePreviewCard } from './ExercisePreviewCard';
import { useAppSettings } from '../settings/appSettings';
import { triggerHaptic } from '../utils/haptics';
import { useWorkoutWakeLock } from '../utils/wakeLock';
import {
  createInitialWorkoutState,
  finishWorkoutEarly,
  recordCompletedRep,
  resetToPreview,
  skipFramingToActive,
  skipRestToNextSet,
  startCameraWorkout,
  startPacedTimerWorkout,
  startVirtualWorkout,
  tickFramingReadiness,
  tickNoCameraPacer,
  tickRestTimer,
  type GuidedWorkoutState,
  type InitialWorkoutConfig,
  type WorkoutInputMode,
} from './guidedWorkoutState';
import { LandmarkSmoother } from './landmarkSmoother';
import {
  createOverlayRendererState,
  OPPOSITION_TARGETS,
  buildVirtualHandFrame,
  buildVirtualPoseFrame,
} from './overlayRenderer';
import { useOverlayCanvas } from './useOverlayCanvas';
import { PostSessionCheckInDialog } from './PostSessionCheckInDialog';
import { SessionSettingsDrawer } from './SessionSettingsDrawer';
import {
  AutoSideDetector,
  createReactivePacerState,
  evaluateSmartFramingReadiness,
  FineMotorRepBridge,
  ReactiveVelocityPacer,
  RepFeedbackCoach,
  type PostureSupportMode,
  type ReactivePacerState,
} from './smartTracking';
import {
  getProtocolsForMode,
  getStudioMode,
  inferModeForProtocol,
  type OverlayStyle,
  type StudioModeId,
  type StudioTheme,
} from './studioModes';
import type { CalibrationProgressState, RomPoint } from './telemetryTypes';
import { TenFootHudOverlay } from './TenFootHudOverlay';
import {
  createVelocityPacerState,
  type VelocityPacerState,
} from './velocityPacer';
import {
  BetweenExerciseTransitionOverlay,
  BetweenSetRestOverlay,
  BottomPhaseGuidePill,
  RoutineCompleteSummaryOverlay,
  WorkoutTopBar,
  type PhaseFeedbackBadge,
} from './WorkoutHudComponents';

export interface LiveCameraStudioProps {
  wasm?: KinesisWasmModule | null;
  theme: StudioTheme;
  initialProtocolId?: string;
  initialMode?: StudioModeId;
  initialPersona?: DemoPersona;
  initialRoutineId?: string;
  autoLaunch?: 'camera' | 'virtual' | 'paced_timer' | 'preview' | null;
  onAutoLaunchHandled?: () => void;
  onSessionLogged?: (decision: DoseDecision) => void;
  onOpenGlobalSettings?: () => void;
}

interface RoutineTransitionState {
  completedTitle: string;
  completedIndex: number;
  nextItem: RoutineExerciseItem;
  nextIndex: number;
}

type StageMode = 'standby' | 'camera' | 'virtual';

const HUD_THROTTLE_MS = 250;
const MAX_ROM_HISTORY = 160;
const VIRTUAL_TICK_MS = 1000 / 30;
const VOICE_VERBOSITY_CYCLE: readonly VoiceCoachVerbosity[] = ['full', 'minimal', 'muted'];
const ROUTINE_TRANSITION_COUNTDOWN_S = 12;

const CORE_PREWARM_PHRASES: readonly string[] = [
  'Great — starting in 3, 2, 1.',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Halfway there.',
  'Two more.',
  'One more — nice and steady.',
  'Set complete — nice steady work.',
  'Workout complete — great job today.',
  'Session paused for your comfort. Take a calm breath.',
];

function buildPrewarmPhrases(currentGuide: ExerciseGuide): string[] {
  return [
    currentGuide.phaseCues.setup,
    currentGuide.phaseCues.ascent,
    currentGuide.phaseCues.hold,
    currentGuide.phaseCues.descent,
    ...CORE_PREWARM_PHRASES,
  ];
}

/**
 * Downscale inference input to match Pose tensor size (256x256) while keeping
 * the visible `<video>` element crisp HD.
 */
function isMobileRuntime(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 0 && window.innerWidth < 1024)
  );
}

function getPreferredCaptureWidth(mode: StudioModeId, thermalStep = 0): number {
  const step = Math.max(0, Math.min(2, thermalStep));
  if (isMobileRuntime()) {
    // Match MediaPipe's internal 192x192 hand palm detector & 256x256 pose tensors directly on mobile
    if (mode === 'fine_motor') {
      return ([192, 160, 144] as const)[step]!;
    }
    return ([256, 224, 192] as const)[step]!;
  }
  if (mode === 'fine_motor' || mode === 'complete') {
    return ([320, 256, 224] as const)[step]!;
  }
  return ([320, 256, 192] as const)[step]!;
}

const INITIAL_RED_FLAGS: RedFlagScreen = {
  chest_pain_or_shortness_of_breath: false,
  severe_dizziness_or_vertigo: false,
  sharp_radiating_pain_or_new_numbness: false,
  acute_swelling_or_joint_locking: false,
};

const IDLE_CAL: CalibrationProgressState = {
  status: 'idle',
  collected: 0,
  target: 24,
};

function readInitialVolumeForProtocol(protocolId: string): {
  totalSets: number;
  repsPerSet: number;
  restDurationS: number;
} {
  const guide = getExerciseGuide(protocolId);
  try {
    const store = loadClinicalStore();
    if (store.currentDose.protocolId === protocolId) {
      return {
        totalSets: store.currentDose.sets,
        repsPerSet: store.currentDose.repsPerSet,
        restDurationS: store.currentDose.restBetweenSetsS,
      };
    }
  } catch {
    // Fallback to guide defaults.
  }
  return {
    totalSets: guide.defaultSets,
    repsPerSet: guide.defaultRepsPerSet,
    restDurationS: guide.defaultRestS,
  };
}

function buildCompensationPillMap(protocolId: string): Record<string, string> {
  const guide = getExerciseGuide(protocolId);
  const map: Record<string, string> = {};
  for (const [key, cue] of Object.entries(guide.compensationCues)) {
    map[key] = cue.shortPill;
  }
  return map;
}

export function LiveCameraStudio({
  wasm: wasmProp,
  theme,
  initialProtocolId,
  initialMode,
  initialPersona,
  initialRoutineId,
  autoLaunch = null,
  onAutoLaunchHandled,
  onSessionLogged,
  onOpenGlobalSettings,
}: LiveCameraStudioProps) {
  const lazyWasm = useKinesisWasm(wasmProp === undefined);
  const wasm = wasmProp ?? lazyWasm.wasm;
  const { settings: a11y } = useAccessibility();
  const calmMotionRef = useRef(a11y.calmMotion);
  calmMotionRef.current = a11y.calmMotion;
  const [appSettings] = useAppSettings();

  const initialRoutineObj = initialRoutineId ? findWorkoutRoutine(initialRoutineId) : null;
  const initialFirstRoutineItem = initialRoutineObj?.items[0] ?? null;
  const startProtoId =
    initialFirstRoutineItem?.protocolId ?? initialProtocolId ?? 'ortho_shoulder_abduction';

  // Multi-exercise Guided Routine state
  const [activeRoutine, setActiveRoutine] = useState<WorkoutRoutine | null>(initialRoutineObj);
  const [routineProgress, setRoutineProgress] = useState<RoutineSessionProgress | null>(() =>
    initialRoutineObj ? createRoutineProgress(initialRoutineObj) : null,
  );
  const [routineTransition, setRoutineTransition] = useState<RoutineTransitionState | null>(null);
  const [routineTransitionCountdown, setRoutineTransitionCountdown] = useState<number | null>(null);
  const [routineCompleteOpen, setRoutineCompleteOpen] = useState(false);

  const activeRoutineRef = useRef(activeRoutine);
  activeRoutineRef.current = activeRoutine;
  const routineProgressRef = useRef(routineProgress);
  routineProgressRef.current = routineProgress;
  const routineInputModeRef = useRef<WorkoutInputMode>('camera');

  const [studioMode, setStudioMode] = useState<StudioModeId>(
    initialMode ?? inferModeForProtocol(findProtocol(startProtoId)),
  );
  const [protocolId, setProtocolId] = useState<string>(startProtoId);
  const protocol = useMemo(() => findProtocol(protocolId), [protocolId]);
  const guide = useMemo(() => getExerciseGuide(protocol.id), [protocol.id]);
  const compensationPillMap = useMemo(() => buildCompensationPillMap(protocol.id), [protocol.id]);
  const modeDef = useMemo(() => getStudioMode(studioMode), [studioMode]);

  const [activeSide, setActiveSide] = useState<ActiveSide>(
    protocol.id === 'neuro_bilateral_arm_raise' ? 'bilateral' : 'left',
  );
  const [targetRomOverride, setTargetRomOverride] = useState<number | null>(null);
  const effectiveTargetRom = targetRomOverride ?? protocol.meta.fsm.target_deg;

  // Smart Tracking settings & state (initial posture synced from persisted onboarding preference)
  const [autoSideDetect] = useState(true);
  const [postureMode, setPostureMode] = useState<PostureSupportMode>(() => {
    try {
      return loadClinicalStore().preferredPosture;
    } catch {
      return 'auto';
    }
  });
  const [reactivePacer] = useState(true);
  const [detectedSeated, setDetectedSeated] = useState(false);
  const [tempFeedbackBadge, setTempFeedbackBadge] = useState<PhaseFeedbackBadge | null>(null);
  const [fineMotorProgress, setFineMotorProgress] = useState(0);
  const [lastSetKrSummary, setLastSetKrSummary] = useState<string | null>(null);
  const currentSetRepsRef = useRef<RepSummary[]>([]);

  const autoSideDetectRef = useRef(autoSideDetect);
  autoSideDetectRef.current = autoSideDetect;
  const postureModeRef = useRef(postureMode);
  postureModeRef.current = postureMode;
  const reactivePacerRef = useRef(reactivePacer);
  reactivePacerRef.current = reactivePacer;
  const detectedSeatedRef = useRef(detectedSeated);
  detectedSeatedRef.current = detectedSeated;
  const badgeTimerRef = useRef<number | null>(null);
  const fineMotorProgressRef = useRef(0);
  const lastFineMotorLabelRef = useRef('');

  const autoSideDetectorRef = useRef(new AutoSideDetector());
  const repFeedbackCoachRef = useRef(new RepFeedbackCoach());
  const reactivePacerEngineRef = useRef(new ReactiveVelocityPacer());
  const reactivePacerScratchRef = useRef<ReactivePacerState>(createReactivePacerState());
  const fineMotorBridgeRef = useRef(new FineMotorRepBridge());

  // 4-stage Guided Workout Player state
  const [workout, setWorkout] = useState<GuidedWorkoutState>(() =>
    createInitialWorkoutState(
      initialFirstRoutineItem
        ? {
            totalSets: initialFirstRoutineItem.sets,
            repsPerSet: initialFirstRoutineItem.repsPerSet,
            restDurationS: initialFirstRoutineItem.restS,
          }
        : readInitialVolumeForProtocol(startProtoId),
    ),
  );
  const workoutRef = useRef(workout);
  workoutRef.current = workout;

  // Stage & session controls
  const [stageMode, setStageMode] = useState<StageMode>('standby');
  const [mirrored, setMirrored] = useState(true);
  const [showOverlay, setShowOverlay] = useState(true);
  const [overlayStyle, setOverlayStyle] = useState<OverlayStyle>('guided');
  const [enableGestures, setEnableGestures] = useState(() => appSettings.enableGestures);
  const [paused, setPaused] = useState(false);
  const [safetyPaused, setSafetyPaused] = useState(false);
  const [safetyReason, setSafetyReason] = useState<string>('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [virtualPersona, setVirtualPersona] = useState<DemoPersona>(initialPersona ?? 'healthy');

  // Optional overlays & drawers
  const [tenFootMode, setTenFootMode] = useState(false);
  const [pacerEnabled, setPacerEnabled] = useState(true);
  const [dualTaskOpen, setDualTaskOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const [checkInOpen, setCheckInOpen] = useState(false);

  const pacerScratchRef = useRef<VelocityPacerState>(createVelocityPacerState());
  const pacerStartMsRef = useRef<number>(0);
  const [pacerHudState, setPacerHudState] = useState<VelocityPacerState | null>(null);
  const pacerEnabledRef = useRef(pacerEnabled);
  pacerEnabledRef.current = pacerEnabled;
  const hemineglectRef = useRef(a11y.hemineglect);
  hemineglectRef.current = a11y.hemineglect;

  // Framing guidance ref for Canvas2D overlay
  const framingInfoRef = useRef<{ ready: boolean; guidanceText: string }>({
    ready: false,
    guidanceText: 'Step into the outline so your shoulders are visible',
  });

  // Camera devices & errors
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => appSettings.cameraDeviceId);
  const activeCameraDeviceRef = useRef<string>(appSettings.cameraDeviceId);
  const [cameraError, setCameraError] = useState<CameraError | null>(null);
  const [workerError, setWorkerError] = useState<VisionWorkerError | null>(null);

  // Worker & model loading state (default to Fast `lite` for smooth FPS)
  const [loadProgress, setLoadProgress] = useState<ModelLoadProgress | null>(null);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [preferredTier, setPreferredTier] = useState<VisionTier>(() => appSettings.trackingQuality);
  const [preferredDelegate, setPreferredDelegate] = useState<VisionDelegate>(() => appSettings.trackingHardware);

  // Throttled HUD telemetry state (~4 Hz for continuous numbers; discrete events flush immediately)
  const [hudOutput, setHudOutput] = useState<VisionFrameOutput | null>(null);
  const [romHistory, setRomHistory] = useState<RomPoint[]>([]);
  const [reps, setReps] = useState<RepSummary[]>([]);
  const repsRef = useRef(reps);
  repsRef.current = reps;
  const [cueBanner, setCueBanner] = useState<{
    text: string;
    phaseLabel: string;
    tone: 'neutral' | 'teal' | 'amber' | 'rose';
  }>({
    text: guide.phaseCues.setup,
    phaseLabel: 'Ready',
    tone: 'neutral',
  });

  const [ikCal, setIkCal] = useState<CalibrationProgressState>(IDLE_CAL);
  const [redFlagOpen, setRedFlagOpen] = useState(false);
  const [redFlags, setRedFlags] = useState<RedFlagScreen>(INITIAL_RED_FLAGS);
  const [politeAnnouncement, setPoliteAnnouncement] = useState('');
  const [assertiveAnnouncement, setAssertiveAnnouncement] = useState('');

  // Audio, SpeechBridge & WorkoutVoiceCoach
  const sonificationRef = useRef<SonificationEngine | null>(null);
  const [sonificationConfig, setSonificationConfig] = useState<SonificationConfig>({
    enabled: true,
    mode: 'minimal',
    volume: 0.5,
    baseFreqHz: 220,
  });

  useEffect(() => {
    const engine = new SonificationEngine({
      enabled: true,
      mode: 'minimal',
      volume: 0.5,
    });
    sonificationRef.current = engine;
    setSonificationConfig(engine.getConfig());
    return () => {
      engine.dispose();
      if (sonificationRef.current === engine) {
        sonificationRef.current = null;
      }
    };
  }, []);

  const [voiceVerbosity, setVoiceVerbosity] = useState<VoiceCoachVerbosity>(() =>
    loadVoiceCoachVerbosity(),
  );
  const speechBridgeRef = useRef<SpeechBridge | null>(null);
  const voiceCoachRef = useRef<WorkoutVoiceCoach | null>(null);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>({
    state: 'idle',
    backend: 'browser_fallback',
    listening: false,
    muted: false,
    speaking: false,
    vadActive: false,
    echoSuppressed: false,
    micLevel01: 0,
    inputDevice: null,
    modelsVerified: false,
    ttsAvailable: false,
    lastCommand: null,
    error: null,
  });

  // DOM & Canvas2D refs
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const redFlagDialogRef = useRef<HTMLDialogElement | null>(null);
  const safetyDialogRef = useRef<HTMLDialogElement | null>(null);

  const stageSizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 960,
    height: 540,
    dpr: 1,
  });
  const stageVisibleRef = useRef(true);
  const rendererStateRef = useRef(createOverlayRendererState());
  const smootherRef = useRef(new LandmarkSmoother());
  const requestOverlayPaintRef = useRef<() => void>(() => {});
  const overlayDirtyRef = useRef(true);

  // Pipeline refs
  const visionClientRef = useRef<VisionClient | null>(null);
  const visionClientModeRef = useRef<'camera' | 'virtual' | null>(null);
  const visionReadyRef = useRef(false);
  const initGenRef = useRef(0);
  const cameraGenRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const stopVideoLoopRef = useRef<(() => void) | null>(null);
  const lastVideoTsMsRef = useRef(0);
  const pendingVideoTsRef = useRef(0);

  // Telemetry hot-path refs
  const latestOutputRef = useRef<VisionFrameOutput | null>(null);
  const romRingRef = useRef<RomPoint[]>([]);
  const romHeadRef = useRef(0);
  const romCountRef = useRef(0);
  const lastHudFlushMsRef = useRef(0);
  const lastFsmStateRef = useRef<string>('idle');
  const lastCompCountRef = useRef<number>(0);

  // Shadow refs for rAF & callbacks
  const protocolRef = useRef(protocol);
  protocolRef.current = protocol;
  const guideRef = useRef(guide);
  guideRef.current = guide;
  const compensationPillMapRef = useRef(compensationPillMap);
  compensationPillMapRef.current = compensationPillMap;
  const studioModeRef = useRef(studioMode);
  studioModeRef.current = studioMode;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const overlayStyleRef = useRef(overlayStyle);
  overlayStyleRef.current = overlayStyle;
  const enableGesturesRef = useRef(enableGestures);
  enableGesturesRef.current = enableGestures;
  const activeSideRef = useRef(activeSide);
  activeSideRef.current = activeSide;
  const targetRomRef = useRef(effectiveTargetRom);
  targetRomRef.current = effectiveTargetRom;
  const targetRomOverrideRef = useRef(targetRomOverride);
  targetRomOverrideRef.current = targetRomOverride;
  const stageModeRef = useRef(stageMode);
  stageModeRef.current = stageMode;
  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;
  const showOverlayRef = useRef(showOverlay);
  showOverlayRef.current = showOverlay;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const safetyPausedRef = useRef(safetyPaused);
  safetyPausedRef.current = safetyPaused;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const virtualPersonaRef = useRef(virtualPersona);
  virtualPersonaRef.current = virtualPersona;
  const preferredTierRef = useRef(preferredTier);
  preferredTierRef.current = preferredTier;
  const preferredDelegateRef = useRef(preferredDelegate);
  preferredDelegateRef.current = preferredDelegate;

  const announce = useCallback((message: string, urgency: 'polite' | 'assertive' = 'polite') => {
    if (!message) return;
    if (urgency === 'assertive') {
      setAssertiveAnnouncement('');
      queueMicrotask(() => setAssertiveAnnouncement(message));
    } else {
      setPoliteAnnouncement('');
      queueMicrotask(() => setPoliteAnnouncement(message));
    }
  }, []);

  const snapshotRomHistory = useCallback((): RomPoint[] => {
    const ring = romRingRef.current;
    const count = romCountRef.current;
    const head = romHeadRef.current;
    if (count === 0) return [];
    if (count < MAX_ROM_HISTORY || head === 0) return ring.slice(0, count);
    const ordered = new Array<RomPoint>(count);
    const tailLen = count - head;
    for (let i = 0; i < tailLen; i += 1) ordered[i] = ring[head + i]!;
    for (let i = 0; i < head; i += 1) ordered[tailLen + i] = ring[i]!;
    return ordered;
  }, []);

  const refreshDevices = useCallback(async () => {
    const list = await listVideoDevices();
    setSelectedDeviceId((prev) => {
      if (prev && list.some((d) => d.deviceId === prev)) return prev;
      return list[0]?.deviceId ?? '';
    });
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    void refreshDevices();
    return () => mq.removeEventListener('change', sync);
  }, [refreshDevices]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const dialog = redFlagDialogRef.current;
    if (!dialog) return;
    if (redFlagOpen && !dialog.open) dialog.showModal();
    else if (!redFlagOpen && dialog.open) dialog.close();
  }, [redFlagOpen]);

  const showLiveStageForDialog = workout.stage !== 'preview';
  useEffect(() => {
    const dialog = safetyDialogRef.current;
    if (!dialog) return;
    if (safetyPaused && showLiveStageForDialog && !dialog.open) dialog.showModal();
    else if ((!safetyPaused || !showLiveStageForDialog) && dialog.open) dialog.close();
  }, [safetyPaused, showLiveStageForDialog]);

  const showTempFeedbackBadge = useCallback(
    (text: string, tone: 'teal' | 'amber' | 'neutral' = 'teal', durationMs = 4500) => {
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
        badgeTimerRef.current = null;
      }
      setTempFeedbackBadge({ text, tone });
      badgeTimerRef.current = window.setTimeout(() => {
        badgeTimerRef.current = null;
        setTempFeedbackBadge(null);
      }, durationMs);
    },
    [],
  );

  const resetSmartTrackers = useCallback(() => {
    autoSideDetectorRef.current.reset();
    repFeedbackCoachRef.current.reset();
    reactivePacerEngineRef.current.reset();
    fineMotorBridgeRef.current.reset();
    fineMotorProgressRef.current = 0;
    lastFineMotorLabelRef.current = '';
    setFineMotorProgress(0);
  }, []);

  const prewarmSessionVoice = useCallback(
    (targetGuide: ExerciseGuide) => {
      const bridge = speechBridgeRef.current;
      if (!bridge) return;
      void bridge.prewarmPhrases(buildPrewarmPhrases(targetGuide)).catch(() => {});
    },
    [],
  );

  // Flush ROM sparkline snapshot whenever the Settings drawer opens
  useEffect(() => {
    if (settingsOpen) {
      setRomHistory(snapshotRomHistory());
    }
  }, [settingsOpen, snapshotRomHistory]);

  const redFlagResult = useMemo<RedFlagResult | null>(() => {
    if (!wasm) return null;
    try {
      return wasm.check_red_flags(redFlags) as RedFlagResult;
    } catch {
      return null;
    }
  }, [wasm, redFlags]);

  const clearTelemetryState = useCallback(() => {
    latestOutputRef.current = null;
    romRingRef.current = [];
    romHeadRef.current = 0;
    romCountRef.current = 0;
    currentSetRepsRef.current = [];
    lastFsmStateRef.current = 'idle';
    lastCompCountRef.current = 0;
    rendererStateRef.current = createOverlayRendererState();
    smootherRef.current.reset();
    resetSmartTrackers();
    setHudOutput(null);
    setRomHistory([]);
    setReps([]);
    setIkCal(IDLE_CAL);
    requestOverlayPaintRef.current();
  }, [resetSmartTrackers]);

  const enterSafetyPause = useCallback(
    (reason: string, spokenText?: string) => {
      setSafetyPaused(true);
      setPaused(true);
      setSafetyReason(reason);
      setCueBanner({ text: reason, phaseLabel: 'Paused', tone: 'rose' });
      sonificationRef.current?.silence();
      sonificationRef.current?.playSafetyPause();
      triggerHaptic('safety', { disabled: calmMotionRef.current });
      announce(reason, 'assertive');
      voiceCoachRef.current?.speakSafetyPause(
        spokenText ?? 'Session paused for your comfort. Take a calm breath.',
      );
    },
    [announce],
  );

  const resumeFromPause = useCallback(() => {
    sonificationRef.current?.unlock();
    voiceCoachRef.current?.clearSafetyPause();
    reactivePacerEngineRef.current.reset();
    setSafetyPaused(false);
    setPaused(false);
    setSafetyReason('');
    setCueBanner({
      text: guideRef.current.phaseCues.ascent,
      phaseLabel: 'Ready',
      tone: 'teal',
    });
    announce('Tracking resumed.');
  }, [announce]);

  const disposeVisionClient = useCallback(() => {
    initGenRef.current += 1;
    visionReadyRef.current = false;
    visionClientModeRef.current = null;
    pendingVideoTsRef.current = 0;
    if (visionClientRef.current) {
      visionClientRef.current.dispose();
      visionClientRef.current = null;
    }
    setIsLoadingModels(false);
    setLoadProgress(null);
  }, []);

  const handleSetCompletedOrWorkoutDone = useCallback(
    (res: { setCompleted: boolean; workoutCompleted: boolean; totalRepsInExercise: number }) => {
      if (res.workoutCompleted) {
        sonificationRef.current?.silence();
        resetSmartTrackers();

        const routine = activeRoutineRef.current;
        const progress = routineProgressRef.current;
        if (routine && progress) {
          const curReps = repsRef.current;
          const exercisePeakRom =
            curReps.length > 0
              ? Math.max(...curReps.map((r) => r.peak_rom_deg))
              : latestOutputRef.current?.poseResult?.telemetry?.primary_angle_deg ?? 0;

          const completedIdx = progress.currentItemIndex;
          const outcome = completeCurrentRoutineItem(progress, routine, {
            repsCompleted: Math.max(1, res.totalRepsInExercise),
            peakRomDeg: exercisePeakRom,
          });
          routineProgressRef.current = outcome.progress;
          setRoutineProgress(outcome.progress);

          if (!outcome.routineCompleted && outcome.nextItem) {
            voiceCoachRef.current?.resetSet();
            const nextGuide = getExerciseGuide(outcome.nextItem.protocolId);
            if (voiceCoachRef.current?.getVerbosity() !== 'muted' && !safetyPausedRef.current) {
              void speechBridgeRef.current?.speakCue({
                code: `routine_next_${outcome.nextItem.protocolId}`,
                text: `Great work — next up is ${nextGuide.plainTitle}.`,
                priority: 'info',
              });
            }
            setRoutineTransition({
              completedTitle: guideRef.current.plainTitle,
              completedIndex: completedIdx,
              nextItem: outcome.nextItem,
              nextIndex: outcome.progress.currentItemIndex,
            });
            setRoutineTransitionCountdown(ROUTINE_TRANSITION_COUNTDOWN_S);
            announce(`Exercise complete. Next up is ${nextGuide.plainTitle}.`);
            return;
          }

          voiceCoachRef.current?.speakWorkoutComplete();
          triggerHaptic('set_complete', { disabled: calmMotionRef.current });
          setRoutineTransition(null);
          setRoutineTransitionCountdown(null);
          setRoutineCompleteOpen(true);
          announce(`${routine.title} complete — great work today.`);
          return;
        }

        voiceCoachRef.current?.speakWorkoutComplete();
        triggerHaptic('set_complete', { disabled: calmMotionRef.current });
        setCheckInOpen(true);
        announce('Workout complete — great job today.');
      } else if (res.setCompleted) {
        sonificationRef.current?.silence();
        triggerHaptic('set_complete', { disabled: calmMotionRef.current });
        const kr = buildPostSetKrSummary(
          currentSetRepsRef.current,
          workoutRef.current.repsPerSet,
          targetRomRef.current,
        );
        setLastSetKrSummary(kr);
        currentSetRepsRef.current = [];
        resetSmartTrackers();
        voiceCoachRef.current?.resetSet();
        voiceCoachRef.current?.speakRestStarted(workoutRef.current.restDurationS);
        announce(kr ?? 'Set complete. Rest briefly before the next set.');
      }
    },
    [announce, resetSmartTrackers],
  );

  const ensureVisionClient = useCallback(
    (targetMode: 'camera' | 'virtual'): VisionClient => {
      if (visionClientRef.current && visionClientModeRef.current === targetMode) {
        return visionClientRef.current;
      }

      disposeVisionClient();
      const gen = ++initGenRef.current;
      const syntheticOnly = targetMode === 'virtual';
      visionClientModeRef.current = targetMode;
      visionReadyRef.current = false;
      setWorkerError(null);
      setIsLoadingModels(!syntheticOnly);
      if (!syntheticOnly) {
        setLoadProgress({
          stage: 'verifying',
          verifiedCount: 0,
          totalCount: 4,
          message: 'Preparing local movement tracking…',
        });
      }

      const client = new VisionClient({
        onProgress: (progress) => {
          if (gen !== initGenRef.current) return;
          setLoadProgress(progress);
        },
        onReady: (info) => {
          if (gen !== initGenRef.current) return;
          visionReadyRef.current = true;
          setIsLoadingModels(false);
          setLoadProgress(null);
          setPreferredDelegate(info.delegate);
          setPreferredTier(info.tier);
          setCueBanner({
            text: guideRef.current.phaseCues.setup,
            phaseLabel: syntheticOnly ? 'Ready' : 'Find Your Frame',
            tone: 'teal',
          });
          announce(syntheticOnly ? 'Virtual preview ready.' : 'Live tracking ready.');
        },
        onResult: (output) => {
          if (gen !== initGenRef.current) return;
          const now = performance.now();
          latestOutputRef.current = output;

          smootherRef.current.ingest(output.overlay, now, output.metrics.inferenceMs);
          overlayDirtyRef.current = true;

          // Zero-idle-gap latest-frame coalescing
          if (
            stageModeRef.current === 'camera' &&
            visionReadyRef.current &&
            pendingVideoTsRef.current > 0 &&
            !pausedRef.current
          ) {
            const queuedTs = pendingVideoTsRef.current;
            pendingVideoTsRef.current = 0;
            queueMicrotask(() => {
              if (gen !== initGenRef.current || stageModeRef.current !== 'camera') return;
              if (pausedRef.current) return;
              const vid = videoRef.current;
              const activeClient = visionClientRef.current;
              if (!vid || !activeClient || !visionReadyRef.current || activeClient.isInFlight) return;
              if (vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) return;
              const safeTs = queuedTs > lastVideoTsMsRef.current ? queuedTs : lastVideoTsMsRef.current + 1;
              lastVideoTsMsRef.current = safeTs;
              activeClient.submitVideoFrame(vid, safeTs);
            });
          }

          const curWorkout = workoutRef.current;
          const telemetry = output.poseResult?.telemetry ?? null;
          const activeMod = studioModeRef.current;
          const curGuide = guideRef.current;
          let hasDiscreteEvent = false;

          // Handle Framing Stage auto-start countdown (with forgiving seated desk/couch mode)
          if (curWorkout.stage === 'framing') {
            const readiness = evaluateSmartFramingReadiness(
              activeMod,
              output,
              postureModeRef.current,
              protocolRef.current.id,
              mirroredRef.current,
            );
            if (readiness.detectedSeated !== detectedSeatedRef.current) {
              detectedSeatedRef.current = readiness.detectedSeated;
              setDetectedSeated(readiness.detectedSeated);
            }
            framingInfoRef.current = {
              ready: readiness.isReady,
              guidanceText: readiness.guidanceText,
            };
            const framingTick = tickFramingReadiness(
              curWorkout,
              readiness.isReady,
              now,
              3000,
            );
            if (framingTick.state !== curWorkout) {
              workoutRef.current = framingTick.state;
              setWorkout(framingTick.state);
            }
            if (framingTick.startedCountdown) {
              triggerHaptic('tick', { disabled: calmMotionRef.current });
              voiceCoachRef.current?.speakCountdownStart();
              announce('Great framing — starting in 3, 2, 1.');
            } else if (framingTick.completedCountdown) {
              triggerHaptic('set_complete', { disabled: calmMotionRef.current });
              sonificationRef.current?.playCalibrationDone();
              setCueBanner({
                text: curGuide.phaseCues.ascent,
                phaseLabel: 'Lift',
                tone: 'teal',
              });
              announce('Starting exercise now.');
            } else if (!readiness.isReady) {
              voiceCoachRef.current?.speakFramingNudge(readiness.guidanceText, Date.now());
            }
            if (now - lastHudFlushMsRef.current >= HUD_THROTTLE_MS) {
              lastHudFlushMsRef.current = now;
              setHudOutput(output);
            }
            return;
          }

          // Ignore rep/form tracking while resting or completed
          if (curWorkout.stage !== 'active') {
            return;
          }

          // Auto-Detect Side: switch seamlessly when user lifts the opposite limb
          if (
            autoSideDetectRef.current &&
            output.poseResult &&
            !pausedRef.current &&
            !safetyPausedRef.current
          ) {
            const nextDetectedSide = autoSideDetectorRef.current.evaluate(
              protocolRef.current.id,
              protocolRef.current.meta.bilateral,
              activeSideRef.current,
              output.poseResult,
              now,
              output.overlay,
            );
            if (nextDetectedSide && nextDetectedSide !== activeSideRef.current) {
              hasDiscreteEvent = true;
              activeSideRef.current = nextDetectedSide;
              setActiveSide(nextDetectedSide);
              visionClientRef.current?.setSide(nextDetectedSide);
              repFeedbackCoachRef.current.reset();
              reactivePacerEngineRef.current.reset();
              const sideLabel = nextDetectedSide === 'right' ? 'Right' : 'Left';
              showTempFeedbackBadge(`Auto-detected: ${sideLabel} side`, 'teal', 4800);
              announce(`Auto-detected ${sideLabel} side.`);
              if (voiceCoachRef.current?.getVerbosity() !== 'muted') {
                void speechBridgeRef.current?.speakCue({
                  code: `auto_side_${nextDetectedSide}`,
                  text: `Switched to your ${nextDetectedSide} side.`,
                  priority: 'info',
                });
              }
            }
          }

          if (output.completedRep) {
            hasDiscreteEvent = true;
            rendererStateRef.current.repPulseStartMs = now;
            currentSetRepsRef.current.push(output.completedRep);
            setReps((prev) =>
              prev.length >= 500 ? [...prev.slice(-499), output.completedRep!] : [...prev, output.completedRep!],
            );
            sonificationRef.current?.playRepComplete();
            triggerHaptic('rep', { disabled: calmMotionRef.current });

            const eccentricCollapse = output.completedRep.trajectory_quality.eccentric_collapse;
            const repResult = recordCompletedRep(curWorkout);
            workoutRef.current = repResult.state;
            setWorkout(repResult.state);

            if (!repResult.workoutCompleted) {
              voiceCoachRef.current?.onRepCompleted({
                repInSet: repResult.state.stage === 'rest' ? curWorkout.repsPerSet : repResult.state.repInSet,
                repsPerSet: curWorkout.repsPerSet,
                setIndex: curWorkout.currentSet,
                totalSets: curWorkout.totalSets,
                eccentricCollapse,
                isFinalExercise: false,
              });
            }

            if (repResult.setCompleted || repResult.workoutCompleted) {
              handleSetCompletedOrWorkoutDone({
                setCompleted: repResult.setCompleted,
                workoutCompleted: repResult.workoutCompleted,
                totalRepsInExercise: repResult.state.totalRepsCompleted,
              });
            } else {
              setCueBanner({
                text: eccentricCollapse
                  ? 'Lower slowly with smooth control on the next rep.'
                  : 'Nice steady rep — breathe and reset.',
                phaseLabel: 'Complete',
                tone: eccentricCollapse ? 'amber' : 'teal',
              });
              announce(`Rep ${repResult.state.repInSet} completed.`);
            }
          }

          const firstHand = output.hands[0]?.result;
          if (firstHand && firstHand.tap_finger !== null) {
            hasDiscreteEvent = true;
            const tipDef = OPPOSITION_TARGETS[firstHand.tap_finger];
            rendererStateRef.current.tapPulseStartMs = now;
            if (tipDef) rendererStateRef.current.tapPulseTipIdx = tipDef.tipIdx;
            sonificationRef.current?.playOppositionTap(firstHand.tap_finger);
          }

          // Fine-Motor Rep Bridge: real rep & set counting for thumb opposition & grip extension
          if (activeMod === 'fine_motor' && !pausedRef.current && !safetyPausedRef.current) {
            const fineRes = fineMotorBridgeRef.current.update(
              protocolRef.current.id,
              firstHand ?? null,
              now,
            );
            fineMotorProgressRef.current = fineRes.progress01;
            if (fineRes.completedRep) {
              hasDiscreteEvent = true;
              rendererStateRef.current.repPulseStartMs = now;
              sonificationRef.current?.playRepComplete();
              triggerHaptic('rep', { disabled: calmMotionRef.current });
              const repResult = recordCompletedRep(curWorkout);
              workoutRef.current = repResult.state;
              setWorkout(repResult.state);
              if (!repResult.workoutCompleted) {
                voiceCoachRef.current?.onRepCompleted({
                  repInSet:
                    repResult.state.stage === 'rest'
                      ? curWorkout.repsPerSet
                      : repResult.state.repInSet,
                  repsPerSet: curWorkout.repsPerSet,
                  setIndex: curWorkout.currentSet,
                  totalSets: curWorkout.totalSets,
                  isFinalExercise: false,
                });
              }
              if (repResult.setCompleted || repResult.workoutCompleted) {
                handleSetCompletedOrWorkoutDone({
                  setCompleted: repResult.setCompleted,
                  workoutCompleted: repResult.workoutCompleted,
                  totalRepsInExercise: repResult.state.totalRepsCompleted,
                });
              } else {
                setCueBanner({
                  text: fineRes.label,
                  phaseLabel: 'Complete',
                  tone: 'teal',
                });
                announce(`Rep ${repResult.state.repInSet} completed.`);
              }
            } else if (fineRes.label !== lastFineMotorLabelRef.current) {
              lastFineMotorLabelRef.current = fineRes.label;
              setCueBanner({
                text: fineRes.label,
                phaseLabel:
                  fineRes.phase === 'holding'
                    ? 'Hold'
                    : fineRes.phase === 'descending'
                      ? 'Open'
                      : fineRes.phase === 'ascending'
                        ? 'Move'
                        : 'Ready',
                tone: fineRes.phase === 'holding' ? 'teal' : 'neutral',
              });
            }
          }

          if (output.gestureEvent && enableGesturesRef.current) {
            hasDiscreteEvent = true;
            speechBridgeRef.current?.dispatchGesture(output.gestureEvent);
          }

          const isPoseDriven = activeMod !== 'fine_motor';

          // Rep Feedback Coach: gentle "why didn't that count?" guidance
          if (
            isPoseDriven &&
            telemetry &&
            protocolRef.current.meta.fsm.target_deg > 0 &&
            !pausedRef.current &&
            !safetyPausedRef.current
          ) {
            const diagnosis = repFeedbackCoachRef.current.update({
              fsmState: telemetry.fsm_state,
              angleDeg: telemetry.primary_angle_deg,
              targetDeg: targetRomRef.current,
              restDeg: protocolRef.current.meta.fsm.rest_max_deg,
              holdProgress: telemetry.hold_progress,
              minRepMs: protocolRef.current.meta.fsm.min_rep_ms,
              completedRep: Boolean(output.completedRep),
              nowMs: now,
            });
            if (diagnosis) {
              hasDiscreteEvent = true;
              showTempFeedbackBadge(diagnosis.shortPill, 'amber', 4500);
              setCueBanner({
                text: diagnosis.message,
                phaseLabel: 'Quick Tip',
                tone: 'amber',
              });
              voiceCoachRef.current?.onFormCorrection(
                `rep_diag_${diagnosis.code}`,
                diagnosis.message,
                Date.now(),
              );
            }
          }

          const comps = telemetry?.active_compensations ?? [];
          if (comps.length > 0 && lastCompCountRef.current === 0 && !safetyPausedRef.current) {
            hasDiscreteEvent = true;
            const compKey = comps[0]!.toLowerCase().replace(/[^a-z0-9]+/g, '_');
            const guideComp = curGuide.compensationCues[compKey];
            const firstCue = telemetry?.cues.find((c) => c.priority === 'form_correction');
            const spoken =
              guideComp?.spoken ??
              firstCue?.message ??
              'Keep your posture tall and relaxed.';
            sonificationRef.current?.playCompensationCue();
            setCueBanner({
              text: guideComp?.shortPill ?? spoken,
              phaseLabel: 'Form Tip',
              tone: 'amber',
            });
            voiceCoachRef.current?.onFormCorrection(compKey, spoken, Date.now());
          } else if (comps.length === 0 && lastCompCountRef.current > 0 && !safetyPausedRef.current) {
            hasDiscreteEvent = true;
            setCueBanner({ text: 'Clean alignment.', phaseLabel: 'Steady', tone: 'teal' });
          }
          lastCompCountRef.current = comps.length;

          if (telemetry && telemetry.fsm_state !== lastFsmStateRef.current) {
            hasDiscreteEvent = true;
            lastFsmStateRef.current = telemetry.fsm_state;
            if (!safetyPausedRef.current) {
              voiceCoachRef.current?.onPhaseChange(
                telemetry.fsm_state,
                curWorkout.repInSet,
                curGuide.phaseCues,
              );
              if (comps.length === 0) {
                if (telemetry.fsm_state === 'ascending') {
                  setCueBanner({ text: curGuide.phaseCues.ascent, phaseLabel: 'Lift', tone: 'neutral' });
                } else if (telemetry.fsm_state === 'holding') {
                  setCueBanner({ text: curGuide.phaseCues.hold, phaseLabel: 'Hold', tone: 'teal' });
                } else if (telemetry.fsm_state === 'descending') {
                  setCueBanner({ text: curGuide.phaseCues.descent, phaseLabel: 'Lower', tone: 'neutral' });
                } else {
                  setCueBanner({ text: curGuide.phaseCues.ascent, phaseLabel: 'Ready', tone: 'neutral' });
                }
              }
            }
          }

          if (isPoseDriven && telemetry && !pausedRef.current && !safetyPausedRef.current) {
            sonificationRef.current?.update({
              angleDeg: telemetry.primary_angle_deg,
              restDeg: protocolRef.current.meta.fsm.rest_max_deg,
              targetDeg: targetRomRef.current,
              fsmState: telemetry.fsm_state,
              holdProgress: telemetry.hold_progress,
              hasCompensation: comps.length > 0,
              suggestPause: false,
            });
          } else {
            sonificationRef.current?.silence();
          }

          // Store angle samples in zero-allocation circular buffer
          if (telemetry && !pausedRef.current && !safetyPausedRef.current) {
            const ring = romRingRef.current;
            const pt: RomPoint = {
              primary: telemetry.primary_angle_deg,
              secondary: telemetry.secondary_angle_deg,
            };
            if (romCountRef.current < MAX_ROM_HISTORY) {
              ring.push(pt);
              romCountRef.current += 1;
            } else {
              const head = romHeadRef.current;
              ring[head] = pt;
              romHeadRef.current = (head + 1) % MAX_ROM_HISTORY;
            }
          }

          // Throttle continuous React HUD flushes to 4 Hz (250 ms); never slice sparkline unless drawer is open
          if (hasDiscreteEvent || now - lastHudFlushMsRef.current >= HUD_THROTTLE_MS) {
            lastHudFlushMsRef.current = now;
            setHudOutput(output);
            if (activeMod === 'fine_motor') {
              setFineMotorProgress(fineMotorProgressRef.current);
            }
            if (pacerEnabledRef.current) {
              setPacerHudState(
                reactivePacerRef.current
                  ? { ...reactivePacerScratchRef.current }
                  : { ...pacerScratchRef.current },
              );
            }
            if (settingsOpenRef.current && telemetry) {
              setRomHistory(snapshotRomHistory());
            }
          }
        },
        onCalibrationIk: (ev) => {
          if (gen !== initGenRef.current) return;
          setIkCal({
            status: ev.status,
            collected: ev.collected,
            target: ev.target,
            message: ev.message,
          });
          if (ev.status === 'done') {
            sonificationRef.current?.playCalibrationDone();
            setCueBanner({ text: 'Body calibration saved.', phaseLabel: 'Ready', tone: 'teal' });
            announce('Body calibration complete.');
          }
        },
        onThermalStepDown: ({ thermal }) => {
          if (gen !== initGenRef.current) return;
          setPreferredTier(thermal.tier);
          const nextWidth = getPreferredCaptureWidth(studioModeRef.current, thermal.resolutionIndex);
          visionClientRef.current?.setInferenceWidth(nextWidth);
        },
        onDelegateFallback: ({ to }) => {
          if (gen !== initGenRef.current) return;
          setPreferredDelegate(to);
        },
        onError: (err) => {
          if (gen !== initGenRef.current) return;
          if (!err.recoverable) {
            setIsLoadingModels(false);
            setWorkerError(err);
            announce(`Vision engine error: ${err.message}`, 'assertive');
          }
        },
      });

      client.setInferenceWidth(getPreferredCaptureWidth(studioModeRef.current, 0));
      visionClientRef.current = client;
      client.init({
        protocolJson: protocolRef.current.raw,
        modality: studioModeRef.current,
        activeSide: activeSideRef.current,
        preferredTier: preferredTierRef.current,
        preferredDelegate: preferredDelegateRef.current,
        enableGestures: enableGesturesRef.current,
        modelsBaseUrl: '/models',
        verifyChecksums: true,
        targetRomOverride: targetRomOverrideRef.current,
        syntheticOnly,
      });

      return client;
    },
    [
      announce,
      disposeVisionClient,
      handleSetCompletedOrWorkoutDone,
      showTempFeedbackBadge,
      snapshotRomHistory,
    ],
  );

  const stopCameraTracks = useCallback(() => {
    cameraGenRef.current += 1;
    pendingVideoTsRef.current = 0;
    if (stopVideoLoopRef.current) {
      stopVideoLoopRef.current();
      stopVideoLoopRef.current = null;
    }
    if (streamRef.current) {
      stopCameraStream(streamRef.current);
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopSession = useCallback(() => {
    stopCameraTracks();
    sonificationRef.current?.silence();
    void speechBridgeRef.current?.cancelSpeech();
    voiceCoachRef.current?.resetSession();
    disposeVisionClient();
    clearTelemetryState();
    setStageMode('standby');
    setPaused(false);
    setSafetyPaused(false);
    setWorkerError(null);
    setRoutineTransition(null);
    setRoutineTransitionCountdown(null);
    setRoutineCompleteOpen(false);
    if (activeRoutineRef.current) {
      const firstItem = activeRoutineRef.current.items[0];
      const resetProg = createRoutineProgress(activeRoutineRef.current);
      routineProgressRef.current = resetProg;
      setRoutineProgress(resetProg);
      if (firstItem) {
        const firstProto = findProtocol(firstItem.protocolId);
        const firstMode = inferModeForProtocol(firstProto);
        setStudioMode(firstMode);
        setProtocolId(firstProto.id);
        setActiveSide(firstProto.id === 'neuro_bilateral_arm_raise' ? 'bilateral' : 'left');
        setWorkout(
          createInitialWorkoutState({
            totalSets: firstItem.sets,
            repsPerSet: firstItem.repsPerSet,
            restDurationS: firstItem.restS,
          }),
        );
      } else {
        setWorkout((prev) => resetToPreview(prev));
      }
    } else {
      setWorkout((prev) => resetToPreview(prev));
    }
    setCueBanner({
      text: guideRef.current.phaseCues.setup,
      phaseLabel: 'Ready',
      tone: 'neutral',
    });
    announce('Returned to exercise preview.');
  }, [announce, clearTelemetryState, disposeVisionClient, stopCameraTracks]);

  const startCamera = useCallback(
    async (deviceIdOverride?: string, volumeOverride?: InitialWorkoutConfig) => {
      sonificationRef.current?.unlock();
      voiceCoachRef.current?.resetSession();
      setCameraError(null);
      setWorkerError(null);
      setRoutineTransition(null);
      setRoutineTransitionCountdown(null);
      setRoutineCompleteOpen(false);
      routineInputModeRef.current = 'camera';

      if (!isCameraSupported()) {
        setCameraError({
          code: 'not_supported',
          message: 'Camera capture is not available in this browser context.',
        });
        return;
      }

      stopCameraTracks();
      const camGen = ++cameraGenRef.current;
      clearTelemetryState();
      setPaused(false);
      setSafetyPaused(false);
      framingInfoRef.current = {
        ready: false,
        guidanceText:
          studioModeRef.current === 'fine_motor'
            ? 'Bring your open hand into view'
            : postureModeRef.current === 'seated_desk'
              ? 'Sit comfortably so your shoulders and arms show in frame'
              : 'Step into the outline so your shoulders are visible',
      };
      setWorkout((prev) =>
        startCameraWorkout(
          volumeOverride ? createInitialWorkoutState(volumeOverride) : prev,
        ),
      );
      setStageMode('camera');
      prewarmSessionVoice(guideRef.current);
      voiceCoachRef.current?.speakSetup(guideRef.current.phaseCues.setup, Date.now());

      try {
        const mobile = isMobileRuntime();
        const isHandMode = studioModeRef.current === 'fine_motor';
        const chosenDeviceId = deviceIdOverride ?? (selectedDeviceId || undefined);
        activeCameraDeviceRef.current = chosenDeviceId ?? '';
        const stream = await startCameraStream({
          deviceId: chosenDeviceId,
          width: mobile ? (isHandMode ? 480 : 640) : 1280,
          height: mobile ? (isHandMode ? 360 : 480) : 720,
          frameRate: 30,
        });
        if (camGen !== cameraGenRef.current) {
          stopCameraStream(stream);
          return;
        }
        streamRef.current = stream;
        void refreshDevices();

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        if (camGen !== cameraGenRef.current) {
          stopCameraStream(stream);
          return;
        }

        ensureVisionClient('camera');

        if (video) {
          lastVideoTsMsRef.current = 0;
          stopVideoLoopRef.current = startVideoFrameLoop(video, (tsMs) => {
            const client = visionClientRef.current;
            if (!client || !visionReadyRef.current || stageModeRef.current !== 'camera') return;
            if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;
            if (pausedRef.current) return;
            // Pace neural-net submissions to <= ~24 Hz on mobile to keep UI & video silky-smooth
            if (mobile && tsMs - lastVideoTsMsRef.current < 42) return;
            const safeTs = tsMs > lastVideoTsMsRef.current ? tsMs : lastVideoTsMsRef.current + 1;
            const accepted = client.submitVideoFrame(video, safeTs);
            if (accepted) {
              lastVideoTsMsRef.current = safeTs;
              pendingVideoTsRef.current = 0;
            } else {
              pendingVideoTsRef.current = safeTs;
            }
          });
        }
      } catch (err) {
        if (camGen !== cameraGenRef.current) return;
        const classified = classifyCameraError(err);
        stopCameraTracks();
        disposeVisionClient();
        setStageMode('standby');
        setWorkout((prev) => resetToPreview(prev));
        setCameraError(classified);
        announce(`Camera error: ${classified.message}`, 'assertive');
      }
    },
    [
      announce,
      clearTelemetryState,
      disposeVisionClient,
      ensureVisionClient,
      prewarmSessionVoice,
      refreshDevices,
      selectedDeviceId,
      stopCameraTracks,
    ],
  );

  const startVirtualMirror = useCallback(
    (volumeOverride?: InitialWorkoutConfig) => {
      sonificationRef.current?.unlock();
      voiceCoachRef.current?.resetSession();
      stopCameraTracks();
      clearTelemetryState();
      setCameraError(null);
      setWorkerError(null);
      setPaused(false);
      setSafetyPaused(false);
      setRoutineTransition(null);
      setRoutineTransitionCountdown(null);
      setRoutineCompleteOpen(false);
      routineInputModeRef.current = 'virtual';
      setStageMode('virtual');
      setWorkout((prev) =>
        startVirtualWorkout(
          volumeOverride ? createInitialWorkoutState(volumeOverride) : prev,
        ),
      );
      ensureVisionClient('virtual');
      prewarmSessionVoice(guideRef.current);
      voiceCoachRef.current?.speakSetup(guideRef.current.phaseCues.setup, Date.now());
      announce('Virtual preview started.');
    },
    [announce, clearTelemetryState, ensureVisionClient, prewarmSessionVoice, stopCameraTracks],
  );

  const startPacedTimer = useCallback(
    (volumeOverride?: InitialWorkoutConfig) => {
      sonificationRef.current?.unlock();
      voiceCoachRef.current?.resetSession();
      stopCameraTracks();
      disposeVisionClient();
      clearTelemetryState();
      setCameraError(null);
      setWorkerError(null);
      setPaused(false);
      setSafetyPaused(false);
      setRoutineTransition(null);
      setRoutineTransitionCountdown(null);
      setRoutineCompleteOpen(false);
      routineInputModeRef.current = 'paced_timer';
      setStageMode('standby');
      setWorkout((prev) =>
        startPacedTimerWorkout(
          volumeOverride ? createInitialWorkoutState(volumeOverride) : prev,
        ),
      );
      prewarmSessionVoice(guideRef.current);
      voiceCoachRef.current?.speakSetup(guideRef.current.phaseCues.setup, Date.now());
      voiceCoachRef.current?.onPhaseChange('ascending', 0, guideRef.current.phaseCues);
      setCueBanner({
        text: guideRef.current.phaseCues.ascent,
        phaseLabel: 'Lift',
        tone: 'teal',
      });
      announce('No-camera paced timer started.');
    },
    [announce, clearTelemetryState, disposeVisionClient, prewarmSessionVoice, stopCameraTracks],
  );

  const handleSelectRoutine = useCallback(
    (routineId: string) => {
      const nextRoutine = findWorkoutRoutine(routineId);
      const firstItem = nextRoutine.items[0];
      if (!firstItem) return;
      const nextProto = findProtocol(firstItem.protocolId);
      const nextGuide = getExerciseGuide(nextProto.id);
      const nextMode = inferModeForProtocol(nextProto);
      const nextSide: ActiveSide =
        nextProto.id === 'neuro_bilateral_arm_raise' ? 'bilateral' : 'left';
      const nextProgress = createRoutineProgress(nextRoutine);

      stopCameraTracks();
      disposeVisionClient();
      clearTelemetryState();
      setStageMode('standby');
      setPaused(false);
      setSafetyPaused(false);
      setRoutineTransition(null);
      setRoutineTransitionCountdown(null);
      setRoutineCompleteOpen(false);

      activeRoutineRef.current = nextRoutine;
      routineProgressRef.current = nextProgress;
      setActiveRoutine(nextRoutine);
      setRoutineProgress(nextProgress);
      setStudioMode(nextMode);
      setProtocolId(nextProto.id);
      setActiveSide(nextSide);
      setTargetRomOverride(null);
      setWorkout(
        createInitialWorkoutState({
          totalSets: firstItem.sets,
          repsPerSet: firstItem.repsPerSet,
          restDurationS: firstItem.restS,
        }),
      );
      setCueBanner({ text: nextGuide.phaseCues.setup, phaseLabel: 'Ready', tone: 'neutral' });
      announce(`Loaded guided routine: ${nextRoutine.title}.`);
    },
    [announce, clearTelemetryState, disposeVisionClient, stopCameraTracks],
  );

  const handleStartNextRoutineExercise = useCallback(() => {
    const transition = routineTransition;
    if (!transition) return;

    const nextItem = transition.nextItem;
    const nextProto = findProtocol(nextItem.protocolId);
    const nextGuide = getExerciseGuide(nextProto.id);
    const nextMode = inferModeForProtocol(nextProto);
    const nextSide: ActiveSide =
      nextProto.id === 'neuro_bilateral_arm_raise' ? 'bilateral' : 'left';
    const nextVolume: InitialWorkoutConfig = {
      totalSets: nextItem.sets,
      repsPerSet: nextItem.repsPerSet,
      restDurationS: nextItem.restS,
    };

    setRoutineTransition(null);
    setRoutineTransitionCountdown(null);
    setStudioMode(nextMode);
    studioModeRef.current = nextMode;
    setProtocolId(nextProto.id);
    protocolRef.current = nextProto;
    guideRef.current = nextGuide;
    setActiveSide(nextSide);
    activeSideRef.current = nextSide;
    setTargetRomOverride(null);
    targetRomOverrideRef.current = null;
    setSafetyPaused(false);
    setPaused(false);
    clearTelemetryState();
    voiceCoachRef.current?.resetSession();
    prewarmSessionVoice(nextGuide);

    const inputMode = routineInputModeRef.current;
    if (inputMode === 'paced_timer') {
      setWorkout(startPacedTimerWorkout(createInitialWorkoutState(nextVolume)));
      setCueBanner({ text: nextGuide.phaseCues.ascent, phaseLabel: 'Lift', tone: 'teal' });
      voiceCoachRef.current?.speakSetup(nextItem.transitionCue, Date.now());
      voiceCoachRef.current?.onPhaseChange('ascending', 0, nextGuide.phaseCues);
      announce(`Starting ${nextGuide.plainTitle}.`);
      return;
    }

    if (inputMode === 'virtual') {
      setWorkout(startVirtualWorkout(createInitialWorkoutState(nextVolume)));
      if (visionClientRef.current) {
        visionClientRef.current.setInferenceWidth(getPreferredCaptureWidth(nextMode, 0));
        visionClientRef.current.setProtocol(
          nextProto.raw,
          nextMode,
          nextSide,
          null,
          enableGesturesRef.current,
        );
      } else {
        ensureVisionClient('virtual');
      }
      setCueBanner({ text: nextGuide.phaseCues.ascent, phaseLabel: 'Lift', tone: 'teal' });
      voiceCoachRef.current?.speakSetup(nextItem.transitionCue, Date.now());
      announce(`Starting ${nextGuide.plainTitle}.`);
      return;
    }

    // Live camera mode: seamlessly switch protocol on active vision client without restarting webcam
    if (visionClientRef.current && stageModeRef.current === 'camera') {
      visionClientRef.current.setInferenceWidth(getPreferredCaptureWidth(nextMode, 0));
      visionClientRef.current.setProtocol(
        nextProto.raw,
        nextMode,
        nextSide,
        null,
        enableGesturesRef.current,
      );
      framingInfoRef.current = {
        ready: false,
        guidanceText:
          nextMode === 'fine_motor'
            ? 'Bring your open hand into view'
            : postureModeRef.current === 'seated_desk'
              ? 'Sit comfortably so your shoulders and arms show in frame'
              : 'Step into the outline so your shoulders are visible',
      };
      setWorkout(startCameraWorkout(createInitialWorkoutState(nextVolume)));
      setCueBanner({ text: nextGuide.phaseCues.setup, phaseLabel: 'Find Your Frame', tone: 'teal' });
      voiceCoachRef.current?.speakSetup(nextItem.transitionCue, Date.now());
      announce(`Starting ${nextGuide.plainTitle}.`);
    } else {
      void startCamera(undefined, nextVolume);
    }
  }, [
    announce,
    clearTelemetryState,
    ensureVisionClient,
    prewarmSessionVoice,
    routineTransition,
    startCamera,
  ]);

  const handleFinishRoutineEarly = useCallback(() => {
    sonificationRef.current?.silence();
    setRoutineTransition(null);
    setRoutineTransitionCountdown(null);
    if (
      activeRoutineRef.current &&
      routineProgressRef.current &&
      routineProgressRef.current.completedItems.length > 0
    ) {
      setRoutineCompleteOpen(true);
    } else {
      setWorkout((prev) => finishWorkoutEarly(prev));
      setCheckInOpen(true);
    }
  }, []);

  const handleSelectProtocol = useCallback(
    (nextId: string) => {
      const nextProto = findProtocol(nextId);
      const nextGuide = getExerciseGuide(nextProto.id);
      const currentModeDef = getStudioMode(studioModeRef.current);
      const nextMode: StudioModeId = currentModeDef.protocolIds.includes(nextProto.id)
        ? studioModeRef.current
        : inferModeForProtocol(nextProto);
      const nextSide: ActiveSide =
        nextProto.id === 'neuro_bilateral_arm_raise'
          ? 'bilateral'
          : nextProto.meta.bilateral
            ? activeSideRef.current
            : 'left';

      activeRoutineRef.current = null;
      routineProgressRef.current = null;
      setActiveRoutine(null);
      setRoutineProgress(null);
      setRoutineTransition(null);
      setRoutineTransitionCountdown(null);
      setRoutineCompleteOpen(false);
      stopCameraTracks();
      disposeVisionClient();
      setStageMode('standby');
      setStudioMode(nextMode);
      setProtocolId(nextProto.id);
      setActiveSide(nextSide);
      setTargetRomOverride(null);
      setSafetyPaused(false);
      clearTelemetryState();
      const nextWorkout = createInitialWorkoutState(readInitialVolumeForProtocol(nextProto.id));
      workoutRef.current = nextWorkout;
      setWorkout(nextWorkout);
      setCueBanner({ text: nextGuide.phaseCues.setup, phaseLabel: 'Ready', tone: 'neutral' });
      announce(`Selected ${nextGuide.plainTitle}.`);
    },
    [announce, clearTelemetryState, disposeVisionClient, stopCameraTracks],
  );

  const handleChangeVoiceVerbosity = useCallback((next: VoiceCoachVerbosity) => {
    setVoiceVerbosity(next);
    saveVoiceCoachVerbosity(next);
    voiceCoachRef.current?.setVerbosity(next);
  }, []);

  const handleCycleVoiceVerbosity = useCallback(() => {
    setVoiceVerbosity((prev) => {
      const idx = VOICE_VERBOSITY_CYCLE.indexOf(prev);
      const next = VOICE_VERBOSITY_CYCLE[(idx + 1) % VOICE_VERBOSITY_CYCLE.length] ?? 'full';
      saveVoiceCoachVerbosity(next);
      voiceCoachRef.current?.setVerbosity(next);
      return next;
    });
  }, []);

  const handleChangeSide = useCallback((side: ActiveSide) => {
    setActiveSide(side);
    autoSideDetectorRef.current.reset();
    visionClientRef.current?.setSide(side);
  }, []);

  const handleChangeTargetRom = useCallback((deg: number) => {
    setTargetRomOverride(deg);
    visionClientRef.current?.setTargetRom(deg);
  }, []);

  const handleResetTargetRom = useCallback(() => {
    setTargetRomOverride(null);
    visionClientRef.current?.setTargetRom(null);
  }, []);

  const handleCalibrateIk = useCallback(() => {
    if (stageModeRef.current === 'standby') return;
    sonificationRef.current?.unlock();
    sonificationRef.current?.playCalibrationTick();
    setIkCal({ status: 'collecting', collected: 0, target: 24 });
    visionClientRef.current?.calibrateIk(24);
  }, []);

  const handleCalibrateNeutralPosture = useCallback(() => {
    if (stageModeRef.current === 'standby') return;
    sonificationRef.current?.unlock();
    sonificationRef.current?.playCalibrationTick();
    if (visionClientRef.current) {
      visionClientRef.current.calibrateNeutralPosture();
      announce('Neutral posture baseline saved.');
    }
  }, [announce]);

  const handleChangeSonificationMode = useCallback((mode: SonificationMode) => {
    sonificationRef.current?.unlock();
    sonificationRef.current?.configure({ enabled: mode !== 'off', mode });
    if (mode === 'off') sonificationRef.current?.silence();
    setSonificationConfig(sonificationRef.current!.getConfig());
  }, []);

  const handleChangeSonificationVolume = useCallback((volume: number) => {
    sonificationRef.current?.unlock();
    sonificationRef.current?.configure({ volume });
    setSonificationConfig(sonificationRef.current!.getConfig());
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const el = stageRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) await document.exitFullscreen();
      else await el.requestFullscreen();
    } catch {
      // Ignore fullscreen denial.
    }
  }, []);

  const handleTogglePause = useCallback(() => {
    if (pausedRef.current || safetyPausedRef.current) {
      resumeFromPause();
    } else {
      setPaused(true);
      sonificationRef.current?.silence();
      setCueBanner({ text: 'Paused — take your time.', phaseLabel: 'Paused', tone: 'amber' });
      announce('Paused.');
    }
  }, [announce, resumeFromPause]);

  const handleSkipRest = useCallback(() => {
    resetSmartTrackers();
    setWorkout((prev) => skipRestToNextSet(prev));
    voiceCoachRef.current?.resetSet();
    voiceCoachRef.current?.onPhaseChange('ascending', 0, guideRef.current.phaseCues);
    setCueBanner({ text: guideRef.current.phaseCues.ascent, phaseLabel: 'Lift', tone: 'teal' });
  }, [resetSmartTrackers]);

  const handleFinishEarly = useCallback(() => {
    sonificationRef.current?.silence();
    setWorkout((prev) => finishWorkoutEarly(prev));
    setCheckInOpen(true);
  }, []);

  const handleToggleMic = useCallback(() => {
    const bridge = speechBridgeRef.current;
    if (!bridge) return;
    if (bridge.getStatus().listening) {
      void bridge.stopListening();
      showTempFeedbackBadge('Hands-free mic off', 'neutral', 2400);
    } else {
      void bridge.startListening();
      showTempFeedbackBadge('Hands-free mic listening', 'teal', 2800);
    }
  }, [showTempFeedbackBadge]);

  const handleVoiceCommandRef = useRef<(event: VoiceCommandEvent) => void>(() => {});
  handleVoiceCommandRef.current = (event: VoiceCommandEvent) => {
    const cmd = event.command;
    if (cmd === 'pain') {
      showTempFeedbackBadge('Voice: Safety Pause', 'amber', 3200);
      enterSafetyPause('Pain check-in triggered — tracking paused.');
      return;
    }
    if (cmd === 'stop') {
      showTempFeedbackBadge('Voice: Stopped', 'neutral', 2600);
      stopSession();
      return;
    }
    if (cmd === 'pause') {
      if (workoutRef.current.stage === 'preview') return;
      showTempFeedbackBadge('Voice: Paused', 'neutral', 2600);
      handleTogglePause();
      return;
    }
    if (cmd === 'resume' || cmd === 'start') {
      showTempFeedbackBadge('Voice: Resumed', 'teal', 2600);
      if (workoutRef.current.stage === 'preview') startPacedTimer();
      else resumeFromPause();
      return;
    }
    if (cmd === 'calibrate') {
      if (studioModeRef.current !== 'fine_motor') {
        showTempFeedbackBadge('Voice: Calibrated', 'teal', 2600);
        handleCalibrateIk();
      }
      return;
    }
    if (cmd === 'next') {
      const list = getProtocolsForMode(studioModeRef.current, ALL_PROTOCOLS);
      const idx = list.findIndex((p) => p.id === protocolRef.current.id);
      const next = list[(idx + 1) % list.length];
      if (next) {
        showTempFeedbackBadge(`Voice: Next exercise`, 'teal', 2800);
        handleSelectProtocol(next.id);
      }
    }
  };

  useEffect(() => {
    const bridge = new SpeechBridge({
      onCommand: (ev) => handleVoiceCommandRef.current(ev),
      onStatus: (st) => setSpeechStatus(st),
    });
    speechBridgeRef.current = bridge;
    voiceCoachRef.current = new WorkoutVoiceCoach(bridge, {
      verbosity: loadVoiceCoachVerbosity(),
    });
    setSpeechStatus(bridge.getStatus());
    void bridge.refreshStatus();
    const detachHotkeys = bridge.attachHotkeys(window);

    return () => {
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
        badgeTimerRef.current = null;
      }
      detachHotkeys();
      bridge.dispose();
      speechBridgeRef.current = null;
      voiceCoachRef.current = null;
    };
  }, []);

  useEffect(() => {
    return () => {
      stopCameraTracks();
      disposeVisionClient();
    };
  }, [disposeVisionClient, stopCameraTracks]);

  // Between-Set Rest Countdown Timer (clamped dtS & side effects kept outside state updater)
  useEffect(() => {
    if (workout.stage !== 'rest' || paused) return;
    let lastMs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dtS = Math.min(0.25, Math.max(0, (now - lastMs) / 1000));
      lastMs = now;
      const prev = workoutRef.current;
      const tick = tickRestTimer(prev, dtS);
      workoutRef.current = tick.state;
      setWorkout(tick.state);
      if (tick.tenSecWarning) {
        voiceCoachRef.current?.speakRestTenSecondsLeft(prev.currentSet + 1);
      }
      if (tick.restFinished) {
        voiceCoachRef.current?.resetSet();
        voiceCoachRef.current?.onPhaseChange('ascending', 0, guideRef.current.phaseCues);
        setCueBanner({
          text: guideRef.current.phaseCues.ascent,
          phaseLabel: 'Lift',
          tone: 'teal',
        });
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [workout.stage, paused]);

  // Between-Exercise Routine Transition Countdown
  useEffect(() => {
    if (!routineTransition || paused) return;
    if (routineTransitionCountdown === null) return;
    if (routineTransitionCountdown <= 0) {
      handleStartNextRoutineExercise();
      return;
    }
    const timer = window.setTimeout(() => {
      setRoutineTransitionCountdown((prev) => (prev !== null ? Math.max(0, prev - 1) : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [routineTransition, routineTransitionCountdown, paused, handleStartNextRoutineExercise]);

  // No-Camera Paced Timer Loop
  useEffect(() => {
    if (workout.stage !== 'active' || workout.inputMode !== 'paced_timer' || paused) return;
    let lastMs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dtS = Math.min(0.25, Math.max(0, (now - lastMs) / 1000));
      lastMs = now;
      const cur = workoutRef.current;
      const res = tickNoCameraPacer(cur, dtS, protocolRef.current.meta.fsm);
      workoutRef.current = res.state;
      setWorkout(res.state);

      if (res.repCompleted) {
        sonificationRef.current?.playRepComplete();
        triggerHaptic('rep', { disabled: calmMotionRef.current });
        if (!res.workoutCompleted) {
          voiceCoachRef.current?.onRepCompleted({
            repInSet: res.state.stage === 'rest' ? cur.repsPerSet : res.state.repInSet,
            repsPerSet: cur.repsPerSet,
            setIndex: cur.currentSet,
            totalSets: cur.totalSets,
            isFinalExercise: false,
          });
        }
        if (res.setCompleted || res.workoutCompleted) {
          handleSetCompletedOrWorkoutDone({
            setCompleted: res.setCompleted,
            workoutCompleted: res.workoutCompleted,
            totalRepsInExercise: res.state.totalRepsCompleted,
          });
          return;
        }
      }

      if (res.phaseChanged) {
        const ph = res.state.pacerPhase;
        voiceCoachRef.current?.onPhaseChange(ph, res.state.repInSet, guideRef.current.phaseCues);
        if (ph === 'ascending') {
          setCueBanner({ text: guideRef.current.phaseCues.ascent, phaseLabel: 'Lift', tone: 'neutral' });
        } else if (ph === 'holding') {
          setCueBanner({ text: guideRef.current.phaseCues.hold, phaseLabel: 'Hold', tone: 'teal' });
        } else if (ph === 'descending') {
          setCueBanner({ text: guideRef.current.phaseCues.descent, phaseLabel: 'Lower', tone: 'neutral' });
        } else {
          setCueBanner({ text: 'Breathe softly and reset.', phaseLabel: 'Reset', tone: 'neutral' });
        }
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [workout.stage, workout.inputMode, paused, handleSetCompletedOrWorkoutDone]);

  // Virtual Preview frame pump
  useEffect(() => {
    if (stageMode !== 'virtual') return;
    let simTsMs = 0;
    let elapsedS = 0;

    const timer = window.setInterval(() => {
      const client = visionClientRef.current;
      if (!client || !visionReadyRef.current || client.isInFlight) return;
      if (pausedRef.current || workoutRef.current.stage !== 'active') return;

      simTsMs += VIRTUAL_TICK_MS;
      elapsedS += VIRTUAL_TICK_MS / 1000;
      const curMod = studioModeRef.current;
      const curProto = protocolRef.current;

      if (curMod === 'fine_motor') {
        const { hands, overlay } = buildVirtualHandFrame(simTsMs, elapsedS, curProto.id);
        client.submitSyntheticFrame({ pose: null, hands, overlay, tsMs: simTsMs, meanLuma: 132 });
      } else if (curMod === 'complete') {
        const posePkg = buildVirtualPoseFrame(
          simTsMs,
          elapsedS,
          curProto,
          virtualPersonaRef.current,
          activeSideRef.current,
        );
        const handPkg = buildVirtualHandFrame(simTsMs, elapsedS, 'hand_thumb_opposition');
        const rw = posePkg.overlay.pose?.imageLandmarks[16];
        const shiftedHand = handPkg.overlay.hands.map((h) => ({
          ...h,
          imageLandmarks: h.imageLandmarks.map((pt) => ({
            x: rw ? rw.x + (pt.x - 0.5) * 0.34 : pt.x,
            y: rw ? rw.y + (pt.y - 0.56) * 0.34 : pt.y,
          })),
        }));
        client.submitSyntheticFrame({
          pose: posePkg.pose,
          hands: handPkg.hands,
          overlay: { pose: posePkg.overlay.pose, hands: shiftedHand },
          tsMs: simTsMs,
          meanLuma: 132,
        });
      } else {
        const { pose, overlay } = buildVirtualPoseFrame(
          simTsMs,
          elapsedS,
          curProto,
          virtualPersonaRef.current,
          activeSideRef.current,
        );
        client.submitSyntheticFrame({ pose, hands: [], overlay, tsMs: simTsMs, meanLuma: 132 });
      }
    }, VIRTUAL_TICK_MS);

    return () => window.clearInterval(timer);
  }, [stageMode]);

  useOverlayCanvas({
    stageRef,
    videoRef,
    canvasRef,
    stageSizeRef,
    stageVisibleRef,
    rendererStateRef,
    smootherRef,
    requestOverlayPaintRef,
    overlayDirtyRef,
    latestOutputRef,
    stageModeRef,
    studioModeRef,
    workoutRef,
    protocolRef,
    themeRef,
    overlayStyleRef,
    activeSideRef,
    targetRomRef,
    mirroredRef,
    showOverlayRef,
    pausedRef,
    safetyPausedRef,
    reducedMotionRef,
    pacerEnabledRef,
    reactivePacerRef,
    reactivePacerEngineRef,
    reactivePacerScratchRef,
    pacerScratchRef,
    pacerStartMsRef,
    hemineglectRef,
    framingInfoRef,
    compensationPillMapRef,
    calmMotion: a11y.calmMotion,
    repaintDeps: [
      stageMode,
      workout.stage,
      workout.framingCountdownSec,
      theme,
      studioMode,
      overlayStyle,
      showOverlay,
      mirrored,
      paused,
      safetyPaused,
      pacerEnabled,
      a11y.hemineglect,
    ],
  });

  // Sync global App Settings (Settings sheet) live into active camera / voice session
  useEffect(() => {
    setVoiceVerbosity(appSettings.voiceVerbosity);
    voiceCoachRef.current?.setVerbosity(appSettings.voiceVerbosity);
  }, [appSettings.voiceVerbosity]);

  useEffect(() => {
    const bridge = speechBridgeRef.current;
    if (bridge) {
      bridge.updateCloudTtsSettings({
        engineMode: appSettings.voiceEngineMode,
        voiceId: appSettings.neuralVoiceId,
      });
    }
  }, [appSettings.voiceEngineMode, appSettings.neuralVoiceId]);

  useEffect(() => {
    setEnableGestures(appSettings.enableGestures);
    visionClientRef.current?.setGestures(appSettings.enableGestures);
  }, [appSettings.enableGestures]);

  useEffect(() => {
    setPreferredTier(appSettings.trackingQuality);
    visionClientRef.current?.setTier(appSettings.trackingQuality);
  }, [appSettings.trackingQuality]);

  useEffect(() => {
    setPreferredDelegate(appSettings.trackingHardware);
    visionClientRef.current?.setDelegate(appSettings.trackingHardware);
  }, [appSettings.trackingHardware]);

  useEffect(() => {
    const nextDevice = appSettings.cameraDeviceId;
    setSelectedDeviceId(nextDevice);
    if (stageModeRef.current === 'camera' && nextDevice !== activeCameraDeviceRef.current) {
      void startCamera(nextDevice || undefined);
    }
  }, [appSettings.cameraDeviceId, startCamera]);

  // Honor 1-click launch intents from TodayHomeView / VirtualPatientStudio
  useEffect(() => {
    if (!autoLaunch) return;

    let launchVolume: InitialWorkoutConfig | undefined;
    if (initialRoutineId) {
      const rt = findWorkoutRoutine(initialRoutineId);
      const firstItem = rt.items[0];
      const prog = createRoutineProgress(rt);
      activeRoutineRef.current = rt;
      routineProgressRef.current = prog;
      setActiveRoutine(rt);
      setRoutineProgress(prog);
      if (firstItem) {
        const firstProto = findProtocol(firstItem.protocolId);
        const firstMode = initialMode ?? inferModeForProtocol(firstProto);
        const firstSide: ActiveSide =
          firstProto.id === 'neuro_bilateral_arm_raise' ? 'bilateral' : 'left';
        studioModeRef.current = firstMode;
        protocolRef.current = firstProto;
        guideRef.current = getExerciseGuide(firstProto.id);
        activeSideRef.current = firstSide;
        setStudioMode(firstMode);
        setProtocolId(firstProto.id);
        setActiveSide(firstSide);
        launchVolume = {
          totalSets: firstItem.sets,
          repsPerSet: firstItem.repsPerSet,
          restDurationS: firstItem.restS,
        };
      }
    } else {
      activeRoutineRef.current = null;
      routineProgressRef.current = null;
      setActiveRoutine(null);
      setRoutineProgress(null);
      if (initialMode) {
        studioModeRef.current = initialMode;
        setStudioMode(initialMode);
      }
      if (initialProtocolId) {
        const nextProto = findProtocol(initialProtocolId);
        protocolRef.current = nextProto;
        guideRef.current = getExerciseGuide(nextProto.id);
        setProtocolId(initialProtocolId);
        launchVolume = readInitialVolumeForProtocol(initialProtocolId);
      }
    }

    if (initialPersona) setVirtualPersona(initialPersona);
    pacerStartMsRef.current = 0;
    if (autoLaunch === 'camera') void startCamera(undefined, launchVolume);
    else if (autoLaunch === 'virtual') startVirtualMirror(launchVolume);
    else if (autoLaunch === 'paced_timer') startPacedTimer(launchVolume);
    else if (autoLaunch === 'preview') {
      stopCameraTracks();
      disposeVisionClient();
      clearTelemetryState();
      setStageMode('standby');
      setPaused(false);
      setSafetyPaused(false);
      setWorkout(
        createInitialWorkoutState(
          launchVolume ?? readInitialVolumeForProtocol(protocolRef.current.id),
        ),
      );
      setCueBanner({
        text: guideRef.current.phaseCues.setup,
        phaseLabel: 'Ready',
        tone: 'neutral',
      });
    }
    onAutoLaunchHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLaunch]);

  // Keyboard shortcuts: H = 10-Ft HUD, G = Velocity Pacer, D = Dual-Task
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'h' && workoutRef.current.stage === 'active') {
        e.preventDefault();
        setTenFootMode((v) => !v);
      } else if (k === 'g' && workoutRef.current.stage === 'active') {
        e.preventDefault();
        setPacerEnabled((v) => !v);
      } else if (k === 'd' && workoutRef.current.stage === 'active') {
        e.preventDefault();
        setDualTaskOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleToggleSpeechListening = useCallback(() => {
    const bridge = speechBridgeRef.current;
    if (!bridge) return;
    if (speechStatus.listening) void bridge.stopListening();
    else void bridge.startListening();
  }, [speechStatus.listening]);

  const handleTestVoiceCommand = useCallback((cmd: VoiceCommand) => {
    void speechBridgeRef.current?.simulateCommand(cmd);
  }, []);

  const telemetry = hudOutput?.poseResult?.telemetry ?? null;
  const primaryHand = hudOutput?.hands[0]?.result ?? null;
  const isPoseDriven = studioMode !== 'fine_motor';
  const isPacedTimer = workout.inputMode === 'paced_timer';

  const statusPill = safetyPaused
    ? { label: 'SAFETY PAUSE', dot: 'bg-rose-400' }
    : isLoadingModels
      ? { label: 'LOADING', dot: 'bg-sky-400' }
      : paused
        ? { label: 'PAUSED', dot: 'bg-amber-400' }
        : isPacedTimer
          ? { label: 'PACED TIMER', dot: 'bg-teal-400' }
          : stageMode === 'camera'
            ? { label: 'LIVE', dot: 'bg-emerald-400' }
            : { label: 'PREVIEW', dot: 'bg-cyan-400' };

  const progress01 = isPacedTimer
    ? workout.pacerPhaseProgress
    : studioMode === 'fine_motor'
      ? fineMotorProgress
      : telemetry?.fsm_state === 'holding'
        ? telemetry.hold_progress
        : isPoseDriven && effectiveTargetRom > protocol.meta.fsm.rest_max_deg
          ? ((telemetry?.primary_angle_deg ?? 0) - protocol.meta.fsm.rest_max_deg) /
            (effectiveTargetRom - protocol.meta.fsm.rest_max_deg)
          : 0;

  const routineBreadcrumb =
    activeRoutine && routineProgress
      ? `Exercise ${Math.min(routineProgress.currentItemIndex + 1, activeRoutine.items.length)} of ${activeRoutine.items.length}`
      : null;

  const activeFeedbackBadge: PhaseFeedbackBadge | null =
    tempFeedbackBadge ??
    (postureMode === 'seated_desk' || detectedSeated
      ? { text: 'Seated desk mode', tone: 'neutral' }
      : null);

  const routineSummaryItems = useMemo(() => {
    if (!routineProgress) return [];
    return routineProgress.completedItems.map((it) => ({
      protocolId: it.protocolId,
      title: getExerciseGuide(it.protocolId).plainTitle,
      repsCompleted: it.repsCompleted,
      peakRomDeg: it.peakRomDeg,
    }));
  }, [routineProgress]);

  const combinedRoutineReps = useMemo(() => {
    if (!routineProgress || routineProgress.completedItems.length === 0) {
      return workout.totalRepsCompleted;
    }
    const logged = routineProgress.completedItems.reduce((sum, it) => sum + it.repsCompleted, 0);
    return routineCompleteOpen || routineTransition
      ? logged
      : logged + workout.totalRepsCompleted;
  }, [routineProgress, routineCompleteOpen, routineTransition, workout.totalRepsCompleted]);

  const combinedRoutinePeakRom = useMemo(() => {
    const currentPeak =
      reps.length > 0
        ? Math.max(...reps.map((r) => r.peak_rom_deg))
        : telemetry?.primary_angle_deg ?? 0;
    if (!routineProgress || routineProgress.completedItems.length === 0) {
      return currentPeak;
    }
    return Math.max(
      currentPeak,
      ...routineProgress.completedItems.map((it) => it.peakRomDeg),
    );
  }, [reps, routineProgress, telemetry?.primary_angle_deg]);

  const redFlagHold =
    redFlagResult && typeof redFlagResult === 'object' && 'HoldAndConsultClinician' in redFlagResult
      ? redFlagResult.HoldAndConsultClinician.reasons
      : null;

  const showLiveStage = workout.stage !== 'preview';
  useWorkoutWakeLock(showLiveStage && !paused && !safetyPaused);

  return (
    <div className="space-y-3">
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {politeAnnouncement}
      </div>
      <div className="visually-hidden" aria-live="assertive" aria-atomic="true">
        {assertiveAnnouncement}
      </div>

      {/* STAGE 1: PREVIEW / READY STAGE (Mobile-first: animation above fold, PC: 2-column Swiss stage) */}
      {workout.stage === 'preview' && (
        <section className="studio-card rounded-[22px] p-4 sm:p-6 lg:p-7">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3 sm:mb-5 sm:pb-4">
            <span className="inline-flex items-center rounded-[7px] bg-[var(--accent-soft)] px-2.5 py-1 font-mono text-[10.5px] font-bold tracking-[0.04em] text-[var(--accent-ink)] uppercase">
              {activeRoutine ? `${activeRoutine.title} · ` : ''}
              {workout.totalSets}×{workout.repsPerSet} reps · ~
              {activeRoutine ? activeRoutine.estimatedMinutes : guide.estimatedMinutes} min
            </span>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => setRedFlagOpen(true)}
                className="btn-tactile inline-flex min-h-10 items-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--border-strong)] sm:px-3.5"
              >
                Safety Check
              </button>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="btn-tactile inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-xs font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)] sm:px-3.5"
              >
                Switch Exercise
              </button>
              {onOpenGlobalSettings && (
                <button
                  type="button"
                  onClick={onOpenGlobalSettings}
                  aria-label="Open display and comfort settings"
                  className="btn-tactile flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:border-[var(--border-strong)] lg:hidden"
                >
                  <svg viewBox="0 0 20 20" className="h-[19px] w-[19px]" fill="none" aria-hidden="true">
                    <path
                      d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"
                      stroke="currentColor"
                      strokeWidth="1.65"
                    />
                    <path
                      d="M16.2 10a6.2 6.2 0 0 0-.1-1l1.5-1.2-1.4-2.4-1.8.6a6 6 0 0 0-1.7-1L12.3 3H9.7l-.4 2a6 6 0 0 0-1.7 1l-1.8-.6-1.4 2.4L5.9 9a6.2 6.2 0 0 0 0 2l-1.5 1.2 1.4 2.4 1.8-.6a6 6 0 0 0 1.7 1l.4 2h2.6l.4-2a6 6 0 0 0 1.7-1l1.8.6 1.4-2.4-1.5-1.2a6.2 6.2 0 0 0 .1-1Z"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-[minmax(0,1fr)_416px] lg:gap-8">
            <div className="order-last space-y-4 lg:order-first lg:space-y-5">
              <div>
                <h1 className="text-[1.6rem] leading-[1.1] font-extrabold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl lg:text-[2.15rem]">
                  {guide.plainTitle}
                </h1>
                <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-[var(--ink-secondary)]">
                  {guide.tagline}
                </p>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="btn-tactile btn-primary-swiss inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-[14px] px-7 text-[15px] font-extrabold sm:min-h-12 sm:w-auto sm:rounded-[12px] sm:text-sm"
                >
                  <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" aria-hidden="true">
                    <rect x="2.5" y="5" width="10.5" height="10" rx="2" stroke="currentColor" strokeWidth="1.7" />
                    <path d="m13 8.5 4.5-2.5v8L13 11.5" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                  </svg>
                  Start with Camera
                </button>

                <button
                  type="button"
                  onClick={startPacedTimer.bind(null, undefined)}
                  className="btn-tactile inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-5 text-sm font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-well)] sm:w-auto"
                >
                  No-Camera Paced Timer
                </button>

                <button
                  type="button"
                  onClick={() => startVirtualMirror()}
                  className="btn-tactile inline-flex min-h-11 items-center justify-center rounded-[10px] px-3.5 text-xs font-bold text-[var(--ink-secondary)] hover:bg-[var(--surface-well)] hover:text-[var(--ink-primary)]"
                >
                  Virtual Preview
                </button>
              </div>

              {(cameraError || workerError) && (
                <div
                  role="alert"
                  className="rounded-[14px] border border-[var(--rose-border)] bg-[var(--rose-soft)] p-3 text-xs text-[var(--rose-ink)]"
                >
                  <div className="font-semibold">
                    {cameraError ? 'Could not start camera' : 'Vision engine notice'}
                  </div>
                  <p className="mt-0.5">{cameraError?.message ?? workerError?.message}</p>
                </div>
              )}

              <ol className="space-y-2">
                {guide.setupSteps.map((step, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-3 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 text-[13.5px] text-[var(--ink-primary)]"
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-[var(--accent-soft)] font-mono text-[11px] font-bold text-[var(--accent-ink)]">
                      {idx + 1}
                    </span>
                    <span className="pt-0.5 leading-snug">{step}</span>
                  </li>
                ))}
              </ol>

              <p className="rounded-[12px] border border-[var(--amber-border)] bg-[var(--amber-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--amber-ink)]">
                Tip: {guide.commonMistake}
              </p>
            </div>

            <div className="order-first lg:order-last">
              <ExercisePreviewCard
                motionKind={guide.motionKind}
                title={guide.plainTitle}
                concentricS={protocol.meta.fsm.target_concentric_s}
                holdMs={protocol.meta.fsm.hold_ms}
                eccentricS={protocol.meta.fsm.target_eccentric_s}
                calmMotion={reducedMotion || a11y.calmMotion}
                videoUrl={guide.demoVideoUrl}
              />
            </div>
          </div>
        </section>
      )}

      {/* STAGES 2, 3, 4: FULL-BLEED ON MOBILE (<1024px), CINEMA VIEWPORT ON PC (lg+) */}
      <div
        ref={stageRef}
        className={
          showLiveStage
            ? 'fixed inset-0 z-50 h-[100dvh] w-full overflow-hidden bg-slate-950 lg:studio-card lg:relative lg:inset-auto lg:z-auto lg:h-[calc(100dvh-96px)] lg:min-h-[520px] lg:max-h-[880px] lg:rounded-[26px]'
            : 'pointer-events-none fixed -left-[9999px] top-0 h-0 w-0 overflow-hidden opacity-0'
        }
      >
        {/* Crisp HD Live Webcam Feed */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`absolute inset-0 h-full w-full object-cover ${
            stageMode === 'camera' ? 'opacity-100' : 'pointer-events-none opacity-0'
          } ${theme === 'photophobia' ? 'photophobia-stage-filter' : ''}`}
          style={{ transform: mirrored ? 'scaleX(-1)' : 'none' }}
        />

        {/* Smooth Guided Canvas2D Overlay */}
        <canvas
          ref={canvasRef}
          aria-label={`Live ${modeDef.label} tracking overlay`}
          className={`pointer-events-none absolute inset-0 h-full w-full ${
            isPacedTimer && stageMode === 'standby' ? 'opacity-0' : 'opacity-100'
          }`}
        />

        {/* NO-CAMERA PACED TIMER VISUAL STAGE */}
        {workout.stage === 'active' && isPacedTimer && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[var(--surface-canvas)] p-6 pt-20 pb-28">
            <div className="w-full max-w-md">
              <ExercisePreviewCard
                motionKind={guide.motionKind}
                title={guide.plainTitle}
                concentricS={protocol.meta.fsm.target_concentric_s}
                holdMs={protocol.meta.fsm.hold_ms}
                eccentricS={protocol.meta.fsm.target_eccentric_s}
                calmMotion={reducedMotion || a11y.calmMotion}
                forcedPhase={workout.pacerPhase}
                forcedProgress={workout.pacerPhaseProgress}
                demoImageUrl={guide.demoImageUrl}
                videoUrl={guide.demoVideoUrl}
              />
            </div>
          </div>
        )}

        {/* STAGE 2: FIND YOUR FRAME CONTROLS */}
        {workout.stage === 'framing' && (
          <div className="pointer-events-none absolute inset-x-4 top-[max(env(safe-area-inset-top,0px),16px)] z-20 flex flex-wrap items-center justify-between gap-2">
            <span className="stage-glass pointer-events-auto inline-flex min-h-11 items-center rounded-full px-4 text-xs font-bold text-white">
              Find Your Frame
            </span>

            <div className="pointer-events-auto flex items-center gap-2">
              <button
                type="button"
                onClick={handleCycleVoiceVerbosity}
                className="btn-tactile stage-glass inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-teal-200"
              >
                Voice: {voiceVerbosity === 'full' ? 'Full' : voiceVerbosity === 'minimal' ? 'Minimal' : 'Muted'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkout((prev) => skipFramingToActive(prev));
                  voiceCoachRef.current?.onPhaseChange('ascending', 0, guideRef.current.phaseCues);
                }}
                className="btn-tactile inline-flex min-h-11 items-center rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
              >
                Skip &amp; Start Now
              </button>
              <button
                type="button"
                onClick={stopSession}
                className="btn-tactile stage-glass inline-flex min-h-11 items-center rounded-full px-4 text-xs font-semibold text-white"
              >
                Back
              </button>
            </div>
          </div>
        )}

        {/* STAGE 3: DISTRACTION-FREE ACTIVE WORKOUT HUD */}
        {workout.stage === 'active' && !tenFootMode && !routineTransition && !routineCompleteOpen && (
          <>
            <WorkoutTopBar
              title={guide.plainTitle}
              routineBreadcrumb={routineBreadcrumb}
              routineTitle={activeRoutine?.title ?? null}
              currentSet={workout.currentSet}
              totalSets={workout.totalSets}
              repInSet={workout.repInSet}
              repsPerSet={workout.repsPerSet}
              voiceVerbosity={voiceVerbosity}
              micListening={speechStatus.listening}
              vadActive={speechStatus.vadActive}
              paused={paused}
              safetyPaused={safetyPaused}
              statusLabel={statusPill.label}
              statusDot={statusPill.dot}
              onCycleVoiceVerbosity={handleCycleVoiceVerbosity}
              onToggleMic={handleToggleMic}
              onTogglePause={handleTogglePause}
              onPainPause={() =>
                enterSafetyPause('Session paused — take your time and only continue if comfortable.')
              }
              onOpenSettings={() => setSettingsOpen(true)}
            />

            <BottomPhaseGuidePill
              instruction={cueBanner.text}
              phaseLabel={cueBanner.phaseLabel}
              progress01={progress01}
              tone={cueBanner.tone}
              isPoseDriven={isPoseDriven && !isPacedTimer}
              angleDeg={telemetry?.primary_angle_deg ?? 0}
              targetDeg={effectiveTargetRom}
              tapsCount={primaryHand?.opposition_summary.tap_count ?? 0}
              isFineMotor={studioMode === 'fine_motor' && !isPacedTimer}
              feedbackBadge={activeFeedbackBadge}
            />
          </>
        )}

        {/* OPTIONAL 10-FOOT HUD */}
        {workout.stage === 'active' && tenFootMode && (
          <TenFootHudOverlay
            protocolName={guide.plainTitle}
            statusLabel={statusPill.label}
            statusDot={statusPill.dot}
            isPoseDriven={isPoseDriven && !isPacedTimer}
            primaryAngleDeg={telemetry?.primary_angle_deg ?? 0}
            targetRomDeg={effectiveTargetRom}
            hasTargetRom={protocol.meta.fsm.target_deg > 0}
            repCount={workout.repInSet}
            targetReps={workout.repsPerSet}
            fsmState={isPacedTimer ? workout.pacerPhase : telemetry?.fsm_state ?? 'idle'}
            holdProgress={progress01}
            tapsCount={primaryHand?.opposition_summary.tap_count ?? 0}
            pacerEnabled={pacerEnabled}
            pacerState={pacerHudState}
            paused={paused}
            safetyPaused={safetyPaused}
            hemineglect={a11y.hemineglect}
            onTogglePause={handleTogglePause}
            onPainPause={() =>
              enterSafetyPause('Session paused — take your time and only continue if comfortable.')
            }
            onExitTenFoot={() => setTenFootMode(false)}
          />
        )}

        {/* OPTIONAL DUAL-TASK OVERLAY */}
        {workout.stage === 'active' && dualTaskOpen && (
          <DualTaskOverlay
            active={dualTaskOpen}
            currentRepCount={workout.totalRepsCompleted}
            onClose={() => setDualTaskOpen(false)}
          />
        )}

        {/* STAGE 4: BETWEEN-SET REST OVERLAY */}
        {workout.stage === 'rest' && !routineTransition && !routineCompleteOpen && (
          <BetweenSetRestOverlay
            completedSet={workout.currentSet}
            nextSet={workout.currentSet + 1}
            totalSets={workout.totalSets}
            restRemainingS={workout.restRemainingS}
            restDurationS={workout.restDurationS}
            krSummary={lastSetKrSummary}
            onSkipRest={handleSkipRest}
            onFinishEarly={handleFinishEarly}
          />
        )}

        {/* BETWEEN-EXERCISE ROUTINE TRANSITION OVERLAY */}
        {activeRoutine && routineTransition && !routineCompleteOpen && (() => {
          const nextProto = findProtocol(routineTransition.nextItem.protocolId);
          const nextGuide = getExerciseGuide(nextProto.id);
          return (
            <BetweenExerciseTransitionOverlay
              routineTitle={activeRoutine.title}
              completedExerciseTitle={routineTransition.completedTitle}
              completedExerciseIndex={routineTransition.completedIndex}
              totalExercises={activeRoutine.items.length}
              nextExerciseTitle={nextGuide.plainTitle}
              nextSets={routineTransition.nextItem.sets}
              nextRepsPerSet={routineTransition.nextItem.repsPerSet}
              transitionCue={routineTransition.nextItem.transitionCue}
              nextMotionKind={nextGuide.motionKind}
              nextConcentricS={nextProto.meta.fsm.target_concentric_s}
              nextHoldMs={nextProto.meta.fsm.hold_ms}
              nextEccentricS={nextProto.meta.fsm.target_eccentric_s}
              calmMotion={reducedMotion || a11y.calmMotion}
              countdownSec={routineTransitionCountdown}
              onStartNextExercise={handleStartNextRoutineExercise}
              onFinishRoutine={handleFinishRoutineEarly}
            />
          );
        })()}

        {/* ROUTINE COMPLETE SUMMARY OVERLAY */}
        {activeRoutine && routineCompleteOpen && (
          <RoutineCompleteSummaryOverlay
            routineTitle={activeRoutine.title}
            completedItems={routineSummaryItems}
            totalReps={combinedRoutineReps}
            onLogCheckIn={() => {
              setRoutineCompleteOpen(false);
              setCheckInOpen(true);
            }}
            onReturnToPreview={stopSession}
          />
        )}

        {/* MODEL LOADING OVERLAY */}
        {stageMode === 'camera' && isLoadingModels && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/72 p-6">
            <div className="studio-card w-full max-w-sm rounded-2xl p-5 text-center">
              <div className="text-sm font-semibold text-[var(--ink-primary)]">
                Preparing On-Device Vision
              </div>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                {loadProgress?.message ?? 'Verifying local models…'}
              </p>
              <progress
                max={loadProgress?.totalCount ?? 4}
                value={loadProgress?.verifiedCount ?? 0}
                aria-label="Local model verification progress"
                className="mt-3 h-2 w-full overflow-hidden rounded-full accent-[var(--accent)]"
              />
            </div>
          </div>
        )}

        {/* SAFETY PAUSE MODAL DIALOG */}
        <dialog
          ref={safetyDialogRef}
          role="alertdialog"
          aria-labelledby="safety-pause-heading"
          onCancel={(e) => {
            e.preventDefault();
            resumeFromPause();
          }}
          className="kinesis-dialog studio-card m-auto w-[min(92vw,440px)] rounded-2xl border-[var(--rose)]/45 p-6 text-center text-[var(--ink-primary)]"
        >
          <div className="mb-2 inline-flex rounded-full bg-[var(--rose-soft)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--rose-ink)]">
            SAFETY PAUSE
          </div>
          <h2
            id="safety-pause-heading"
            className="text-lg font-semibold text-[var(--ink-primary)]"
          >
            Take your time — session paused
          </h2>
          <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
            {safetyReason || 'Stop any movement that feels sharp or uncomfortable.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={resumeFromPause}
              className="btn-tactile min-h-11 rounded-full bg-[var(--accent)] px-6 text-xs font-bold text-white"
            >
              Resume Gently
            </button>
            <button
              type="button"
              onClick={handleFinishEarly}
              className="btn-tactile min-h-11 rounded-full border border-[var(--border-strong)] bg-[var(--surface-well)] px-5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              Finish &amp; Log
            </button>
          </div>
        </dialog>
      </div>

      {/* DEDICATED PLAIN-ENGLISH EXERCISE PICKER SHEET */}
      <ExercisePickerSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        allProtocols={ALL_PROTOCOLS}
        selectedProtocolId={protocol.id}
        onSelectProtocol={handleSelectProtocol}
        routines={WORKOUT_ROUTINES}
        activeRoutineId={activeRoutine?.id ?? null}
        onSelectRoutine={handleSelectRoutine}
      />

      {/* STREAMLINED WORKOUT OPTIONS DRAWER */}
      <SessionSettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        side={a11y.hemineglect === 'left' ? 'left' : 'right'}
        stageActive={showLiveStage}
        studioMode={studioMode}
        protocol={protocol}
        onOpenExercisePicker={() => {
          setSettingsOpen(false);
          setPickerOpen(true);
        }}
        activeSide={activeSide}
        onChangeSide={handleChangeSide}
        postureMode={postureMode}
        onChangePostureMode={(m) => {
          setPostureMode(m);
          if (m !== 'auto') {
            detectedSeatedRef.current = m === 'seated_desk';
            setDetectedSeated(m === 'seated_desk');
          }
        }}
        targetRomDeg={effectiveTargetRom}
        defaultTargetRomDeg={protocol.meta.fsm.target_deg}
        onChangeTargetRom={handleChangeTargetRom}
        onResetTargetRom={handleResetTargetRom}
        overlayStyle={overlayStyle}
        onChangeOverlayStyle={setOverlayStyle}
        mirrored={mirrored}
        onToggleMirrored={() => setMirrored((m) => !m)}
        showOverlay={showOverlay}
        onToggleShowOverlay={() => setShowOverlay((s) => !s)}
        tenFootMode={tenFootMode}
        onToggleTenFootMode={() => setTenFootMode((v) => !v)}
        pacerEnabled={pacerEnabled}
        onTogglePacerEnabled={() => setPacerEnabled((v) => !v)}
        dualTaskOpen={dualTaskOpen}
        onToggleDualTaskOpen={() => setDualTaskOpen((v) => !v)}
        isFullscreen={isFullscreen}
        onToggleFullscreen={() => void handleToggleFullscreen()}
        voiceVerbosity={voiceVerbosity}
        onChangeVoiceVerbosity={handleChangeVoiceVerbosity}
        sonificationConfig={sonificationConfig}
        onChangeSonificationMode={handleChangeSonificationMode}
        onChangeSonificationVolume={handleChangeSonificationVolume}
        speechStatus={speechStatus}
        onToggleSpeechListening={handleToggleSpeechListening}
        onTestVoiceCommand={handleTestVoiceCommand}
        ikCal={ikCal}
        onCalibrateIk={handleCalibrateIk}
        onCalibrateNeutralPosture={handleCalibrateNeutralPosture}
        onOpenSafetyCheck={() => setRedFlagOpen(true)}
        romHistory={settingsOpen ? romHistory : []}
        reps={reps}
        metrics={settingsOpen ? hudOutput?.metrics ?? null : null}
        primaryAngleDeg={telemetry?.primary_angle_deg ?? 0}
        onStopSession={stopSession}
      />

      {/* POST-SESSION CHECK-IN DIALOG */}
      <PostSessionCheckInDialog
        open={checkInOpen}
        protocol={protocol}
        repCount={combinedRoutineReps}
        meanRomDeg={
          reps.length > 0
            ? reps.reduce((acc, r) => acc + r.peak_rom_deg, 0) / reps.length
            : combinedRoutinePeakRom
        }
        peakRomDeg={combinedRoutinePeakRom}
        meanLdlj={telemetry?.last_rep_ldlj ?? null}
        meanLsiPct={telemetry?.last_rep_lsi_pct ?? null}
        meanConfidence={
          reps.length > 0
            ? reps.reduce((acc, r) => acc + r.mean_confidence, 0) / reps.length
            : hudOutput?.readiness?.confidence ?? null
        }
        estimatedErrorDeg={hudOutput?.readiness?.estimated_error_deg ?? null}
        reps={reps}
        onClose={() => {
          setCheckInOpen(false);
          if (workoutRef.current.stage === 'complete') {
            stopSession();
          }
        }}
        onSaved={(decision) => {
          announce(`Session logged in ${decision.zone} zone.`);
          onSessionLogged?.(decision);
        }}
      />

      {/* NATIVE <dialog> PRE-SESSION RED-FLAG SAFETY CHECK */}
      <dialog
        ref={redFlagDialogRef}
        aria-labelledby="red-flag-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          setRedFlagOpen(false);
        }}
        onClick={(e) => {
          if (e.target === redFlagDialogRef.current) setRedFlagOpen(false);
        }}
        className="studio-card m-auto w-full max-w-md rounded-2xl p-6 text-[var(--ink-primary)]"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="red-flag-dialog-title" className="text-base font-semibold">
              Pre-Session Safety Check
            </h2>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              Check any acute symptom before starting unsupervised movement.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setRedFlagOpen(false)}
            className="min-h-9 rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--ink-secondary)]"
          >
            Close
          </button>
        </div>

        <div className="mt-4 space-y-2">
          {(
            [
              ['chest_pain_or_shortness_of_breath', 'Chest pain or shortness of breath'],
              ['severe_dizziness_or_vertigo', 'Severe dizziness or spinning vertigo'],
              ['sharp_radiating_pain_or_new_numbness', 'Sharp radiating pain or new numbness'],
              ['acute_swelling_or_joint_locking', 'Acute swelling or mechanical joint locking'],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 py-2 text-xs"
            >
              <input
                type="checkbox"
                checked={redFlags[key]}
                onChange={(e) =>
                  setRedFlags((prev) => ({ ...prev, [key]: e.target.checked }))
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <div className="mt-4">
          {redFlagHold ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--rose)]/40 bg-[var(--rose-soft)] p-3 text-xs text-[var(--rose-ink)]"
            >
              <div className="font-semibold">Hold exercise &amp; consult a clinician</div>
              <ul className="mt-1 list-disc pl-4">
                {redFlagHold.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-ink)]">
              Clear — no listed red flags selected.
            </div>
          )}
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => setRedFlagOpen(false)}
            className="min-h-10 rounded-xl bg-[var(--accent)] px-5 text-xs font-semibold text-white"
          >
            Done
          </button>
        </div>
      </dialog>
    </div>
  );
}
