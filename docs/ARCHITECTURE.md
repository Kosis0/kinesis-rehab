# KINESIS v3 — Technical Architecture Blueprint

> **Posture:** Cloud-First, Edge-Vision Evidence-Informed Home Exercise & Movement Tracking Companion (non-diagnostic, clinician-guided, wellness/adjunct). Raw camera video, microphone PCM, and landmark streams remain **100% on-device**. Structured account data (profiles, sessions, check-ins, PROMs, preferences) syncs to Supabase Auth + Postgres (RLS), and optional authenticated Cloud Neural TTS routes cue text through a quota-enforced Edge Function. Future clinical validation / SaMD Class II readiness is engineered in from Day 1 via `docs/compliance/`.

---

## 1. System Topology (Cloud-First Account Sync + On-Device Vision)

```mermaid
flowchart TB
    subgraph PatientUI["Main Thread (React 19 + WCAG 2.2 AAA + 10-Foot HUD)"]
        HOME["5-Sec Launch-to-Rehab + PROMs (PSFS / QuickDASH / KOOS-JR / NDI)"]
        HUD["10-Foot HUD + Velocity Pacer Ghost + Harmonic Sonification"]
        DUAL["Cognitive-Motor Dual-Task Layer + Photophobia / Hemineglect Modes"]
        CLIN["Clinician Protocol Studio (.kinesis-rx QR) & SOAP / FHIR Analytics"]
    end

    subgraph VisionLayer["Dedicated Vision Web Worker (OffscreenCanvas + 1-Slot Backpressure)"]
        VP["Pluggable VisionProvider (MediaPipe Lite/Full | RTMPose ONNX | ARKit)"]
        WASM["kinesis-core + kinesis-ik (Rust -> WASM): IK, DTW, LDLJ, Fine-Motor"]
        WATCH["Mode-Aware Scheduler + Thermal/FPS Watchdog + .close() Hygiene"]
    end

    subgraph CloudLayer["KINESIS Cloud (Supabase + Edge Functions)"]
        AUTH["Supabase Auth (PKCE, Email Verification, Recovery)"]
        DB["Postgres + RLS: profiles, sessions, check-ins, PROMs, TTS quota"]
        TTS["Edge Function: tts-synthesize -> Google Cloud TTS (25k chars/day)"]
        DEL["Edge Function: delete-account (GDPR Art. 17 Erasure)"]
    end

    subgraph NativeRust["Tauri v2 Native Rust Workspace (tauri-specta Type-Safe IPC)"]
        RX["kinesis-rx: Silbernagel Traffic-Light Adaptive Dosing + 24h Flare Loop"]
        SPEECH["kinesis-speech: cpal -> SPSC Ring -> Echo Guard -> EnergyVad + OS TTS"]
        VAULT["kinesis-vault: KVLT v2 In-Memory SQLite (XChaCha20-Poly1305) + OS Keyring + HMAC Audit"]
        FHIR["kinesis-fhir: HL7 FHIR R4 Bundle (LOINC/SNOMED/UCUM) + Print SOAP HTML"]
        SIM["kinesis-sim: Ground-Truth Kinematics, Noise/Occlusion & 5 Clinical Personas"]
    end

    HOME --> HUD
    HUD -- "Transferable ImageBitmap (drop-oldest)" --> VisionLayer
    VP --> WASM
    WATCH --> VP
    WASM -- "60Hz IK Telemetry + DTW Quality + Cues" --> HUD
    PatientUI <-- "HTTPS + PKCE JWT (Structured Data Only)" --> CloudLayer
    AUTH --> DB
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
- Hand landmarker assets are lazily loaded and SHA-256 verified only when `fine_motor` / `complete` or opt-in gestures are enabled.
- MediaPipe `ModuleFactory` receives the verified `wasmBinary` directly inside the worker (avoiding duplicate fetches and `blob:` requests under Tauri's strict CSP).
- Thermal watchdog skips only cold frame #1, tracks an EMA of inference latency, steps down capture resolution (`640x480 -> 480x360 -> 320x240`) and model tier (`full -> lite`) under sustained load, steps back up once `< 18 ms` for `>= 20 s`, and auto-falls back from WebGL2 to WASM SIMD on `webglcontextlost`.

---

## 4. The 8 KINESIS v3 Clinical & Systems Capabilities

1. **Anatomically-Constrained Inverse Kinematics (`crates/kinesis-ik`)** — Calibrates subject-specific rigid bone lengths from neutral frames (median over high-visibility frames), blends low-visibility joints safely against prior pose, enforces exact bone-length preservation (`< 1e-4 m`), and clamps physiological hinge limits.
2. **Pluggable `VisionProvider` Abstraction** — Normalized `SkeletonFrame` contract decoupling clinical math from inference backends: MediaPipe Lite/Full (default), RTMPose WholeBody 133-pt SimCC ONNX (optional future pack), Android CameraX + NNAPI, Apple Vision / ARKit TrueDepth, and `Synthetic`.
3. **Sakoe-Chiba DTW Trajectory & Eccentric Control (`crates/kinesis-core/src/dtw.rs`)** — Phase-normalizes reps to 64 samples and scores continuous trajectory fidelity, flagging **eccentric collapse**, **ballistic momentum cheating**, and **pain-avoidance hesitation arcs**.
4. **Cloud-First Offline-Safe Sync (`src/backend/cloudSync.ts`)** — Authenticated PKCE sync of structured profiles, sessions, check-ins, PROMs, and preferences to Supabase Postgres (RLS), with paginated reads, tombstone (`deleted_at`) propagation, deterministic local/cloud merge, finite-number sanitization, single-flight sync locking, and unsynced-change warnings on sign-out.
5. **Closed-Loop Adaptive Clinical Dosing (`crates/kinesis-rx`)** — Implements the **Silbernagel Traffic-Light Pain-Monitoring Model** (Green `0–2` gradual progress `<= 10%`, Amber `3–5` maintain, Red `>= 6`, next-day flare, or rising resting pain trend deload `25%`) plus validated PROM scorers (**PSFS**, **QuickDASH**, **KOOS-JR** with HSS interval lookup table, **NDI**).
6. **Offline Signed Prescriptions (`.kinesis-rx` / QR)** — Clinicians export Ed25519-signed protocol bundles containing safe ROM ceilings, hold durations, reps/sets, and red flags; patients return SOAP-note HTML/PDF + **HL7 FHIR R4 Bundle** (`LOINC`, `SNOMED CT`, `UCUM`).
7. **Cognitive-Motor Dual-Task Neuro Mode & Harmonic Sonification** — Computes **Dual-Task Cost** (`(single - dual) / single * 100%`) and maps joint angle/target proximity to continuous harmonic Web Audio cues with a `DynamicsCompressorNode` limiter and lazy harmonic oscillators.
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

## 6. Hybrid Voice Architecture (Active OS/Cloud Neural TTS + Planned KWS)

| Tier | Engine | Status | Role |
| :--- | :--- | :---: | :--- |
| **Active Local** | `crates/kinesis-speech` (`cpal` 16 kHz -> lock-free `SpscRing` -> DSP thread -> resampler -> atomic `EchoSuppressor` -> `EnergyVad` + clinical grammar + OS `tts`) & browser `speechSynthesis` | **Active** | Offline speech cues, safety preemption (`safety_pause` clears queued cues and falls back immediately to local OS TTS if uncached), and mic command groundwork |
| **Active Cloud TTS** | `supabase/functions/tts-synthesize` -> Google Cloud Text-to-Speech (JWT-authenticated, 25,000 chars/day Postgres quota) + client IndexedDB 150-entry LRU cache | **Active (Opt-In)** | Natural neural coaching voice; only synthesized cue text is sent (no audio, video, or clinical history) |
| **Planned Tier 1 KWS** | `sherpa-onnx` Zipformer KWS (~12 MB) + Silero VAD (~1.8 MB) | *Planned* | On-device keyword spotting (`"stop"`, `"pause"`, `"I feel pain"`, etc.) once `libclang` toolchain integration lands |
| **Planned Tier 2** | Moonshine Tiny Streaming (~30 MB) | *Planned* | Optional offline free-form symptom note dictation |

Voice is always paired with instant hotkeys (`Space`, `P`, `S`/`Esc`, `C`, `R`, `N`), hold-confirmed gestures, and anti-Midas-touch Gaze-Dwell selection (`src/audio/speechBridge.ts`). Hotkeys ignore open `<dialog>` and interactive input targets.

---

## 7. Security, CSP, Cloud-First Privacy & Native Vault

- **Tauri CSP (`src-tauri/tauri.conf.json`)**: `connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost https://trantxrmlmyklwwlpdpe.supabase.co;` — allows only local IPC and the configured KINESIS Supabase project origin; blocks arbitrary third-party egress.
- **Model Integrity (`models/manifest.json`)**: Fail-closed SHA-256 verification before loading in `modelVerifier.ts` and atomic temp-file/rename verification in `scripts/fetch-models.mjs`.
- **Cloud Authentication & Erasure**: Supabase Auth using PKCE flow, explicit sign-up cloud-sync consent checkbox, neutral anti-enumeration sign-up errors, `PASSWORD_RECOVERY` flow, single-flight sync lock, and authenticated `delete-account` Edge Function (GDPR Art. 17).
- **Local Vault (`crates/kinesis-vault`)**: **AEAD-Sealed In-Memory SQLite (`XChaCha20-Poly1305`)** (`KVLT v2`, 64 KiB bucket-padded envelope with HKDF-SHA256 subkeys, atomic `.bak` + Windows rename retry, `.rotating` recovery, zero plaintext `.db`/`-wal`/`-shm` on disk). Keyed HMAC-SHA256 audit log verified on open. Vault `vaultProfileId` is isolated from Supabase `activeProfileId`. 30-minute idle vault lock in `VaultSessionState`.
- **Biometric Governance**: Default auth uses email/password (cloud) and optional local PIN / OS Biometric (native vault). Opt-in 32-dim facial profile matching remains strictly gated behind explicit **BIPA / GDPR Art. 9** consent with retention expiry and 1-click wipe.

