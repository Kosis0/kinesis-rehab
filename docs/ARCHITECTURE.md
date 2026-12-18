# KINESIS — Technical Architecture Blueprint

## 1. System Pipeline

```mermaid
flowchart LR
    subgraph Sensors["1. Local Sensors (100% On-Device)"]
        CAM["Camera Feed (Webcam / Mobile Cam)"]
        MIC["Microphone (Speech Commands)"]
        SIM["Virtual Patient Simulator (Demo Mode)"]
    end

    subgraph EdgeCV["2. Unified Edge-AI Vision Engine"]
        POSE["PoseLandmarker (33 3D Body Landmarks)"]
        FACE["FaceLandmarker (478 pts + Iris + 52 Blendshapes)"]
        HAND["HandLandmarker (2x21 Finger Landmarks)"]
    end

    subgraph Clinical["3. Biomechanics, Safety & Tracking Engine"]
        FILT["One-Euro Adaptive Smoothing Filters"]
        BIO["3D Joint Angle Kinematics & Rep FSM"]
        FINE["Fine-Motor Tap & Curl Analyzer + Custom Gesture Matcher"]
        EYE["5-Point Calibrated Iris Gaze & Vestibular Tracker"]
        PAIN["Facial Profile Matcher + PSPI Pain/Fatigue Guardian"]
        VOICE["Voice Intent NLU & Spoken TTS Coach"]
    end

    subgraph NativeRust["4. Tauri v2 Rust Core (Win / Mac / Android / iOS)"]
        IPC["Typed Tauri IPC Commands"]
        VAULT["Local Patient Vault & Facial Signatures (OS AppData)"]
        ANALYTICS["Rust ROM Progression & Symmetry Analytics"]
        REPORT["Native Clinical Progress Report Exporter"]
    end

    CAM --> POSE
    CAM --> FACE
    CAM --> HAND
    SIM --> FILT
    MIC --> VOICE

    POSE --> FILT
    FACE --> FILT
    HAND --> FILT

    FILT --> BIO
    FILT --> FINE
    FILT --> EYE
    FILT --> PAIN

    BIO --> IPC
    FINE --> IPC
    EYE --> IPC
    PAIN --> IPC
    VOICE --> IPC

    IPC --> VAULT
    IPC --> ANALYTICS
    IPC --> REPORT
```

---

## 2. Mode-Aware Model Scheduling

To keep CPU/GPU thermals low and sustain real-time performance across laptops and mobile devices, KINESIS never runs every neural network at full frame rate simultaneously:

| Active Mode | Pose (33 pts) | Hands (42 pts) | Face & Iris (478 pts) |
| :--- | :--- | :--- | :--- |
| **Full-Body Rehab** | Full rate (30 FPS) | 8–10 Hz (command check) | 8–10 Hz (pain guardian) |
| **Fine-Motor Hand** | Paused (0 Hz) | Full rate (30–60 FPS) | 8–10 Hz (pain guardian) |
| **Eye / Vestibular** | Paused (0 Hz) | Paused (0 Hz) | Full rate (30–60 FPS) |

- Neural inference runs at 24–30 FPS on downscaled frames while **One-Euro adaptive filters** interpolate smooth 60 FPS motion.
- Biomechanical vector math (3D joint angles, rep state machine, gaze regression, facial profile matching) executes in under 1 ms per frame.

---

## 3. Hybrid Edge-First Privacy & Device Tiering

| Layer | Execution | Data Movement | Design Goal |
| :--- | :--- | :--- | :--- |
| **Camera, Pose, Hands, Eye & Pain Tracking** | 100% On-Device (WebGPU / WASM SIMD) | Nothing leaves device | Zero raw video uploaded; sub-30 ms feedback; full offline capability |
| **Adaptive Hardware Scaling** | 100% On-Device startup benchmark | Local only | Auto-selects `Lite / Balanced / Full` model variants and frame sizes |
| **Patient Vault & Reports** | 100% On-Device (Rust OS AppData) | Local disk only | Stores 32-dim geometric facial signatures (no photos) and session logs |
| **Future Cross-Device Sync** | Optional Cloud API (Opt-in, encrypted) | Numeric JSON metrics only | Syncs ROM angles, rep counts, and pain scores across Win/Mac/Android/iOS |

---

## 4. Planned Directory Layout

```text
kinesis-rehab/
├── docs/
│   └── ARCHITECTURE.md
├── src/
│   ├── engine/
│   │   ├── OneEuroFilter.ts
│   │   ├── BiomechanicsEngine.ts
│   │   ├── FineMotorEngine.ts
│   │   ├── EyeGazeEngine.ts
│   │   ├── FaceProfileAndPainEngine.ts
│   │   ├── VoiceCoachEngine.ts
│   │   ├── MediaPipeHolisticRunner.ts
│   │   └── VirtualPatientSimulator.ts
│   ├── native/
│   │   └── tauriBridge.ts
│   └── components/
│       ├── LiveRehabStage.tsx
│       ├── ExerciseNavigator.tsx
│       ├── PatientProfileModal.tsx
│       ├── SafetyAndVoiceBar.tsx
│       └── ClinicalAnalyticsView.tsx
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    └── src/
        ├── main.rs
        ├── lib.rs
        ├── vault.rs
        ├── analytics.rs
        └── report.rs
```

---

## 5. Verification Strategy

- **TypeScript Unit & Integration Suite (Vitest)**:
  - `biomechanics.test.ts` — 3D joint angles, compensation detection, Rep-Counting FSM
  - `fineMotor.test.ts` — Finger opposition sequence, pinch calipers, custom gesture matching
  - `eyeGaze.test.ts` — 5-point ridge-regression gaze calibration, vestibular pursuit accuracy
  - `faceAndPain.test.ts` — 32-dim facial signature scale/translation invariance, PSPI pain auto-pause
  - `voiceCoach.test.ts` — Voice command NLU parsing
- **Rust Backend Suite (`cargo test`)**:
  - Local patient vault persistence, facial profile matching, longitudinal ROM analytics, HTML/JSON clinical report generation
- **Build & Static Checks**:
  - `npm run typecheck`, `npm run test`, `npm run build`, and `npm run tauri build`
