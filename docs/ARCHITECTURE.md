# KINESIS v3 — Technical Architecture Blueprint

> **Posture:** Evidence-Informed Home Exercise & Movement Tracking Companion (non-diagnostic, clinician-guided, wellness/adjunct). Zero raw video, audio, or biometric templates leave the device. Future clinical validation / SaMD Class II readiness is engineered in from Day 1 via `docs/compliance/`.

---

## 1. System Topology (Zero-Network, Single-Source-of-Truth)

```mermaid
flowchart TB
    subgraph PatientUI["Main Thread (React 19 + WCAG 2.2 AAA + 10-Foot HUD + i18n)"]
        HOME["5-Sec Launch-to-Rehab + PROMs (PSFS / QuickDASH / KOOS-JR / NDI)"]
        HUD["10-Foot HUD + Live Velocity Pacer Ghost + Harmonic Sonification"]
        DUAL["Cognitive-Motor Dual-Task Layer + Photophobia / Hemineglect Modes"]
        CLIN["Clinician Protocol Studio (.kinesis-rx QR) & SOAP / FHIR Analytics"]
    end

    subgraph VisionLayer["Dedicated Vision Web Worker (OffscreenCanvas + 1-Slot Backpressure)"]
        VP["Pluggable VisionProvider (MediaPipe Lite/Full | RTMPose ONNX | ARKit)"]
        WASM["kinesis-core + kinesis-ik (Rust -> WASM): IK, DTW, LDLJ, Fine-Motor"]
        WATCH["Mode-Aware Scheduler + Thermal/FPS Watchdog + .close() Hygiene"]
    end

    subgraph Companion["Optional Local-LAN Phone Companion (Android/iOS, Zero Cloud)"]
        CAM2["2nd Orthogonal Camera (Stereo DLT Triangulation)"]
        IMU["100Hz 6-DoF Phone IMU (EKF Visual-Inertial Fusion)"]
    end

    subgraph NativeRust["Tauri v2 Native Rust Workspace (tauri-specta Type-Safe IPC)"]
        RX["kinesis-rx: Silbernagel Traffic-Light Adaptive Dosing + 24h Flare Loop"]
        SPEECH["kinesis-speech: cpal -> Silero VAD -> sherpa-onnx KWS (<50ms) + OS TTS"]
        VAULT["kinesis-vault: AEAD-Sealed In-Memory SQLite (XChaCha20-Poly1305) + OS Keyring + Audit Chain + Shred"]
        FHIR["kinesis-fhir: HL7 FHIR R4 Bundle (LOINC/SNOMED/UCUM) + Print SOAP PDF"]
        SIM["kinesis-sim: Ground-Truth Kinematics, Noise/Occlusion & 5 Clinical Personas"]
    end

    HOME --> HUD
    HUD -- "Transferable ImageBitmap (drop-oldest)" --> VisionLayer
    CAM2 -. "Local Wi-Fi WebRTC/WS (Optional, Phase 6)" .-> WASM
    IMU -. "Local Wi-Fi 100Hz IMU (Optional, Phase 6)" .-> WASM
    VP --> WASM
    WATCH --> VP
    WASM -- "60Hz IK Telemetry + DTW Quality + Cues" --> HUD
    PatientUI <-- "tauri-specta Typed Commands & Events" --> NativeRust
    SPEECH --> PatientUI
    RX --> VAULT
    VAULT --> FHIR
    SIM --> WASM
```

---

## 2. Leak-Free 60 FPS Frame Pipeline & Backpressure

```mermaid
sequenceDiagram
    participant Cam as Camera Stream
    participant Main as UI Main Thread (60 FPS)
    participant Worker as Vision Web Worker
    participant MP as VisionProvider (WebGL2/WASM)
    participant Core as kinesis-core + kinesis-ik (WASM)

    Cam->>Main: Frame arrives (30/60 Hz)
    alt Worker BUSY (inFlight == true)
        Main->>Main: Drop frame immediately (zero queue buildup)
    else Worker IDLE
        Main->>Main: createImageBitmap(video) & inFlight = true
        Main->>Worker: postMessage({ bitmap, tsMs, mode }, [bitmap])
        Worker->>MP: detectForVideo(bitmap, tsMs) per active modality schedule
        Worker-->>Main: Normalized SkeletonFrame (pose / hands)
        Worker->>Core: solve IK -> filter -> biomechanics/fine-motor
        Core-->>Worker: TelemetryFrame (ROM, LDLJ, LSI, DTW, Cues)
        Worker->>Worker: finally { bitmap.close(); mpMasks.close(); }
        Worker-->>Main: postMessage({ telemetry, latencyMs })
        Main->>Main: inFlight = false; render HUD & update Thermal Watchdog
    end
```

