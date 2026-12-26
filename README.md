# KINESIS v3

**Cloud-First, Edge-Vision Home Exercise & Movement Tracking Companion**

KINESIS is an evidence-informed, clinician-guided home exercise, fine-motor, and balance tracking companion built with **Rust/WASM (`kinesis-core`, `kinesis-ik`, `kinesis-rx`, `kinesis-sim`) + Tauri v2 + React 19 + Supabase**. Camera video frames, MediaPipe pose/hand inference, rigid-bone IK, and biomechanics telemetry stay **100% on-device**; structured account data (profiles, workout sessions, daily check-ins, PROMs, and preferences) syncs **Cloud-First** to Supabase Auth + Postgres with Row-Level Security (RLS) so progress follows the user across phone and desktop while keeping local client load light.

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

3. **Cloud-First Account Sync, On-Device Vision & Local Encrypted Vault**
   - **On-device vision**: Raw camera frames, hand/pose landmarks, and IK computation never leave the device; MediaPipe assets are SHA-256 verified against `models/manifest.json` (fail-closed) with WASM binary injection directly into the worker loader.
   - **Cloud-First structured sync (`src/backend/cloudSync.ts`)**: Supabase Auth (PKCE flow, explicit sign-up cloud sync consent) + Postgres with strict RLS policies (`user_profiles`, `workout_sessions`, `daily_check_ins`, `prom_records`) plus offline merge, soft-delete propagation, and pagination.
   - **GDPR Art. 17 erasure**: Authenticated `delete-account` Edge Function (`supabase/functions/delete-account`) permanently deletes the user's cloud account and synced data; two-step `DELETE` confirmation in Settings -> Account.
   - **Content Security Policy**: Restricts `connect-src` to `'self' ipc: http://ipc.localhost https://ipc.localhost` plus the configured Supabase project origin (`https://trantxrmlmyklwwlpdpe.supabase.co`).
   - **Native Tauri Encrypted Vault (`crates/kinesis-vault`)**: Local encrypted companion store (`KVLT v2` 64 KiB padded `XChaCha20-Poly1305` in-memory SQLite, zero plaintext `.db`/`-wal`/`-shm` on disk, OS Keyring DEK, keyed HMAC-SHA256 audit chain verified on open, Ed25519 `.kinesis-rx` verification, HL7 FHIR R4 + XSS-safe SOAP HTML report). Vault profile ID (`vaultProfileId`) is cleanly separated from the Supabase cloud account ID.
   - **Opt-In 32-dim Facial Profile Matching**: Strictly opt-in accessibility feature gated behind an explicit **BIPA / GDPR Art. 9** consent ledger with retention expiry and 1-click cryptographic wipe.

4. **Hybrid Voice Architecture (Active OS/Cloud Neural TTS + Planned KWS)**
   - **Active Speech & Audio (`crates/kinesis-speech`, `src/audio/`)**: Native Rust `cpal` 16 kHz capture -> lock-free SPSC ring + DSP thread -> resampler & 512-sample chunker -> atomic TTS echo suppressor -> `EnergyVad` + clinical command grammar -> native offline OS TTS (`tts`), exposed over typed `tauri-specta` IPC commands & events, paired with browser `speechSynthesis`, harmonic Web Audio sonification, and always-on hotkey/gesture/gaze-dwell parity.
   - **Cloud Neural TTS (`supabase/functions/tts-synthesize`)**: Authenticated Supabase Edge Function proxying Google Cloud Text-to-Speech (25,000 chars/day quota enforced server-side via Postgres RPC), with client-side IndexedDB LRU caching (150 entries) and instant local OS fallback for uncached `safety_pause` cues.
   - **Planned**: `sherpa-onnx` Zipformer KWS integration (requires `libclang` build tooling) and optional **Moonshine Tiny Streaming** dictation pack.