---

## 8. Workspace Layout

```text
kinesis-rehab/
├── Cargo.toml                           # Rust workspace (ik, core, rx, sim, vault, fhir, speech, src-tauri)
├── package.json                         # React 19, Vite, TS strict, Tailwind v4, Vitest, Playwright, AJV
├── supabase/
│   ├── config.toml                      # Supabase project & Edge Function config
│   ├── migrations/                      # Hardened Postgres schema, RLS policies & TTS quota RPC
│   └── functions/                       # tts-synthesize (quota-enforced) & delete-account (GDPR Art. 17)
├── protocols/                           # JSON Schema Draft-07 & 10 validated starter protocols
├── models/manifest.json                 # Pinned local model entries & SHA-256 manifest
├── scripts/                             # fetch-models.mjs (atomic verify) & validate-protocols.mjs
├── docs/                                # ARCHITECTURE.md & compliance/ (ISO 14971, SOUP, RTM, BIPA/GDPR)
├── crates/                              # kinesis-ik, kinesis-core, kinesis-rx, kinesis-sim, kinesis-vault, kinesis-fhir, kinesis-speech
├── src-tauri/                           # Tauri v2 shell, Android keystore plugin & tauri-specta commands
└── src/
    ├── bindings.ts                      # Auto-generated by tauri-specta
    ├── backend/                         # supabaseClient.ts (PKCE) & cloudSync.ts (offline-safe merge/pagination)
    ├── auth/                            # AuthContext.tsx (authEpochRef, deleteAccount) & AuthIntroFlow.tsx
    ├── vision/                          # Vision Web Worker, MediaPipe provider (wasmBinary injection), verifier, watchdog
    ├── audio/                           # Harmonic sonification, cueQueue, cloudTtsClient (LRU), speechBridge
    ├── camera/                          # LiveCameraStudio, overlayRenderer, useOverlayCanvas, ExerciseAnimator
    ├── clinical/                        # vaultBridge.ts, clinicalLogic.ts, prescriptionCrypto.ts, qrMatrix.ts
    ├── studio/                          # Today home, WelcomeFlow, VaultLockDialog, ClinicalRxView, VirtualPatientStudio
    └── demo/                            # Lazy Engine Sandbox labs & useKinesisWasm hook
```

---

## 9. Platform Rollout & Verification Strategy

**Platform Order:** Windows Desktop (WebView2) → Android → iOS → macOS.

**Verification Gates:**
1. `npm run validate:protocols`
2. `cargo fmt --all -- --check`
3. `cargo clippy --workspace --all-targets -- -D warnings`
4. `cargo test --workspace` (unit, `proptest`, `kinesis-sim` ground truth, `tauri-specta` bindings)
5. `npm run build:wasm` & `npm run build:wasm:node`
6. `npm run typecheck`, `npm test`, `npm run build`
7. `npm run test:e2e` (Playwright E2E, allowed-origin egress guard, `axe-core` WCAG 2.2 AAA sweep, soak test)