---

## 3. Mode-Aware Model Scheduling

| Active Modality | Pose (33 pts) | Hands (2x21 pts) |
| :--- | :--- | :--- |
| **`full_body` / `balance`** | Full rate (30 FPS) | Paused (0 Hz; opt-in `<= 8 Hz` if `enableGestures` enabled) |
| **`posture`** | Full rate (30 FPS) | Paused (0 Hz) |
| **`fine_motor`** | Paused (0 Hz) | Full rate (30–60 FPS) |

- Neural inference runs on downscaled frames while **One-Euro + Kalman filters** smooth motion to 60 FPS.
- Thermal watchdog tracks a 30-frame EMA of inference latency, stepping down capture resolution (`640x480 -> 480x360 -> 320x240`) and model tier (`full -> lite`) if latency exceeds 38 ms for 3 seconds, and auto-falling back from WebGL2 to WASM SIMD on `webglcontextlost`.

---

## 4. The 8 KINESIS v3 Clinical & Systems Breakthroughs

1. **Anatomically-Constrained Inverse Kinematics (`crates/kinesis-ik`)** — Calibrates subject-specific rigid bone lengths from neutral frames (median over high-visibility frames), blends low-visibility joints safely against prior pose, enforces exact bone-length preservation (`< 1e-4 m`), and clamps physiological hinge limits (elbow `0°–155°`, knee `0°–150°`).
2. **Pluggable `VisionProvider` Abstraction** — Normalized `SkeletonFrame` contract decoupling clinical math from inference backends: MediaPipe Lite/Full (default), RTMPose WholeBody 133-pt SimCC ONNX (optional high-precision desktop pack), Android CameraX + NNAPI, Apple Vision / ARKit TrueDepth, and `Synthetic`.
3. **Sakoe-Chiba DTW Trajectory & Eccentric Control (`crates/kinesis-core/src/dtw.rs`)** — Phase-normalizes reps to 64 samples and scores continuous trajectory fidelity, flagging **eccentric collapse** (lowering `< 0.55 × target_eccentric_s`), **ballistic momentum cheating** (early-ascent trunk angular velocity `> 35°/s`), and **pain-avoidance hesitation arcs**.
4. **Optional Local-LAN Phone Companion (Phase 6)** — Pairs Android/iOS companion over local Wi-Fi (zero cloud) for either **Orthogonal Dual-Camera Stereo DLT triangulation** (`~3°–5°` error) or **100 Hz Phone-as-IMU EKF fusion** (`< 2°–3°` error).
5. **Closed-Loop Adaptive Clinical Dosing (`crates/kinesis-rx`)** — Implements the **Silbernagel Traffic-Light Pain-Monitoring Model** (Green `0–2` gradual progress `<= 10%`, Amber `3–5` maintain, Red `>= 6`, next-day flare, or rising resting pain trend deload `25%`) plus validated PROM scorers (**PSFS**, **QuickDASH**, **KOOS-JR** with HSS interval lookup table, **NDI**).
6. **Offline Signed Prescriptions (`.kinesis-rx` / QR)** — Clinicians export Ed25519-signed protocol bundles containing safe ROM ceilings, hold durations, reps/sets, and red flags; patients return SOAP-note HTML/PDF + **HL7 FHIR R4 Bundle** (`LOINC`, `SNOMED CT`, `UCUM`).
7. **Cognitive-Motor Dual-Task Neuro Mode & Harmonic Sonification** — Computes **Dual-Task Cost** (`(single - dual) / single * 100%`) and maps joint angle/target proximity to continuous harmonic Web Audio cues for proprioception and low-vision accessibility.
8. **Behavioral Adherence & Within-Set Fatigue Auto-Stop** — 5-second launch-to-rehab flow, Live Velocity Pacer Ghost, kind streaks (never punishing pain/rest days), and automatic fatigue warning when recent reps drop ROM `> 15%` or LDLJ worsens substantially.

---

