# KINESIS

**Cross-Platform, Privacy-First AI Physical Therapy, Fine-Motor & Mobility Rehab App**

KINESIS is an at-home physical therapy and neurological/mobility rehabilitation companion built with **Tauri v2 (Rust + TypeScript)** targeting **Windows, macOS, Android, and iOS**. It runs **100% on-device** using hardware-accelerated Edge-AI computer vision (WebGPU / WASM SIMD) so raw camera video never leaves the patient's device.

---

## Core Multimodal Features

1. **Full Head-to-Body 3D Rehab Coach (33 Body Landmarks)**
   - Guides exercises such as Shoulder Abduction / Overhead Reach, Knee Extension / Sit-to-Stand, and Neck & Spine Posture Reset.
   - Renders live joint-angle protractors, counts reps with a hysteresis state machine (`Lift -> Hold -> Lower`), evaluates bilateral symmetry, and detects compensatory torso lean.

2. **Hand & 10-Finger Fine-Motor Therapy + Hands-Free Gestures (42 Hand Landmarks)**
   - Fine-motor drills for stroke recovery, arthritis, carpal tunnel, and hand injury: tracks Thumb-to-Finger Opposition speed/accuracy and full grip-to-extension mobility across all 5 fingers.
   - Across-the-room gesture control (`THUMBS_UP` Start/Resume, `OPEN_PALM` Pause, `PEACE` Next Exercise, `FIST` Hold to Rest) plus a Custom Gesture Adapter for limited hand mobility.

3. **Eye Tracking & Vestibular / Visual Rehab (478 Face + 10 Iris Landmarks)**
   - 5-point ridge-regressed screen gaze calibration, Smooth Pursuit and Saccade focus drills for concussion/vestibular therapy, head-compensation monitoring, and blink-rate eye fatigue detection.
   - Optional Gaze-Dwell button selection (`1.2s` dwell) for hands-free accessibility.

4. **On-Device Facial Profile Recognition & Pain/Fatigue Guardian**
   - Computes a privacy-first 32-dimensional craniofacial geometry signature locally (zero photos stored) to recognize returning patients and load their personal rehab plan and calibrations.
   - PSPI-inspired Discomfort Index (`0-10`) from 52 ARKit blendshapes that gently pauses the set and logs a timestamped event if sustained strain is detected.

5. **Voice Coach & Hands-Free Speech Commands**
   - Real-time TTS coaching cues, rep counts, and rest reminders paired with hands-free speech commands (`"Start exercise"`, `"Pause"`, `"Next exercise"`, `"I feel pain"`, `"Calibrate eyes"`, `"Export report"`).

6. **Virtual Patient Simulator**
   - Deterministic synthetic performer mode enabling full testing of every exercise, eye-tracking drill, fine-motor tap test, pain auto-pause, and clinical report without requiring a live webcam.

---

## Architecture Overview

- **Runtime**: Tauri v2 compiled Rust core (`src-tauri/`) with a TypeScript + React UI.
- **Edge-AI Vision**: Quantized MediaPipe `.task` models running on-device via WebGPU/WebGL2 with WASM SIMD fallback.
- **Mode-Aware Model Scheduling**: Dynamically allocates inference budget to only the active rehab modality (e.g., pausing full-body pose during fine-motor or vestibular eye drills).
- **Hybrid Edge-First Privacy**: All video, landmarks, and facial signatures remain 100% local in the OS AppData vault. Any future cross-device sync is strictly opt-in, encrypted, and numeric-only.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full technical blueprint.

---

## Prerequisites & Planned Quickstart

### Windows (Current Development Host)
- **Node.js** `24+` & `npm`
- **Microsoft Edge WebView2** (pre-installed on Windows 11)
- **Rust (`rustup`, `rustc`, `cargo`)** + **Visual Studio 2022 Build Tools** (`Desktop development with C++`) for compiling native binaries

### Cross-Platform Packaging (Later Phases)
- **Android**: Android Studio (SDK/NDK), JDK 17+, and Rust Android targets
- **macOS & iOS**: macOS with Xcode (or automated GitHub Actions macOS runners)

---

## Project Roadmap

- [x] **Phase 1**: Repository initialization, desktop workspace setup, and technical architecture blueprint
- [ ] **Phase 2**: Tauri v2 Rust core (patient vault, facial signature matching, ROM analytics, clinical report exporter)
- [ ] **Phase 3**: Edge-AI vision pipeline, One-Euro smoothing, biomechanics, fine-motor, eye gaze, and pain guardian engines
- [ ] **Phase 4**: Clinical Studio UI, Virtual Patient Simulator, and automated Vitest + Cargo test suites
- [ ] **Phase 5**: Cross-platform packaging (Windows, macOS, Android, iOS) and optional encrypted numeric-only sync
