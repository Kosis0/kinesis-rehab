# IEC 62304 SOUP (Software of Unknown Provenance) Inventory

> Inventory of third-party libraries, cloud services, runtimes, and AI models across KINESIS v3. Safety classifications follow IEC 62304 Clause 4.3 (provisional: **Class B** for kinematic/safety/storage/auth computation dependencies, **Class A** for UI/tooling/dev-only dependencies).

## Core Pure-Rust Workspace & Frontend Shell

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `serde` / `serde_json` | `1.x` | MIT / Apache-2.0 | B | Protocol & telemetry serialization | Schema validation via AJV + Rust unit tests |
| `nalgebra` | `0.33.x` | Apache-2.0 | B | Linear algebra, vectors, Cholesky/SVD Ridge regression, 4×4 matrix decomposition | Unit tests, `proptest` fuzzing, ground-truth MAE checks |
| `thiserror` | `2.x` | MIT / Apache-2.0 | A | Typed Rust error enums | Compile-time exhaustiveness + unit tests |
| `rustfft` | `6.x` | MIT / Apache-2.0 | B | 128-pt Hann-windowed FFT for non-diagnostic 4–12 Hz tremor stability band | Synthetic sinusoidal frequency recovery test |
| `wasm-bindgen` / `serde-wasm-bindgen` | `0.2` / `0.6` | MIT / Apache-2.0 | B | Rust ↔ WASM ABI boundary inside Vision Worker | `src/__tests__/wasmParity.test.ts` (`< 1e-5` parity) |
| `proptest` *(dev only)* | `1.x` | MIT / Apache-2.0 | A | Property-based fuzz testing | CI execution on every PR |
| `react` / `react-dom` | `19.x` | MIT | A | UI rendering | TypeScript strict + Playwright E2E |
| `vite` / `tailwindcss` / `vitest` / `ajv` | Pinned in `package-lock.json` | MIT | A | Build, styling, test runner, JSON Schema validator | CI lockfile integrity |

## Cloud-First Backend & Optional Neural TTS Services

| Name | Version / Spec | License / Terms | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `@supabase/supabase-js` | `2.121.0` | MIT | B | PKCE Auth, PostgREST sync, Edge Function invocation | `cloudSync.test.ts`, `cloudTtsClient.test.ts`, Playwright mock Supabase E2E |
| Supabase Platform (Auth, Postgres RLS, Edge Functions) | Managed Cloud (hardened via `supabase/migrations/`) | Commercial / Apache-2.0 (self-hostable) | B | Cloud-First structured sync (`user_profiles`, `workout_sessions`, `daily_check_ins`, `prom_records`), `delete-account` (GDPR Art. 17), `tts-synthesize` quota RPC | RLS policy review, migration tests, `authEpochRef` isolation, offline-first fallback |
| Google Cloud Text-to-Speech API *(via `tts-synthesize` Edge Function)* | REST v1 (server-side secret only) | Commercial GCP Terms | A | Opt-in natural neural coaching voice (25,000 chars/day quota enforced server-side) | Origin-locked JWT auth, IDB 150-entry LRU cache, instant local OS fallback for uncached `safety_pause` cues |

