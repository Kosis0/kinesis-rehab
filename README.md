# KINESIS v3

**Zero-Network, Privacy-First Home Exercise & Movement Tracking Companion**

KINESIS is an evidence-informed, clinician-guided home exercise, fine-motor, and balance tracking companion built with **Rust/WASM (`kinesis-core`, `kinesis-ik`, `kinesis-rx`, `kinesis-sim`) + Tauri v2 + React 19**. It runs **100% on-device** with a strict zero-network Content Security Policy so raw camera frames, audio, and landmarks never leave the user's device.

> **Important Scope & Wellness Posture:** KINESIS is an **Evidence-Informed Home Exercise & Movement Tracking Companion** designed for general wellness and clinician-guided adjunct tracking. It is non-diagnostic and does **not** diagnose, cure, treat, or prevent any medical condition or disease. Always consult a licensed healthcare professional before starting or modifying a rehabilitation program.

---

## Core Architecture Highlights (KINESIS v3)

1. **Single-Source-of-Truth Pure-Rust Clinical Engine (Native + WASM)**
   - `crates/kinesis-ik`: Anatomically-constrained rigid-bone Inverse Kinematics solver locking subject-specific segment lengths and clamping physiological joint limits (preventing hyperextension and occlusion teleportation).
   - `crates/kinesis-core`: Shared biomechanics, signal filtering, fine-motor tracking, pre-session red-flag safety screening, and longitudinal analytics—compiled to **WASM** (inside a dedicated Vision Web Worker) and **native Rust** (Tauri v2 core, CLI benchmarks, `proptest` fuzzing).
   - `crates/kinesis-rx`: Closed-loop **Silbernagel Traffic-Light** adaptive dosing + 24-hour flare-up loop (self-reported NRS 0–10, no automated facial pain inference), standardized **PROM** scorers (`PSFS`, `QuickDASH`, `KOOS-JR`, `NDI`), and offline signed `.kinesis-rx` / QR prescription schema.
   - `crates/kinesis-sim`: Deterministic synthetic ground-truth generator with 5 clinical personas for zero-webcam verification and regression testing.

2. **Universal Engine + 5 Clinical Specialty Packs**
   - Declarative JSON Exercise Protocol DSL (`protocols/schema/protocol.schema.json`) validated with AJV and Rust `serde`.
   - Ships **10 starter protocols** spanning 5 specialty packs:
     - **Orthopedic MSK** (`ortho_msk`) — Shoulder Abduction, Shoulder Flexion, Seated Knee Extension, Hip Abduction (+ `QuickDASH`, `KOOS-JR`)
     - **Neuro & Post-Stroke Motor Control** (`neuro_stroke`) — Reaching Smoothness (LDLJ/DTW), Bilateral Arm Raise (LSI symmetry)
     - **Hand, Wrist & Fine-Motor** (`hand_fine_motor`) — Thumb-to-Finger Opposition (ITI/CV, fatigue slope), Grip-to-Extension (MCP/PIP/DIP, enslaving index, non-diagnostic 4–12 Hz tremor band)
     - **Balance, Gait & Fall-Prevention** (`balance_gait`) — Sit-to-Stand velocity & knee alignment
     - **Ergonomics & Posture** (`ergonomics_posture`) — Cervical Posture Reset (+ `NDI`, universal `PSFS`)

3. **Zero-Network Privacy, Biometric Governance & Security**
   - Strict CSP locks `connect-src 'self' ipc: http://ipc.localhost;` — zero external runtime network requests.
   - SHA-256 verified local model bundling (`models/manifest.json`).
   - **Default Login**: Local Profile + Argon2id PIN / Native OS Biometric (Windows Hello / Android BiometricPrompt / Face ID / Touch ID).
   - **Opt-In 32-dim Facial Profile Matching**: Strictly opt-in accessibility feature gated behind an explicit **BIPA / GDPR Art. 9** consent ledger with retention expiry and 1-click cryptographic wipe.
   - **Phase 2 Vault & Interoperability**: **AEAD-Sealed In-Memory SQLite (`XChaCha20-Poly1305`)** (`KVLT v1` envelope with atomic temp-file/rename, zero plaintext `.db`/`-wal`/`-shm` on disk) + OS Keyring DEK + tamper-evident SHA-256 hash-chained audit log + Ed25519 `.kinesis-rx` verification + **HL7 FHIR R4 Bundle** (`LOINC`, `SNOMED CT`, `UCUM`) + XSS-safe print-ready SOAP HTML report.

4. **Two-Tier Offline Voice Architecture (Phase 3 Implemented)**
   - **Tier 1 (Active)**: Native Rust `crates/kinesis-speech` (`cpal` 16 kHz capture -> resampler & 512-sample chunker -> TTS echo suppressor -> adaptive VAD + clinical command grammar / BPE `keywords.txt` for `sherpa-onnx` Zipformer KWS + native offline OS TTS via `tts`), exposed over 9 typed `tauri-specta` IPC commands & events (`kinesis://voice-command`, `kinesis://speech-status`), paired with zero-network browser OS TTS, harmonic Web Audio sonification, and always-on hotkey/gesture/gaze-dwell parity.
   - **Tier 2 (Opt-In Pack)**: **Moonshine Tiny Streaming** (~26–34 MB, 18–70 ms) for optional offline note dictation. *(Whisper Tiny rejected due to 300–1,140 ms+ CPU lag on short commands.)*