5. **Pluggable Multi-Backend Vision & Optional Local-LAN Sensor Fusion**
   - Provider-agnostic `VisionProvider` contract: lightweight **MediaPipe Tasks Vision** (default, lazy hand model loading), optional high-precision **RTMPose WholeBody (133 keypoints via ONNX Runtime WebGPU)**, and native mobile tiers (**Android CameraX + NNAPI**, **Apple Vision / ARKit TrueDepth**).
   - Future Local-LAN Phone Companion (no cloud video relay): orthogonal **Dual-Camera Stereo DLT** triangulation (~3°–5° error) and **100 Hz Phone-as-IMU EKF** fusion (`< 2°–3°` error).

---

## Platform Rollout Order

1. **Windows Desktop (WebView2)** — MVP (current priority)
2. **Android** — Tauri v2 Mobile (`npm run android:build:release`) + Local-LAN Phone Companion
3. **iOS** — Tauri v2 Mobile + ARKit TrueDepth tier
4. **macOS** — WKWebView Universal `.dmg`

---

## Current Phase Status & Roadmap

- [x] **Phase 0**: Rust/WASM toolchain, KINESIS v3 docs, compliance foundations (`ISO 14971`, `IEC 62304 SOUP`, RTM, BIPA/GDPR map), Tauri config, model manifest, Cargo workspace, and 10 validated starter protocols
- [x] **Phase 1**: Pure-Rust/WASM clinical engine (`kinesis-ik`, `kinesis-core`, `kinesis-rx`, `kinesis-sim`) + ground-truth & WASM parity tests
- [x] **Phase 2**: `kinesis-vault` (`KVLT v2` 64 KiB padded AEAD-sealed in-memory SQLite with `XChaCha20-Poly1305` + OS Keyring DEK + HMAC-SHA256 audit chain + cryptographic shred), `kinesis-fhir` (HL7 FHIR R4 + XSS-safe SOAP HTML report), Ed25519 `.kinesis-rx` verification, and `src-tauri` with `tauri-specta`
- [x] **Phase 3**: Dedicated Vision Web Worker (1-slot drop-oldest backpressure, `.close()` hygiene, thermal watchdog, GPU→CPU fallback), local SHA-256 verified MediaPipe Pose/Hand models, `kinesis-speech` (`cpal`, lock-free ring, resampler, `EnergyVad`, TTS echo suppressor, clinical grammar, OS TTS, `tauri-specta` IPC), harmonic Web Audio sonification, and interactive **Live Camera Studio**
- [x] **Phase 4**: WCAG 2.2 AAA Clinical Studio UI (bundled variable fonts, 4 themes including **Warm Amber Low-Glare** and **High-Contrast AAA**), **Hemineglect Spatial Anchor**, **5-Sec Launch-to-Rehab Home**, **10-Foot Active Rehab HUD**, **Velocity Pacer Ghost**, **Dual-Task Neuro mode**, **Post-Session Silbernagel v2 Check-In**, **Clinical & Rx Center** (SVG ROM ±MDC95 + companion table, 4 PROMs, offline pure-TS `.kinesis-rx` QR code, SOAP HTML preview & FHIR R4 export), and **5-Persona Virtual Patient Studio**
- [x] **Phase 5 (Cloud-First Hardening, QA & Bundle Diet)**: Supabase Auth (PKCE, consent gate, password recovery) + RLS hardened Postgres migrations + offline-safe sync + `tts-synthesize` (daily quota) + GDPR Art. 17 `delete-account` Edge Functions + `vaultProfileId` separation + lazy route/lab/WASM loading + Playwright E2E + `axe-core` WCAG 2.2 AAA suite + 54,000-frame Vision/WASM soak test
- [ ] **Phase 6**: `sherpa-onnx` Zipformer KWS (needs `libclang`), signed Windows/Android releases, iOS, Local-LAN Phone Companion (Stereo DLT + 100 Hz IMU EKF), and macOS

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) and [docs/compliance/](./docs/compliance/) for full technical and compliance documentation.

---

## Developer Quickstart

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

# Typecheck, run Vitest suites (WASM parity, Vision Worker, Audio/Speech, Cloud Sync), and build frontend
npm run typecheck
npm run test
npm run build

# Launch the interactive Live Camera Studio locally (copy .env.example to .env.local for Supabase Auth & TTS)
npm run dev
```
