# Privacy, Biometric Governance (BIPA / GDPR Art. 9) & Data Lifecycle Map

> KINESIS v3 enforces **zero-network, edge-first privacy by construction**. Raw video, raw audio, and landmark streams never touch disk or network.

## Data Lifecycle Matrix

| Data Category | Created Where | Persistence | Encryption | Network Egress | Retention & Deletion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Raw camera frames** | Local webcam / mobile camera | **None (transient RAM only)** | N/A (`bitmap.close()` immediately after inference) | **Zero** (`connect-src 'self' ipc: http://ipc.localhost;`) | Discarded every frame (`< 40 ms`) |
| **Raw microphone PCM audio** *(Phase 3)* | Local mic via `cpal` | **None (transient ring buffer)** | N/A | **Zero** (offline `sherpa-onnx` KWS) | Overwritten continuously |
| **3D/2D Pose, Hand, Face Landmarks & Blendshapes** | Local CV Vision Worker | **None (transient RAM only)** | N/A | **Zero** | Discarded after per-frame metric computation |
| **Numeric Session Metrics** (ROM, LDLJ, LSI, ITI, NPRS, PROMs) | `kinesis-core` / `kinesis-rx` | OS AppData Vault *(Phase 2 — Implemented)* | **AEAD-Sealed In-Memory SQLite (`XChaCha20-Poly1305`)** (DEK in OS Keyring; zero plaintext `.db`/`-wal`/`-shm` on disk) | **Zero** (opt-in XChaCha20-Poly1305 E2EE sync only in Phase 6) | User-controlled; 1-click Export + Cryptographic Shred (CSPRNG overwrite + unlink + DEK purge) |
| **Profile Auth (Default)** | User-entered PIN / OS Biometric | OS AppData Vault *(Phase 2 — Implemented)* | **Argon2id** hash; OS handles native biometrics | **Zero** | App never sees raw OS biometric templates |
| **32-dim Craniofacial Signature** *(Strictly Opt-In Accessibility Feature)* | Local FaceLandmarker geometry | Separate `biometric_templates` table *(Phase 2 — Implemented)* | **AEAD-Sealed In-Memory SQLite (`XChaCha20-Poly1305`)** + explicit per-template consent record | **Zero** | **Disabled by default.** Requires written informed consent (Illinois BIPA / GDPR Art. 9), configurable auto-expiry (default 90 days), and 1-click instant wipe |
| **Audit Log** *(Phase 2 — Implemented)* | Local Tauri core | OS AppData Vault | AEAD-Sealed SQLite + SHA-256 hash chain | **Zero** | Tracks profile creation, consent grant/revoke, export, prescription import, and wipe |
| **Clinical Export (HTML/PDF, FHIR R4 JSON)** | User-initiated export | User-chosen local path | User-controlled | Manual share by user only | Explicitly labeled non-diagnostic with measurement confidence |

## Regulatory Controls Mapped to Architecture
- **Illinois BIPA (740 ILCS 14) / Texas / Washington Biometric Statutes**: Zero default collection or storage of biometric identifiers/templates; opt-in 32-dim signature requires explicit written notice, signed release timestamp, purpose limitation, published retention schedule, and instant destruction.
- **GDPR Art. 9 (Special Category Health & Biometric Data)**: Legal basis = explicit consent (stored locally in consent ledger), data minimization (numeric-only metrics), right to portability (JSON/FHIR export), right to erasure (cryptographic shred).
- **Zero-Network Technical Guarantee**: `src-tauri/tauri.conf.json` restricts `connect-src` exclusively to `'self' ipc: http://ipc.localhost;`. No telemetry SDKs, analytics beacons, or CDN script loaders exist in the application.