5. **Pluggable Multi-Backend Vision & Optional Local-LAN Sensor Fusion**
   - Provider-agnostic `VisionProvider` contract: lightweight **MediaPipe Tasks Vision** (default), optional high-precision **RTMPose WholeBody (133 keypoints via ONNX Runtime WebGPU)**, and native mobile tiers (**Android CameraX + NNAPI**, **Apple Vision / ARKit TrueDepth**).
   - Future Local-LAN Phone Companion (zero cloud): orthogonal **Dual-Camera Stereo DLT** triangulation (~3°–5° error) and **100 Hz Phone-as-IMU EKF** fusion (`< 2°–3°` error).

---

## Platform Rollout Order

1. **Windows Desktop (WebView2)** — MVP (current priority)
2. **Android** — Tauri v2 Mobile + Local-LAN Phone Companion
3. **iOS** — Tauri v2 Mobile + ARKit TrueDepth tier
4. **macOS** — WKWebView Universal `.dmg`
5. **Opt-In Zero-Knowledge E2EE Sync** — Client-side XChaCha20-Poly1305 numeric-only sync

---

## Current Phase Status & Roadmap

- [x] **Phase 0**: Minimal Rust/WASM toolchain, KINESIS v3 docs, compliance foundations (`ISO 14971`, `IEC 62304 SOUP`, RTM, BIPA/GDPR map), zero-network Tauri config, model manifest, Cargo workspace, and 10 validated starter protocols
- [x] **Phase 1**: Pure-Rust/WASM clinical engine (`kinesis-ik`, `kinesis-core`, `kinesis-rx`, `kinesis-sim`) + ground-truth & WASM parity tests
- [x] **Phase 2**: `kinesis-vault` (AEAD-sealed in-memory SQLite with `XChaCha20-Poly1305` + OS Keyring DEK + SHA-256 audit chain + cryptographic shred), `kinesis-fhir` (HL7 FHIR R4 + XSS-safe SOAP HTML report), Ed25519 `.kinesis-rx` verification, and `src-tauri` with `tauri-specta`
- [x] **Phase 3**: Dedicated Vision Web Worker (1-slot drop-oldest backpressure, `.close()` hygiene, 30-frame EMA 38 ms thermal watchdog, GPU→CPU fallback), local SHA-256 verified MediaPipe Pose/Hand models + strict-CSP ESM loader, `kinesis-speech` (`cpal`, 16 kHz resampler, VAD, TTS echo suppressor, clinical grammar & BPE `keywords.txt`, cue queue, OS TTS, 9 `tauri-specta` IPC commands), harmonic Web Audio sonification, and default interactive **Live Camera Studio** (60 FPS Canvas2D anatomical/goniometer/hand overlay, Virtual Mirror fallback, and Engine Sandbox)
- [x] **Phase 4**: WCAG 2.2 AAA Clinical Studio UI ("Nordic Clinical Instrument" with bundled variable fonts & 4 themes including **Warm Amber Low-Glare** and **High-Contrast AAA**), **Hemineglect Spatial Anchor**, **5-Sec Launch-to-Rehab Home** with Kind Streaks, **10-Foot Active Rehab HUD**, **Velocity Pacer Ghost**, **Dual-Task Neuro mode** (color-blind safe Stroop + Serial Math + Dual-Task Cost), **Post-Session Silbernagel v2 Check-In**, **Clinical & Rx Center** (SVG ROM ±MDC95 + companion table, 4 interactive PROMs, offline pure-TS `.kinesis-rx` QR code, SOAP HTML preview & FHIR R4 export), and **5-Persona Virtual Patient Studio**
- [x] **Phase 5 (In-Repo QA & Hardening)**: Playwright E2E + `axe-core` WCAG 2.2 AAA suite across all 4 themes & Hemineglect anchor, zero-network egress audit, 54,000-frame (30-min equivalent) Vision/WASM soak test, Tauri vault IPC bridge + First-Run Onboarding + 24h Silbernagel loop, lazy hand model loading, and bundle code-splitting *(signed Windows installer & `libclang`-backed `sherpa-onnx` KWS require host LLVM + signing cert)*
- [ ] **Phase 6**: Android → iOS → Local-LAN Phone Companion (Stereo DLT + 100 Hz IMU EKF) → macOS → Opt-In Zero-Knowledge E2EE Sync

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) and [docs/compliance/](./docs/compliance/) for full technical and compliance documentation.

---

## Developer Quickstart (Phase 0–3)

```powershell
# Ensure Rust cargo bin is on PATH
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"

# Validate all 10 starter protocols against JSON Schema & verify pinned local models
npm run validate:protocols
npm run models:fetch
npm run models:check

# Run Rust formatting, strict lints, and workspace unit/property/ground-truth tests
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# Build WASM (browser + Node test targets)
npm run build:wasm
npm run build:wasm:node

# Typecheck, run Vitest suites (WASM parity, Vision Worker, Audio/Speech), and build frontend
npm run typecheck
npm run test
npm run build

# Launch the interactive Live Camera Studio locally (100% offline)
npm run dev
```
