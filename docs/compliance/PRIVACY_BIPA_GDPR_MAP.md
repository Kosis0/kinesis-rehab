# Privacy, Biometric Governance (BIPA / GDPR Art. 9) & Data Lifecycle Map

> KINESIS v3 uses a **Cloud-First, Edge-Vision** architecture: raw camera video, microphone PCM, and landmark streams remain **100% on-device** and never touch disk or network. Structured account data (plan, workout metrics, check-ins, PROMs, and preferences) syncs to KINESIS Cloud (Supabase) after explicit sign-up consent, and opt-in Cloud Neural TTS sends only short spoken cue text through a quota-enforced Edge Function.

## Data Lifecycle Matrix

| Data Category | Created Where | Persistence | Encryption | Network Egress | Retention & Deletion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Raw camera frames** | Local webcam / mobile camera | **None (transient RAM only)** | N/A (`bitmap.close()` immediately after inference) | **None** | Discarded every frame (`< 40 ms`) |
| **Raw microphone PCM audio** | Local mic via `cpal` | **None (transient lock-free ring buffer)** | N/A | **None** | Overwritten continuously |
| **3D/2D Pose & Hand Landmarks** | Local CV Vision Worker | **None (transient RAM only)** | N/A | **None** | Discarded after per-frame metric computation |
| **Account Auth & Email** | User-entered at sign-up / sign-in | **Supabase Auth (Cloud)** + PKCE session token | TLS 1.3 in transit; managed encryption at rest | Supabase project origin only | Deleted permanently via **Settings -> Account -> Delete Account** (`delete-account` Edge Function, GDPR Art. 17) |
| **Structured Progress Metrics** (ROM, LDLJ, LSI, ITI, NPRS, PROMs, plan, preferences) | `kinesis-core` / `kinesis-rx` / UI | **Supabase Postgres (Cloud, RLS)** + local browser/vault cache | TLS 1.3 in transit + Postgres RLS (`auth.uid()`); local Tauri vault uses **`KVLT v2` (`XChaCha20-Poly1305`)** with OS Keyring DEK | Supabase project origin only (requires explicit sign-up consent) | User-controlled; unsynced sign-out warning; `purgeAllLocalUserState` on sign-out; permanent cloud + local erasure via `delete-account` |
| **Spoken Coaching Cue Text** *(Opt-In Cloud Neural TTS)* | `src/audio/cueQueue.ts` | Client IndexedDB LRU cache (max 150 entries) | TLS 1.3 in transit | `tts-synthesize` Edge Function -> Google Cloud TTS (short cue text only; zero clinical history/audio/video) | LRU evicted locally; not persisted in user tables (daily char counter only) |
| **Native Vault PIN / OS Biometric** | User-entered PIN / OS Biometric | OS AppData Vault (`crates/kinesis-vault`) | **Argon2id** hash; OS handles native biometrics | **None** | App never sees raw OS biometric templates; `vaultProfileId` separated from Supabase `activeProfileId` |
| **32-dim Craniofacial Signature** *(Strictly Opt-In Accessibility Feature)* | Local geometry | Separate `biometric_templates` table (native vault only) | **`KVLT v2` (`XChaCha20-Poly1305`)** + column-level AEAD + consent record | **None** | **Disabled by default.** Requires written informed consent (Illinois BIPA / GDPR Art. 9), configurable auto-expiry (default 90 days), and 1-click instant wipe |
| **Audit Log** | Local Tauri core | OS AppData Vault | AEAD-Sealed SQLite + keyed HMAC-SHA256 chain (verified on open) | **None** | Tracks profile creation, consent grant/revoke, export, prescription import, and wipe |
| **Clinical Export (HTML/PDF, FHIR R4 JSON)** | User-initiated export | User-chosen local path | User-controlled | Manual share by user only | Explicitly labeled non-diagnostic with measurement confidence |

## Sub-Processors & DPA Matrix

| Sub-Processor | Role | Data Processed | Legal / Technical Safeguards |
| :--- | :--- | :--- | :--- |
| **Supabase** | Cloud Auth, Postgres DB (RLS), Edge Functions | Email, auth metadata, structured workout/PROM/check-in JSON, daily TTS character counter | Row-Level Security per `auth.uid()`, PKCE auth, DPA required prior to production launch, GDPR Art. 17 `delete-account` endpoint |
| **Google Cloud Platform (Text-to-Speech)** | Opt-In Cloud Neural TTS synthesis | Short coaching cue strings (no patient ID, email, video, or health history) | Proxied exclusively via authenticated `tts-synthesize` Edge Function (server-side API key, 25k chars/day cap), zero audio retention configured via GCP DPA |

## Regulatory Controls Mapped to Architecture
- **Illinois BIPA (740 ILCS 14) / Texas / Washington Biometric Statutes**: Zero default collection or storage of biometric identifiers/templates; raw video & landmarks stay strictly on-device. Opt-in 32-dim signature requires explicit written notice, signed release timestamp, purpose limitation, published retention schedule, and instant destruction.
- **GDPR Art. 6, Art. 9 & Art. 17**: Explicit sign-up consent checkbox gates cloud progress sync; data minimization (structured numeric metrics only, no raw media); right to portability (JSON/FHIR export); right to erasure (two-step `DELETE` confirmation triggering `delete-account` Edge Function + local purge + native vault cryptographic shred).
- **Network Egress Control**: `src-tauri/tauri.conf.json` restricts `connect-src` to `'self' ipc: http://ipc.localhost https://ipc.localhost https://trantxrmlmyklwwlpdpe.supabase.co;`. No third-party analytics SDKs, ad trackers, or CDN script loaders exist in the application.