## Native Vault, FHIR & Tauri v2 Shell

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `rusqlite` (`bundled`, `serialize`, `modern_sqlite`) | `0.44.x` | MIT | B | In-memory SQLite engine serialized to `KVLT v2` (64 KiB padded) envelope | Round-trip, migration, lock & cascade tests in `kinesis-vault` |
| `chacha20poly1305` | `0.10.x` | Apache-2.0 / MIT | B | `XChaCha20-Poly1305` AEAD sealing of `KVLT v2` vault, `KBAK v1` backup, and biometric columns | Wrong-key, 1-byte tamper, padding, backup & rotation tests |
| `hmac` / `hkdf` | `0.12.x` | Apache-2.0 / MIT | B | HKDF-SHA256 subkey derivation & keyed length-prefixed HMAC-SHA256 audit log (`chain_version = 2`) | Audit trigger, tamper, truncation, open-time verify & DEK rotation tests |
| `argon2` | `0.5.x` | Apache-2.0 / MIT | B | OWASP Argon2id PIN hashing (bounded params, transparent rehash) & `KBAK v1` backup KDF | Correct/wrong/missing PIN, lockout, rehash & backup tests |
| `ed25519-dalek` | `2.x` | BSD-3 | B | Sign/verify offline `.kinesis-rx` prescriptions | Tampered ceiling, revoked key & invalid signature rejection |
| `sha2` / `base64` / `hex` / `zeroize` / `getrandom` / `uuid` | Pinned in `Cargo.lock` | MIT / Apache-2.0 | B | SHA-256 digests, zeroized DEKs/PIN buffers, CSPRNG nonces, UUIDv7 IDs | Audit chain tamper test & shred test |
| `keyring` | `3.6.x` | MIT / Apache-2.0 | B | Native OS credential store for 256-bit DEK | Isolated `MemoryKeyStore` in CI; Android `KinesisKeystorePlugin` (StrongBox→TEE fallback) |
| `tauri` / `specta` / `specta-typescript` / `tauri-specta` | `2.13` / `=2.0.0-rc.29` / `0.0.16` / `=2.0.0-rc.30` | MIT / Apache-2.0 | B | Desktop/mobile shell & typed IPC bindings | `export_typescript_bindings` + `git diff --exit-code src/bindings.ts` + `tsc --noEmit` |
| `@tauri-apps/api` | `^2` | MIT / Apache-2.0 | A | Frontend IPC runtime for `src/bindings.ts` | `npm run typecheck` & `npm run build` |

## Vision Worker, Audio & Native Speech

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `@mediapipe/tasks-vision` + `.task`/`.wasm`/`.js` | `0.10.21` (exact pinned) | Apache-2.0 | B | Local pose (lite/full) and lazy hand landmarking inside Vision Web Worker (`wasmBinary` injection) | Fail-closed SHA-256 pinned in `models/manifest.json` + runtime `modelVerifier.ts` + `visionPipeline.test.ts` |
| `cpal` | `0.18.2` | Apache-2.0 | B | Native cross-platform 16 kHz audio capture (`kinesis-speech`, lock-free `SpscRing` + DSP thread) | `kinesis-speech` resampler/chunker/controller tests & clean thread drop |
| `tts` | `0.26.3` | MIT | A | Offline native OS Text-to-Speech coaching cues (`kinesis-speech`, `native-tts` feature) | Graceful unavailable fallback in headless CI; browser local `speechSynthesis` parity |
| Silero VAD (`silero_vad.onnx`) & `sherpa-onnx` Zipformer KWS archive *(planned)* | Pinned SHA-256 in `models/manifest.json` | MIT / Apache-2.0 | B | Manifest-pinned offline VAD & KWS assets (active runtime currently uses `EnergyVad` + clinical grammar; `sherpa-onnx` integration planned pending `libclang`) | `kinesis-speech::models::tests` + `grammar::tests` + mandatory hotkey/gesture/dwell parity |

## Typography & Automated QA

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `@fontsource-variable/plus-jakarta-sans` | Pinned in `package-lock.json` | SIL OFL-1.1 | A | Self-hosted sans-serif variable font (`'self'`) | Bundled `.woff2` verified in `dist/assets/` |
| `@fontsource-variable/jetbrains-mono` | Pinned in `package-lock.json` | SIL OFL-1.1 | A | Self-hosted tabular monospace variable font (`'self'`) | Bundled `.woff2` verified in `dist/assets/` |
| `@playwright/test` / `@axe-core/playwright` *(dev only)* | Pinned in `package-lock.json` | Apache-2.0 / MPL-2.0 | A | Automated E2E, allowed-origin egress audit, WCAG 2.2 AAA checks & live browser soak | CI & `npm run test:e2e` |

## Upgrade & Vulnerability Policy
- Pin exact versions via `Cargo.lock` and `package-lock.json`.
- Audit CVEs prior to every release (`cargo audit`, `npm audit` when online).
- Re-run the full `kinesis-sim` ground-truth suite and WASM parity tests on any Class B SOUP upgrade.