## 5. Universal Engine + 5 Clinical Specialty Packs

| Specialty Pack | Key Protocols (10 Starter JSONs) | Embedded PROMs | Primary Clinical Metrics |
| :--- | :--- | :--- | :--- |
| **`ortho_msk`** | Shoulder Abduction, Shoulder Flexion, Seated Knee Extension, Hip Abduction | `QuickDASH`, `KOOS-JR`, `PSFS` | Plane-projected ROM, `MDC95`, Eccentric DTW, Shoulder Hike / Trunk Lean |
| **`neuro_stroke`** | Reaching Smoothness, Bilateral Arm Raise | `QuickDASH`, `PSFS` | **LDLJ** smoothness, Bilateral **LSI %**, Dual-Task Cost, Hemineglect HUD |
| **`hand_fine_motor`** | Thumb-to-Finger Opposition, Grip-to-Extension | `QuickDASH`, `PSFS` | MCP/PIP/DIP curl, ITI/CV, Finger Enslaving, Fatigue Slope, non-diagnostic 4–12 Hz Tremor |
| **`balance_gait`** | Sit-to-Stand | `KOOS-JR`, `PSFS` | 5x STS velocity, knee alignment, trunk tilt control |
| **`ergonomics_posture`** | Cervical Posture Reset | `NDI`, `PSFS` | Craniovertebral alignment, hold stability ($\sigma$), fatigue cadence |

---

## 6. Two-Tier Offline Voice Architecture (Phase 3 Implemented)

| Tier | Engine | Model Size | CPU Latency | Role |
| :--- | :--- | :---: | :---: | :--- |
| **Tier 1 (Active)** | `crates/kinesis-speech` (`cpal` + 16 kHz resampler + TTS echo suppressor + VAD + clinical grammar / `sherpa-onnx` Zipformer BPE `keywords.txt` + OS TTS) | ~3.5–12 MB | `< 50 ms` | Constrained clinical command spotting (`"stop"`, `"pause"`, `"I feel pain"`, `"start"`, `"next"`, `"repeat"`, `"calibrate"`, `"resume"`, `"reset"`) + priority spoken coaching cues |
| **Tier 2 (Opt-In)** | Moonshine Tiny Streaming | ~26–34 MB | 18–70 ms | Optional free-form offline symptom note dictation (~12% WER on short utterances) |
| *Rejected* | *Whisper Tiny* | *39–75 MB* | *300–1,140 ms+* | *Too slow for short-utterance interactive commands due to rigid 30s window* |

Voice is always paired with instant hotkeys (`Space`, `P`, `S`/`Esc`, `C`, `R`, `N`), hold-confirmed gestures, and anti-Midas-touch Gaze-Dwell selection (`src/audio/speechBridge.ts`).

---

## 7. Security, Zero-Network CSP & Biometric Privacy

- **Zero-Network CSP (`src-tauri/tauri.conf.json`)**: `connect-src 'self' ipc: http://ipc.localhost;` — blocks all external HTTP/WS egress at the webview layer.
- **Model Integrity (`models/manifest.json`)**: SHA-256 checksums enforced before bundling or loading.
- **Authentication**: Default = Local Profile + Argon2id PIN / native OS Biometric (Windows Hello, Android BiometricPrompt, Touch ID/Face ID). On-device **32-dim Facial Profile Matching** is strictly opt-in behind an explicit BIPA / GDPR Art. 9 consent record, retention expiry, and 1-click cryptographic wipe.
- **Encryption at Rest (Phase 2 — Implemented)**: **AEAD-Sealed In-Memory SQLite (`XChaCha20-Poly1305`)** (`KVLT v1` authenticated envelope). Active SQLite runs strictly in RAM so zero plaintext `.db`, `-wal`, or `-shm` files ever touch disk; every mutation seals with a fresh 24-byte CSPRNG nonce (8-byte header as AAD) and writes atomically via temp file + `sync_all()` + rename. The 256-bit DEK is stored in the native OS Keyring (`keyring` crate). Chosen over SQLCipher because it avoids OpenSSL/Perl/NASM toolchain fragility on Windows MSVC, Android, and iOS while reusing the exact same `XChaCha20-Poly1305` cipher planned for Phase 6 zero-knowledge E2EE sync. Supports SHA-256 hash-chained audit logging and CSPRNG overwrite cryptographic shred (`shred_file` + DEK deletion).

