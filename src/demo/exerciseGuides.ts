export type PreviewMotionKind =
  | 'shoulder_abduction'
  | 'shoulder_flexion'
  | 'bilateral_arm_raise'
  | 'forward_reach'
  | 'cervical_chin_tuck'
  | 'thumb_opposition'
  | 'grip_extension'
  | 'sit_to_stand'
  | 'seated_knee_extension'
  | 'hip_abduction';

export interface CompensationGuideCue {
  shortPill: string;
  spoken: string;
}

export interface ExerciseGuide {
  protocolId: string;
  plainTitle: string;
  tagline: string;
  positionHint: string;
  motionKind: PreviewMotionKind;
  setupSteps: readonly [string, string, string];
  phaseCues: {
    setup: string;
    ascent: string;
    hold: string;
    descent: string;
  };
  compensationCues: Readonly<Record<string, CompensationGuideCue>>;
  commonMistake: string;
  defaultSets: number;
  defaultRepsPerSet: number;
  defaultRestS: number;
  estimatedMinutes: number;
  demoImageUrl?: string;
  demoVideoUrl?: string;
}

export const EXERCISE_GUIDES: Readonly<Record<string, ExerciseGuide>> = {
  ortho_shoulder_abduction: {
    protocolId: 'ortho_shoulder_abduction',
    plainTitle: 'Side Arm Raise',
    tagline: 'Builds smooth overhead shoulder mobility with relaxed posture.',
    positionHint: 'Stand or sit facing the camera',
    motionKind: 'shoulder_abduction',
    setupSteps: [
      'Stand or sit facing the camera with both arms relaxed at your sides.',
      'Lift your arm smoothly out to the side toward the glowing target.',
      'Pause if anything feels sharp or pinchy—move only in a comfortable arc.',
    ],
    phaseCues: {
      setup: 'Face the camera with your arms relaxed at your sides.',
      ascent: 'Slowly raise your arm out toward the glowing target.',
      hold: 'Hold steady with your shoulder soft and neck relaxed.',
      descent: 'Lower your arm slowly with full control.',
    },
    compensationCues: {
      shoulder_hike: {
        shortPill: 'Relax shoulder',
        spoken: 'Let your shoulder drop away from your ear.',
      },
      torso_lateral_lean: {
        shortPill: 'Stand tall',
        spoken: 'Keep your chest tall and centered over your hips.',
      },
    },
    commonMistake: 'Avoid shrugging your shoulder upward toward your ear as your arm rises.',
    defaultSets: 3,
    defaultRepsPerSet: 10,
    defaultRestS: 45,
    estimatedMinutes: 4,
  },

  ortho_shoulder_flexion: {
    protocolId: 'ortho_shoulder_flexion',
    plainTitle: 'Forward Arm Raise',
    tagline: 'Restores comfortable forward reaching for daily shelves and tasks.',
    positionHint: 'Stand or sit sideways to the camera',
    motionKind: 'shoulder_flexion',
    setupSteps: [
      'Turn sideways so the camera clearly sees your working shoulder and arm.',
      'Float your arm smoothly forward and upward toward the target arc.',
      'Stop gently below any pinching sensation and keep your breath easy.',
    ],
    phaseCues: {
      setup: 'Turn sideways so your working shoulder is clearly in view.',
      ascent: 'Lift your arm smoothly forward toward the target.',
      hold: 'Pause softly at the top without arching your back.',
      descent: 'Lower your arm slowly back to your side.',
    },
    compensationCues: {
      torso_forward_lean: {
        shortPill: 'Keep chest lifted',
        spoken: 'Keep your ribcage stacked quietly over your hips.',
      },
      shoulder_hike: {
        shortPill: 'Relax shoulder',
        spoken: 'Soften the top of your shoulder as your arm glides up.',
      },
    },
    commonMistake: 'Avoid leaning backward or arching your lower back to lift higher.',
    defaultSets: 3,
    defaultRepsPerSet: 10,
    defaultRestS: 45,
    estimatedMinutes: 4,
  },

  neuro_bilateral_arm_raise: {
    protocolId: 'neuro_bilateral_arm_raise',
    plainTitle: 'Two-Arm Even Raise',
    tagline: 'Practices balanced, symmetrical control across both arms together.',
    positionHint: 'Stand or sit squarely facing the camera',
    motionKind: 'bilateral_arm_raise',
    setupSteps: [
      'Face the camera squarely so both shoulders, arms, and hips are in view.',
      'Raise both arms together at an even pace, aiming for matching height.',
      'Keep your shoulders easy and stop if either side feels strained.',
    ],
    phaseCues: {
      setup: 'Face the camera squarely with both arms resting comfortably.',
      ascent: 'Raise both arms together to match the target height.',
      hold: 'Hold both hands steady at an even level.',
      descent: 'Lower both arms together smoothly.',
    },
    compensationCues: {
      torso_lateral_lean: {
        shortPill: 'Stand tall',
        spoken: 'Keep your torso balanced evenly between both hips.',
      },
      shoulder_hike: {
        shortPill: 'Relax shoulder',
        spoken: 'Let both shoulders rest low and easy as you lift.',
      },
    },
    commonMistake: 'Avoid rushing one arm ahead of the other—smoothness beats speed.',
    defaultSets: 3,
    defaultRepsPerSet: 8,
    defaultRestS: 45,
    estimatedMinutes: 4,
  },

  neuro_reaching_smoothness: {
    protocolId: 'neuro_reaching_smoothness',
    plainTitle: 'Guided Forward Reach',
    tagline: 'Trains calm, steady reaching without jerky starts or stops.',
    positionHint: 'Sit sideways with your back tall',
    motionKind: 'forward_reach',
    setupSteps: [
      'Sit comfortably side-on to the camera with your back resting tall.',
      'Glide your hand forward smoothly as if reaching to touch a soft light.',
      'Stop cleanly before your trunk tips forward or your shoulder feels tight.',
    ],
    phaseCues: {
      setup: 'Sit tall side-on to the camera with your arm resting quietly.',
      ascent: 'Glide your hand smoothly forward toward the target.',
      hold: 'Rest your hand lightly at the target point.',
      descent: 'Draw your arm smoothly back toward your body.',
    },
    compensationCues: {
      torso_forward_lean: {
        shortPill: 'Keep chest lifted',
        spoken: 'Reach with your arm while keeping your back tall and still.',
      },
      shoulder_hike: {
        shortPill: 'Relax shoulder',
        spoken: 'Keep your shoulder soft as your hand floats forward.',
      },
    },
    commonMistake: 'Avoid leaning your chest forward to finish the reach.',
    defaultSets: 3,
    defaultRepsPerSet: 8,
    defaultRestS: 45,
    estimatedMinutes: 4,
  },

  posture_cervical_reset: {
    protocolId: 'posture_cervical_reset',
    plainTitle: 'Gentle Chin Tuck',
    tagline: 'Eases desk stiffness by gently lengthening the back of your neck.',
    positionHint: 'Sit tall sideways looking ahead',
    motionKind: 'cervical_chin_tuck',
    setupSteps: [
      'Sit tall sideways to the camera and gaze straight ahead at eye level.',
      'Glide your chin softly straight back, as if closing a tiny drawer.',
      'Stop right away if you feel any sharp neck pain, tingling, or dizziness.',
    ],
    phaseCues: {
      setup: 'Sit tall sideways to the camera with eyes level.',
      ascent: 'Glide the back of your head softly toward the wall behind you, keeping eyes level.',
      hold: 'Hold gently while breathing easily through your nose.',
      descent: 'Release back to a relaxed neutral head position.',
    },
    compensationCues: {
      cervical_protraction: {
        shortPill: 'Glide back gently',
        spoken: 'Glide the back of your head softly toward the wall behind you rather than tipping your chin down.',
      },
    },
    commonMistake: 'Avoid nodding your chin down toward your chest—think straight backward.',
    defaultSets: 2,
    defaultRepsPerSet: 8,
    defaultRestS: 30,
    estimatedMinutes: 3,
  },

  hand_thumb_opposition: {
    protocolId: 'hand_thumb_opposition',
    plainTitle: 'Thumb-to-Finger Taps',
    tagline: 'Builds nimble fingertip coordination and calm hand control.',
    positionHint: 'Hold palm toward the camera',
    motionKind: 'thumb_opposition',
    setupSteps: [
      'Rest your forearm comfortably with your open palm facing the camera.',
      'Touch your thumb lightly to index, middle, ring, and pinky in order.',
      'Open your hand softly between taps and pause if fingers cramp or ache.',
    ],
    phaseCues: {
      setup: 'Hold your open palm calmly inside the frame.',
      ascent: 'Touch your thumb lightly to the next glowing fingertip.',
      hold: 'Keep each touch soft and unhurried.',
      descent: 'Open your fingers wide and relaxed between taps.',
    },
    compensationCues: {},
    commonMistake: 'Avoid pressing too hard—light, relaxed fingertip touches build better control.',
    defaultSets: 2,
    defaultRepsPerSet: 12,
    defaultRestS: 30,
    estimatedMinutes: 3,
  },

  hand_grip_extension: {
    protocolId: 'hand_grip_extension',
    plainTitle: 'Soft Fist & Spread',
    tagline: 'Keeps fingers supple from gentle close to full open extension.',
    positionHint: 'Hold open hand inside frame',
    motionKind: 'grip_extension',
    setupSteps: [
      'Rest your wrist comfortably with your whole hand clearly visible.',
      'Curl all fingers into a soft, easy fist, then spread them comfortably wide.',
      'Stop short of white-knuckling or any sharp knuckle or tendon pain.',
    ],
    phaseCues: {
      setup: 'Hold your relaxed open hand inside the frame.',
      ascent: 'Curl all fingers gently into a soft fist.',
      hold: 'Hold softly without squeezing hard.',
      descent: 'Spread your fingers wide and long.',
    },
    compensationCues: {},
    commonMistake: 'Avoid clenching tightly—aim for a smooth, unstrained range.',
    defaultSets: 2,
    defaultRepsPerSet: 10,
    defaultRestS: 30,
    estimatedMinutes: 3,
  },

  balance_sit_to_stand: {
    protocolId: 'balance_sit_to_stand',
    plainTitle: 'Sit-to-Stand',
    tagline: 'Strengthens legs and balance for confident everyday standing.',
    positionHint: 'Sturdy chair side-on to camera',
    motionKind: 'sit_to_stand',
    setupSteps: [
      'Place a sturdy chair side-on to the camera with clear space around your feet.',
      'Press evenly through both feet to stand tall, then sit back down softly.',
      'Use light hand support on your thighs or chair arms if dizzy or unsteady.',
    ],
    phaseCues: {
      setup: 'Sit near the front edge of your sturdy chair with feet flat.',
      ascent: 'Press gently through your feet and stand smoothly tall.',
      hold: 'Stand tall and balanced for a steady breath.',
      descent: 'Reach your hips back and lower softly to the chair.',
    },
    compensationCues: {
      torso_forward_lean: {
        shortPill: 'Keep chest lifted',
        spoken: 'Drive gently through your heels as your chest lifts up.',
      },
      knee_valgus: {
        shortPill: 'Keep knee aligned',
        spoken: 'Keep both knees tracking smoothly over your toes.',
      },
    },
    commonMistake: 'Avoid dropping suddenly back into the chair—lower down as if sitting on eggs.',
    defaultSets: 3,
    defaultRepsPerSet: 8,
    defaultRestS: 60,
    estimatedMinutes: 4,
  },

  ortho_seated_knee_extension: {
    protocolId: 'ortho_seated_knee_extension',
    plainTitle: 'Seated Knee Straighten',
    tagline: 'Wakes up thigh strength gently without putting weight on the knee.',
    positionHint: 'Sit sideways with full leg in view',
    motionKind: 'seated_knee_extension',
    setupSteps: [
      'Sit upright sideways to the camera so your hip, knee, and ankle show clearly.',
      'Straighten your lower leg gently until it feels comfortably long.',
      'Avoid locking the knee hard and stop if you feel sharp joint pain.',
    ],
    phaseCues: {
      setup: 'Sit tall sideways with your feet resting quietly below your knees.',
      ascent: 'Straighten your lower leg smoothly toward the target.',
      hold: 'Hold softly as if gently pushing your heel toward the far wall.',
      descent: 'Lower your foot slowly back down to rest.',
    },
    compensationCues: {
      torso_forward_lean: {
        shortPill: 'Stand tall',
        spoken: 'Keep your back resting tall without slumping as you lift.',
      },
    },
    commonMistake: 'Avoid swinging your foot up with momentum—keep the lift calm and controlled.',
    defaultSets: 3,
    defaultRepsPerSet: 10,
    defaultRestS: 45,
    estimatedMinutes: 4,
  },

  ortho_hip_abduction: {
    protocolId: 'ortho_hip_abduction',
    plainTitle: 'Standing Side Leg Lift',
    tagline: 'Builds steady hip strength and side-to-side balance control.',
    positionHint: 'Face camera with chair support',
    motionKind: 'hip_abduction',
    setupSteps: [
      'Stand facing the camera with light fingertip support on a sturdy chair.',
      'Glide one leg gently out to the side while keeping your toes pointing forward.',
      'Stop as soon as your hips try to tip or you feel uncomfortable pinching.',
    ],
    phaseCues: {
      setup: 'Stand tall facing the camera with light hand support.',
      ascent: 'Glide your leg smoothly out to the side, toes forward.',
      hold: 'Hold steady while keeping your upper body quiet and tall.',
      descent: 'Return your foot smoothly back under your hip.',
    },
    compensationCues: {
      torso_lateral_lean: {
        shortPill: 'Stand tall',
        spoken: 'Keep your torso upright rather than leaning over your standing leg.',
      },
    },
    commonMistake: 'Avoid leaning your upper body away to lift the leg higher—small and steady wins.',
    defaultSets: 3,
    defaultRepsPerSet: 10,
    defaultRestS: 45,
    estimatedMinutes: 4,
  },
};

export const ALL_GUIDE_PROTOCOL_IDS: readonly string[] = Object.keys(EXERCISE_GUIDES);

export function getExerciseGuide(protocolId: string): ExerciseGuide {
  return (
    EXERCISE_GUIDES[protocolId] ??
    EXERCISE_GUIDES.ortho_shoulder_abduction!
  );
}
