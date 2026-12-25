export interface Landmark3D {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export interface Point2 {
  x: number;
  y: number;
}

export interface PoseFrame {
  ts_ms: number;
  world_landmarks: Landmark3D[];
  image_landmarks: Point2[];
}

export interface PostureMetrics {
  shoulderTiltDeg: number;
  headRollDeg: number;
  headPitchDeg: number;
  headYawDeg: number;
  forwardHeadDelta: number;
  earShoulderOffsetNorm: number;
  postureScore0To100: number;
  status: 'aligned' | 'mild_drift' | 'correct_now';
  calibratedBaseline: boolean;
}

export interface LowerBodyMetrics {
  leftKneeFlexDeg: number;
  rightKneeFlexDeg: number;
  leftValgusDeg: number;
  rightValgusDeg: number;
  hipLevelDeg: number;
  stanceSymmetryPct: number;
  hipHeightNorm: number;
  verticalVelocityNorm: number;
  phase: 'seated' | 'rising' | 'standing' | 'lowering';
  lowerBodyVisible: boolean;
}

export interface CoachingCue {
  ts_ms: number;
  priority: 'info' | 'form_correction' | 'fatigue_warning' | 'safety_pause';
  code: string;
  message: string;
}

export interface TelemetryFrame {
  ts_ms: number;
  primary_angle_deg: number;
  secondary_angle_deg: number | null;
  fsm_state: 'idle' | 'ascending' | 'holding' | 'descending' | string;
  rep_count: number;
  hold_progress: number;
  last_rep_ldlj: number | null;
  last_rep_lsi_pct: number | null;
  last_rep_dtw_score: number | null;
  fatigue_warning: boolean;
  active_compensations: string[];
  confidence: number;
  cues: CoachingCue[];
}

export interface TrajectoryQuality {
  quality_score_0_100: number;
  tempo_score_0_100: number;
  dtw_distance: number;
  concentric_s: number;
  hold_s: number;
  eccentric_s: number;
  eccentric_ratio: number | null;
  eccentric_collapse: boolean;
  momentum_cheating: boolean;
  hesitation_arcs_deg: Array<[number, number]>;
}

export interface RepSummary {
  rep_index: number;
  peak_rom_deg: number;
  target_rom_used_deg: number;
  hold_ms: number;
  hold_met: boolean;
  hold_sd_deg: number;
  ldlj_smoothness: number | null;
  ldlj_concentric: number | null;
  ldlj_eccentric: number | null;
  lsi_pct: number | null;
  trajectory_quality: TrajectoryQuality;
  compensations: string[];
  duration_ms: number;
  mean_confidence: number;
}

export interface AnatomicalJointAngles {
  left_shoulder_abduction_deg: number;
  right_shoulder_abduction_deg: number;
  left_shoulder_flexion_deg: number;
  right_shoulder_flexion_deg: number;
  left_elbow_flexion_deg: number;
  right_elbow_flexion_deg: number;
  left_knee_flexion_deg: number;
  right_knee_flexion_deg: number;
  trunk_lateral_tilt_deg: number;
  trunk_forward_tilt_deg: number;
}

export interface ProcessPoseResult {
  telemetry: TelemetryFrame;
  completed_rep: RepSummary | null;
  max_bone_error_m: number;
  clamped_joints: string[];
  joint_angles: AnatomicalJointAngles;
  solved_landmarks: Landmark3D[];
}

export interface CalibrationReadiness {
  framing_ok: boolean;
  distance_ok: boolean;
  plane_ok: boolean;
  lighting_ok: boolean;
  yaw_offset_deg: number;
  estimated_error_deg: number;
  confidence: number;
  guidance: string[];
}

export interface RedFlagScreen {
  chest_pain_or_shortness_of_breath: boolean;
  severe_dizziness_or_vertigo: boolean;
  sharp_radiating_pain_or_new_numbness: boolean;
  acute_swelling_or_joint_locking: boolean;
}

export type RedFlagResult =
  | 'Clear'
  | { HoldAndConsultClinician: { reasons: string[] } };

export interface ProtocolMeta {
  id: string;
  version: string;
  pack: string;
  name: string;
  description: string;
  modality: string;
  required_plane: string;
  coding: {
    loinc: string;
    snomed_body_site: string;
    ucum_unit: string;
  };
  mdc95: number;
  recommended_proms: string[];
  bilateral: boolean;
  primary_joint?: {
    proximal: string;
    vertex: string;
    distal: string;
    projection: string;
  } | null;
  cues?: {
    setup: string;
    ascent: string;
    hold: string;
    descent: string;
    complete: string;
  };
  fsm: {
    rest_max_deg: number;
    entry_deg: number;
    target_deg: number;
    hold_ms: number;
    exit_deg: number;
    min_rep_ms: number;
    target_concentric_s: number;
    target_eccentric_s: number;
  };
  compensations: Array<{
    type: string;
    max_value: number;
    debounce_ms: number;
    cue: string;
  }>;
  safety: {
    max_session_min: number;
    red_flags: string[];
  };
}
