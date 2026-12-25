# IEC 62304 SOUP (Software of Unknown Provenance) Inventory

> Inventory of third-party libraries, runtimes, and AI models across KINESIS v3. Safety classifications follow IEC 62304 Clause 4.3 (provisional: **Class B** for kinematic/safety computation dependencies, **Class A** for UI/tooling/dev-only dependencies).

## Phase 0 & 1 Active Dependencies (Pure-Rust Workspace & Frontend Shell)

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `serde` / `serde_json` | `1.x` | MIT / Apache-2.0 | B | Protocol & telemetry serialization | Schema validation via AJV + Rust unit tests |
| `nalgebra` | `0.33.x` | Apache-2.0 | B | Linear algebra, vectors, Cholesky/SVD Ridge regression, 4×4 matrix decomposition | Unit tests, `proptest` fuzzing, ground-truth MAE checks |
| `thiserror` | `2.x` | MIT / Apache-2.0 | A | Typed Rust error enums | Compile-time exhaustiveness + unit tests |
| `rustfft` | `6.x` | MIT / Apache-2.0 | B | 128-pt Hann-windowed FFT for non-diagnostic 4–12 Hz tremor stability band | Synthetic sinusoidal frequency recovery test |
| `wasm-bindgen` / `serde-wasm-bindgen` | `0.2` / `0.6` | MIT / Apache-2.0 | B | Rust ↔ WASM ABI boundary inside Vision Worker | `src/__tests__/wasmParity.test.ts` (`< 1e-5` parity) |
| `proptest` *(dev only)* | `1.x` | MIT / Apache-2.0 | A | Property-based fuzz testing | CI execution on every PR |
| `react` / `react-dom` | `19.x` | MIT | A | UI rendering | TypeScript strict + Phase 4 E2E |
| `vite` / `tailwindcss` / `vitest` / `ajv` | Latest pinned in `package-lock.json` | MIT | A | Build, styling, test runner, JSON Schema validator | CI lockfile integrity |

## Active Phase 2 Dependencies (Vault, FHIR & Tauri v2 Shell)

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `rusqlite` (`bundled`, `serialize`, `modern_sqlite`) | `0.44.x` | MIT | B | In-memory SQLite engine serialized to `KVLT v2` (64 KiB padded) envelope | Round-trip, migration, lock & cascade tests in `kinesis-vault` |
| `chacha20poly1305` | `0.10.x` | Apache-2.0 / MIT | B | `XChaCha20-Poly1305` AEAD sealing of `KVLT v2` vault, `KBAK v1` backup, and biometric columns | Wrong-key, 1-byte tamper, padding, backup & rotation tests |
| `hmac` / `hkdf` | `0.12.x` | Apache-2.0 / MIT | B | HKDF-SHA256 subkey derivation & keyed length-prefixed HMAC-SHA256 audit log (`chain_version = 2`) | Audit trigger, tamper, truncation & DEK rotation tests |
| `argon2` | `0.5.x` | Apache-2.0 / MIT | B | OWASP Argon2id PIN hashing (transparent rehash) & `KBAK v1` backup KDF | Correct/wrong/missing PIN, lockout, rehash & backup tests |
| `ed25519-dalek` | `2.x` | BSD-3 | B | Sign/verify offline `.kinesis-rx` prescriptions | Tampered ceiling & invalid signature rejection |
| `sha2` / `base64` / `hex` / `zeroize` / `getrandom` / `uuid` | Pinned in `Cargo.lock` | MIT / Apache-2.0 | B | SHA-256 audit chain, zeroized DEKs, CSPRNG nonces, UUIDv7 IDs | Audit chain tamper test & shred test |
| `keyring` | `3.6.x` | MIT / Apache-2.0 | B | Native OS credential store for 256-bit DEK | Isolated `MemoryKeyStore` in CI; manual OS test |
| `tauri` / `specta` / `specta-typescript` / `tauri-specta` | `2.13` / `=2.0.0-rc.29` / `0.0.16` / `=2.0.0-rc.30` | MIT / Apache-2.0 | B | Desktop/mobile shell & typed IPC bindings | `export_typescript_bindings` + `tsc --noEmit` |
| `@tauri-apps/api` | `^2` | MIT / Apache-2.0 | A | Frontend IPC runtime for `src/bindings.ts` | `npm run typecheck` & `npm run build` |

## Active Phase 3 Dependencies (Vision Worker, Audio & Native Speech)

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `@mediapipe/tasks-vision` + `.task`/`.wasm`/`.js` | `0.10.21` (exact pinned) | Apache-2.0 | B | Local pose (lite/full) and hand landmarking inside Vision Web Worker via strict-CSP `'self'` ESM loader (hand model lazily fetched only when `fine_motor`/`complete` or opt-in gestures enabled) | SHA-256 pinned in `models/manifest.json` + runtime `modelVerifier.ts` check + `visionPipeline.test.ts` |
| `cpal` | `0.18.2` | Apache-2.0 | B | Native cross-platform 16 kHz audio capture (`kinesis-speech`, `native-audio` feature) | `kinesis-speech` resampler/chunker/controller tests & clean thread drop |
| `tts` | `0.26.3` | MIT | A | Offline native OS Text-to-Speech coaching cues (`kinesis-speech`, `native-tts` feature) | Graceful unavailable fallback in headless CI; browser local `speechSynthesis` parity |
| Silero VAD (`silero_vad.onnx`) & `sherpa-onnx` Zipformer KWS archive | Pinned SHA-256 in `models/manifest.json` | MIT / Apache-2.0 | B | Bundled offline VAD & KWS model assets (`kinesis-speech::models` SHA-256 verification + BPE `keywords.txt` generation) | `kinesis-speech::models::tests` + `grammar::tests` + mandatory hotkey/gesture/dwell parity |

## Active Phase 4 & 5 Dependencies (Typography & Automated QA)

| Name | Version / Spec | License | Class | Purpose | Verification / Anomaly Strategy |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `@fontsource-variable/plus-jakarta-sans` | Pinned in `package-lock.json` | SIL OFL-1.1 | A | Self-hosted zero-network sans-serif variable font (`'self'`) | Bundled `.woff2` verified in `dist/assets/` |
| `@fontsource-variable/jetbrains-mono` | Pinned in `package-lock.json` | SIL OFL-1.1 | A | Self-hosted zero-network tabular monospace variable font (`'self'`) | Bundled `.woff2` verified in `dist/assets/` |
| `@playwright/test` / `@axe-core/playwright` *(dev only)* | Pinned in `package-lock.json` | Apache-2.0 / MPL-2.0 | A | Automated E2E, zero-network privacy audit, WCAG 2.2 AAA checks & live browser soak | CI & `npm run test:e2e` |

## Upgrade & Vulnerability Policy
- Pin exact versions via `Cargo.lock` and `package-lock.json`.
- Audit CVEs prior to every release (`cargo audit`, `npm audit` when online).
- Re-run the full `kinesis-sim` ground-truth suite and WASM parity tests on any Class B SOUP upgrade.
