export interface RoutineExerciseItem {
  protocolId: string;
  sets: number;
  repsPerSet: number;
  restS: number;
  transitionCue: string;
}

export interface WorkoutRoutine {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  focusArea: string;
  seatedFriendly: boolean;
  estimatedMinutes: number;
  items: readonly RoutineExerciseItem[];
}

export interface RoutineCompletedItemStats {
  protocolId: string;
  repsCompleted: number;
  peakRomDeg: number;
}

export interface RoutineSessionProgress {
  routineId: string;
  currentItemIndex: number;
  completedItems: Array<RoutineCompletedItemStats>;
}

export const WORKOUT_ROUTINES: readonly WorkoutRoutine[] = [
  {
    id: 'morning_shoulder_mobility',
    title: 'Morning Shoulder & Posture Flow',
    subtitle: 'Resets tall neck posture and gently opens overhead shoulder range, seated or standing.',
    badge: 'Daily Mobility',
    focusArea: 'Neck & Shoulders',
    seatedFriendly: true,
    estimatedMinutes: 9,
    items: [
      {
        protocolId: 'posture_cervical_reset',
        sets: 2,
        repsPerSet: 8,
        restS: 30,
        transitionCue: 'Sit or stand tall side-on to settle your neck before lifting your arms.',
      },
      {
        protocolId: 'ortho_shoulder_abduction',
        sets: 2,
        repsPerSet: 8,
        restS: 35,
        transitionCue: 'Face the camera with shoulders soft for smooth side arm raises.',
      },
      {
        protocolId: 'ortho_shoulder_flexion',
        sets: 2,
        repsPerSet: 8,
        restS: 35,
        transitionCue: 'Turn side-on to finish with calm forward arm raises.',
      },
    ],
  },
  {
    id: 'desk_neck_hand_reset',
    title: 'Desk Relief & Hand Dexterity',
    subtitle: 'Eases screen stiffness and wakes up supple finger and thumb control right from your chair.',
    badge: 'Desk Break',
    focusArea: 'Neck, Wrist & Hand',
    seatedFriendly: true,
    estimatedMinutes: 8,
    items: [
      {
        protocolId: 'posture_cervical_reset',
        sets: 2,
        repsPerSet: 8,
        restS: 25,
        transitionCue: 'Sit tall near your screen and gently lengthen the back of your neck.',
      },
      {
        protocolId: 'hand_grip_extension',
        sets: 2,
        repsPerSet: 10,
        restS: 25,
        transitionCue: 'Bring one relaxed hand into view for soft fist curls and wide finger spreads.',
      },
      {
        protocolId: 'hand_thumb_opposition',
        sets: 2,
        repsPerSet: 12,
        restS: 25,
        transitionCue: 'Keep your open palm facing the camera for unhurried thumb-to-finger taps.',
      },
    ],
  },
  {
    id: 'lower_body_strength_balance',
    title: 'Knee, Hip & Balance Builder',
    subtitle: 'Builds thigh strength from a chair before progressing to supported hip stability and sit-to-stand.',
    badge: 'Strength & Balance',
    focusArea: 'Knees, Hips & Balance',
    seatedFriendly: false,
    estimatedMinutes: 11,
    items: [
      {
        protocolId: 'ortho_seated_knee_extension',
        sets: 2,
        repsPerSet: 10,
        restS: 35,
        transitionCue: 'Start seated side-on in a sturdy chair to wake up your thigh muscles gently.',
      },
      {
        protocolId: 'ortho_hip_abduction',
        sets: 2,
        repsPerSet: 8,
        restS: 40,
        transitionCue: 'Stand facing the camera with light fingertip support on your chair for steady side leg lifts.',
      },
      {
        protocolId: 'balance_sit_to_stand',
        sets: 2,
        repsPerSet: 8,
        restS: 45,
        transitionCue: 'Place your sturdy chair side-on to finish with smooth, controlled sit-to-stand reps.',
      },
    ],
  },
  {
    id: 'neuro_control_symmetry',
    title: 'Smooth Control & Symmetry Flow',
    subtitle: 'Combines even two-arm movement, calm reaching, fine fingertip coordination, and balanced standing.',
    badge: 'Control & Flow',
    focusArea: 'Symmetry & Coordination',
    seatedFriendly: false,
    estimatedMinutes: 13,
    items: [
      {
        protocolId: 'neuro_bilateral_arm_raise',
        sets: 2,
        repsPerSet: 8,
        restS: 40,
        transitionCue: 'Face the camera squarely and guide both arms upward at a calm, matching pace.',
      },
      {
        protocolId: 'neuro_reaching_smoothness',
        sets: 2,
        repsPerSet: 8,
        restS: 40,
        transitionCue: 'Sit tall side-on and glide your hand smoothly forward without leaning.',
      },
      {
        protocolId: 'hand_thumb_opposition',
        sets: 2,
        repsPerSet: 12,
        restS: 30,
        transitionCue: 'Rest your forearm comfortably with palm forward for light, steady fingertip taps.',
      },
      {
        protocolId: 'balance_sit_to_stand',
        sets: 2,
        repsPerSet: 8,
        restS: 45,
        transitionCue: 'Finish with your sturdy chair side-on—press evenly through both feet to stand tall.',
      },
    ],
  },
];

export function findWorkoutRoutine(id: string): WorkoutRoutine {
  const found = WORKOUT_ROUTINES.find((routine) => routine.id === id);
  if (found) return found;
  const fallback = WORKOUT_ROUTINES[0];
  if (!fallback) {
    throw new Error('No bundled workout routines found.');
  }
  return fallback;
}

export function createRoutineProgress(routine: WorkoutRoutine): RoutineSessionProgress {
  return {
    routineId: routine.id,
    currentItemIndex: 0,
    completedItems: [],
  };
}

export function completeCurrentRoutineItem(
  progress: RoutineSessionProgress,
  routine: WorkoutRoutine,
  stats: { repsCompleted: number; peakRomDeg: number },
): {
  progress: RoutineSessionProgress;
  nextItem: RoutineExerciseItem | null;
  routineCompleted: boolean;
} {
  const currentItem = routine.items[progress.currentItemIndex];
  if (!currentItem) {
    return {
      progress,
      nextItem: null,
      routineCompleted: true,
    };
  }

  const safeReps = Number.isFinite(stats.repsCompleted) ? Math.max(0, stats.repsCompleted) : 0;
  const safePeakRom = Number.isFinite(stats.peakRomDeg) ? Math.max(0, stats.peakRomDeg) : 0;

  const nextIndex = progress.currentItemIndex + 1;
  const nextItem = routine.items[nextIndex] ?? null;
  const nextProgress: RoutineSessionProgress = {
    routineId: routine.id,
    currentItemIndex: nextIndex,
    completedItems: [
      ...progress.completedItems,
      {
        protocolId: currentItem.protocolId,
        repsCompleted: safeReps,
        peakRomDeg: safePeakRom,
      },
    ],
  };

  return {
    progress: nextProgress,
    nextItem,
    routineCompleted: nextItem === null,
  };
}