---

## 8. Workspace Layout

```text
kinesis-rehab/
├── Cargo.toml                           # Rust workspace (Phase 0–2: ik, core, rx, sim, vault, fhir, src-tauri)
├── package.json                         # React 19, Vite, TS strict, Tailwind v4, Vitest, AJV
├── protocols/
│   ├── schema/protocol.schema.json      # JSON Schema Draft-07 for Exercise Protocol DSL
│   └── *.json                           # 10 validated starter protocols across 5 packs
├── models/
│   └── manifest.json                    # Pinned local model entries & SHA-256 manifest
├── scripts/
│   ├── fetch-models.mjs                 # Phase 3 checksum-verified model fetcher
│   └── validate-protocols.mjs           # AJV protocol schema validator
├── docs/
│   ├── ARCHITECTURE.md                  # This document
│   └── compliance/                      # ISO 14971, IEC 62304 SOUP, RTM, BIPA/GDPR map
├── crates/
│   ├── kinesis-ik/                      # Anatomically-constrained rigid-bone IK solver
│   ├── kinesis-core/                    # Filters, plane gate, DTW, biomechanics, fine-motor, analytics (+ WASM)
│   ├── kinesis-rx/                      # Silbernagel adaptive dosing, PROMs, prescription schema
│   ├── kinesis-sim/                     # Deterministic PRNG, 5 clinical personas & ground-truth test suite
│   ├── kinesis-vault/                   # AEAD-sealed in-memory SQLite (XChaCha20-Poly1305), OS Keyring, Ed25519, audit chain
│   ├── kinesis-fhir/                    # HL7 FHIR R4 Bundle (LOINC/SNOMED/UCUM) & self-contained SOAP HTML report
│   └── kinesis-speech/                  # Phase 3: cpal 16 kHz capture, resampler, VAD, echo guard, grammar/BPE KWS, OS TTS
├── src-tauri/
│   ├── Cargo.toml / build.rs / src/     # Tauri v2 shell + 41 typed tauri-specta commands (32 vault/FHIR/Rx + 9 speech)
│   ├── tauri.conf.json                  # Zero-network CSP & Tauri v2 app metadata
│   └── capabilities/main.json           # Least-privilege capability manifest
└── src/
    ├── bindings.ts                      # Auto-generated by tauri-specta
    ├── vision/                          # Phase 3: Vision Web Worker, MediaPipe provider, SHA-256 verifier, scheduler, thermal watchdog, camera & 1-slot client
    ├── audio/                           # Phase 3: Harmonic Web Audio sonification, priority cue queue, Tauri/browser speech + hotkey/gesture/dwell bridge
    ├── camera/                          # Live Camera Studio, guided Canvas2D overlay, useOverlayCanvas hook, Preview/Settings drawer
    ├── clinical/                        # Vault IPC bridge (vaultBridge.ts), PROMs, Silbernagel v2, SOAP/FHIR generators
    ├── studio/                          # Today home (24h loop + habit point), Onboarding, Vault PIN Lock, Clinical Rx, Virtual Lab
    ├── demo/                            # Phase 1: Engine Sandbox labs (Movement/IK, Pain/Safety, Gaze/Dwell, Smoothness/Protocols)
    ├── main.tsx / App.tsx               # Live Camera Studio (default) + Engine Sandbox switcher
    └── __tests__/wasmParity.test.ts     # Vitest native-vs-WASM numeric parity tests
```

---

## 9. Platform Rollout & Verification Strategy

**Platform Order:** Windows Desktop (WebView2) → Android → iOS → macOS → Opt-In Zero-Knowledge E2EE Sync.

**Phase 0/1 Verification Gates:**
1. `cargo fmt --all -- --check`
2. `cargo clippy --workspace --all-targets -- -D warnings`
3. `cargo test --workspace` (unit, `proptest` fuzzing, `kinesis-sim` ground-truth MAE `<= 2.0°`, 0 false reps under noise/occlusion, LDLJ sign invariants, DTW eccentric collapse, fine-motor tremor peak, red-flag screening, Silbernagel + PROM exactness)
4. `npm run validate:protocols` (all 10 JSON protocols pass Draft-07 schema)
5. `npm run build:wasm` & `npm run build:wasm:node`
6. `npm run typecheck`, `npm run test` (Vitest WASM parity `< 1e-5`), `npm run build`
