import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  buildFhirBundlePreview,
  buildSoapReportHtmlPreview,
  computeAdherenceMetrics,
  computeTheilSenSlope,
  getVaultSummary,
  loadClinicalStore,
  MCID_KOOS_JR,
  MCID_NDI_PCT,
  MCID_PSFS,
  MCID_QUICKDASH,
  saveClinicalStore,
  scoreKoosJr,
  scoreNdi,
  scorePsfs,
  scoreQuickDash,
  type ClinicalStoreState,
  type StoredPromRecord,
} from '../clinical/clinicalLogic';
import {
  changeVaultPin,
  exportEncryptedVaultBackup,
  generateClinicalFhirBundle,
  generateClinicalSoapHtml,
  importSignedPrescription,
  listVaultPrescriptions,
  revokeVaultPrescription,
  rotateVaultEncryptionKey,
  syncPromToVault,
  trustVaultClinicianKey,
  verifyVaultAuditChain,
} from '../clinical/vaultBridge';
import {
  generateClinicianKeypair,
  computeKeyFingerprint,
  parsePrescriptionPayload,
  signPrescription,
  verifyPrescription,
  type PrescriptionVerifyResult,
  type SignedPrescription,
} from '../clinical/prescriptionCrypto';
import type { PrescriptionDto_Serialize } from '../bindings';
import {
  KOOS_JR_OPTIONS,
  KOOS_JR_QUESTIONS,
  NDI_OPTIONS,
  NDI_QUESTIONS,
  QUICKDASH_OPTIONS,
  QUICKDASH_QUESTIONS,
} from '../clinical/promQuestions';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../clinical/qrMatrix';
import { getExerciseGuide } from '../demo/exerciseGuides';
import { ALL_PROTOCOLS, findProtocol } from '../demo/protocols';

export type ClinicalSubTab = 'progress' | 'proms' | 'protocols' | 'reports';

export interface ClinicalRxViewProps {
  initialSubTab?: ClinicalSubTab;
  onOpenOnboarding?: () => void;
  onOpenVaultLock?: () => void;
  onOpenSettings?: () => void;
}

type DisplaySection = 'progress' | 'checkins' | 'clinician';
type PromKind = 'PSFS' | 'QuickDASH' | 'KOOS-JR' | 'NDI';

const PROM_PLAIN_META: Record<
  PromKind,
  { plainLabel: string; shortHint: string; higherIsBetter: boolean }
> = {
  PSFS: {
    plainLabel: 'Daily Tasks',
    shortHint: 'Rate everyday movements',
    higherIsBetter: true,
  },
  QuickDASH: {
    plainLabel: 'Arm & Shoulder',
    shortHint: 'How arm tasks felt this week',
    higherIsBetter: false,
  },
  'KOOS-JR': {
    plainLabel: 'Knee Comfort',
    shortHint: 'Knee stiffness & ease this week',
    higherIsBetter: true,
  },
  NDI: {
    plainLabel: 'Neck Comfort',
    shortHint: 'How your neck affected daily life',
    higherIsBetter: false,
  },
};

function painPlainLabel(pain010: number | null): string {
  if (pain010 === null || !Number.isFinite(pain010)) return '—';
  if (pain010 <= 2) return 'Comfortable';
  if (pain010 <= 5) return 'Mild soreness';
  return 'Take it easy';
}

function describePromRecord(
  record: StoredPromRecord,
  allProms: ReadonlyArray<StoredPromRecord>,
  isBetweenVisits: boolean,
): { title: string; badge: string; detail: string } {
  const meta = PROM_PLAIN_META[record.kind];
  const peers = allProms
    .filter((p) => p.kind === record.kind)
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  const isFirst = peers[0]?.id === record.id;

  let badge = `${record.score}`;
  if (record.kind === 'PSFS') {
    badge = `${record.score.toFixed(1)} / 10`;
  } else if (record.kind === 'QuickDASH') {
    const level = record.score <= 25 ? 'Mild' : record.score <= 55 ? 'Moderate' : 'Higher';
    badge = `${level} (${Math.round(record.score)}%)`;
  } else if (record.kind === 'KOOS-JR') {
    const level = record.score >= 70 ? 'Good' : record.score >= 45 ? 'Fair' : 'Stiff';
    badge = `${level} (${Math.round(record.score)}%)`;
  } else {
    const level = record.score <= 20 ? 'Mild' : record.score <= 45 ? 'Moderate' : 'Higher';
    badge = `${level} (${Math.round(record.score)}%)`;
  }

  let detail = isFirst ? 'Starting check-in' : 'Follow-up check-in';
  if (!isFirst && peers[0]) {
    const diff = record.score - peers[0].score;
    if (meta.higherIsBetter) {
      if (diff >= 1) detail = 'Easier than your first check-in';
      else if (diff <= -1) detail = 'Felt harder than your first check-in';
      else detail = 'About the same as your first check-in';
    } else {
      if (diff <= -5) detail = 'Less discomfort than your first check-in';
      else if (diff >= 5) detail = 'More discomfort than your first check-in';
      else detail = 'About the same as your first check-in';
    }
  }

  if (isBetweenVisits) {
    detail = `${detail} · ${record.kind}`;
  }

  return { title: meta.plainLabel, badge, detail };
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ClinicalRxView({
  initialSubTab = 'progress',
  onOpenOnboarding,
  onOpenVaultLock,
  onOpenSettings,
}: ClinicalRxViewProps) {
  const mapSubToSection = (t: ClinicalSubTab): DisplaySection =>
    t === 'proms' ? 'checkins' : t === 'protocols' || t === 'reports' ? 'clinician' : 'progress';

  const [section, setSection] = useState<DisplaySection>(() => mapSubToSection(initialSubTab));
  const [store, setStore] = useState<ClinicalStoreState>(() => loadClinicalStore());
  const [vaultInfo, setVaultInfo] = useState<{
    runtime: 'tauri' | 'browser';
    encryption: string;
    auditEntries: number | null;
  }>({
    runtime: 'browser',
    encryption: 'Local Preview Storage',
    auditEntries: null,
  });
  const [toast, setToast] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const notesId = useId();
  const rxImportId = useId();
  const rxFileId = useId();
  const rxClinicianId = useId();
  const backupPassId = useId();
  const curPinId = useId();
  const newPinId = useId();
  const [soapNotes, setSoapNotes] = useState('Comfortable steady progression with smooth lowering control.');
  const [soapPreviewOpen, setSoapPreviewOpen] = useState(false);

  // Clinician Rx Pass state
  const [rxProtocolId, setRxProtocolId] = useState(store.currentDose.protocolId);
  const [rxCeilingDeg, setRxCeilingDeg] = useState(store.currentDose.targetRomDeg);
  const [rxSets, setRxSets] = useState(store.currentDose.sets);
  const [rxReps, setRxReps] = useState(store.currentDose.repsPerSet);
  const [rxHoldMs, setRxHoldMs] = useState(store.currentDose.holdMs);
  const [clinicianLabel, setClinicianLabel] = useState('Dr. Example, PT');
  const [signedFingerprint, setSignedFingerprint] = useState<string | null>(null);
  const [rxImportText, setRxImportText] = useState('');
  const [rxImportPreview, setRxImportPreview] = useState<{
    rx: SignedPrescription;
    check: PrescriptionVerifyResult;
  } | null>(null);
  const [rxImportError, setRxImportError] = useState<string | null>(null);
  const [rxBusy, setRxBusy] = useState(false);
  const [vaultPrescriptions, setVaultPrescriptions] = useState<PrescriptionDto_Serialize[]>([]);
  const [qrScanSupported] = useState(
    () => typeof window !== 'undefined' && 'BarcodeDetector' in window,
  );
  const [qrScanning, setQrScanning] = useState(false);

  // Vault Security controls state
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [securityMsg, setSecurityMsg] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);

  const rxProtocol = useMemo(() => findProtocol(rxProtocolId), [rxProtocolId]);

  // PROM interactive form states
  const [promKind, setPromKind] = useState<PromKind>('PSFS');
  const [psfsScores, setPsfsScores] = useState<[number, number]>([6, 8]);
  const [qdScores, setQdScores] = useState<number[]>(() => Array(11).fill(2));
  const [koosScores, setKoosScores] = useState<number[]>(() => Array(7).fill(1));
  const [ndiScores, setNdiScores] = useState<number[]>(() => Array(10).fill(1));

  useEffect(() => {
    setSection(mapSubToSection(initialSubTab));
    if (initialSubTab === 'reports') {
      setStore(loadClinicalStore());
    }
  }, [initialSubTab]);

  useEffect(() => {
    void getVaultSummary().then(setVaultInfo);
  }, []);

  useEffect(() => {
    if (section !== 'clinician' || !store.activeProfileId) return;
    void listVaultPrescriptions(store.activeProfileId).then(setVaultPrescriptions);
  }, [section, store.activeProfileId]);

  useEffect(() => {
    const trimmed = rxImportText.trim();
    if (!trimmed) {
      setRxImportPreview(null);
      setRxImportError(null);
      return;
    }
    const parsed = parsePrescriptionPayload(trimmed);
    if (!parsed) {
      setRxImportPreview(null);
      setRxImportError('Paste or upload a valid signed .kinesis-rx.json file.');
      return;
    }
    let active = true;
    void verifyPrescription(parsed).then((check) => {
      if (!active) return;
      setRxImportPreview({ rx: parsed, check });
      setRxImportError(null);
    });
    return () => {
      active = false;
    };
  }, [rxImportText]);

  const handleExportSignedRx = async () => {
    setRxBusy(true);
    try {
      const keypair = await generateClinicianKeypair();
      const fingerprint = await computeKeyFingerprint(keypair.publicKeyB64);
      const issuedAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
      const signed = await signPrescription(
        {
          schema_version: 1,
          clinician_label: clinicianLabel.trim() || 'Clinician',
          issued_at_iso: issuedAt,
          expires_at_iso: expiresAt,
          patient_alias: store.profileDisplayName || 'Home User',
          items: [
            {
              protocol_id: rxProtocol.id,
              target_rom_deg: Math.round(rxCeilingDeg),
              clinician_ceiling_deg: Math.min(180, Math.round(rxCeilingDeg + 15)),
              sets: rxSets,
              reps_per_set: rxReps,
              hold_ms: rxHoldMs,
              days_per_week: 4,
              notes: soapNotes.trim(),
            },
          ],
        },
        keypair,
      );
      setSignedFingerprint(fingerprint);
      downloadTextFile(
        `${rxProtocol.id}.kinesis-rx.json`,
        JSON.stringify(signed, null, 2),
        'application/json',
      );
      showToast('Signed Ed25519 prescription downloaded.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to sign prescription.');
    } finally {
      setRxBusy(false);
    }
  };

  const handleApplyImportedRx = async () => {
    if (!rxImportPreview?.check.valid) return;
    setRxBusy(true);
    try {
      const rawJson = JSON.stringify(rxImportPreview.rx);
      if (vaultInfo.runtime === 'tauri') {
        const trust = await trustVaultClinicianKey(
          rxImportPreview.rx.clinician_label,
          rxImportPreview.rx.ed25519_public_key_b64,
        );
        if (!trust.ok) {
          setRxImportError(trust.error ?? 'Could not trust clinician key.');
          return;
        }
      }
      const res = await importSignedPrescription(store.activeProfileId, rawJson, vaultInfo.runtime === 'tauri');
      if (!res.ok) {
        setRxImportError(res.error ?? 'Could not import prescription.');
        return;
      }
      const item = rxImportPreview.rx.items[0];
      if (item) {
        const nextStore: ClinicalStoreState = {
          ...store,
          usingSampleData: false,
          currentDose: {
            ...store.currentDose,
            protocolId: item.protocol_id,
            targetRomDeg: item.target_rom_deg,
            sets: item.sets,
            repsPerSet: item.reps_per_set,
            holdMs: item.hold_ms,
          },
        };
        saveClinicalStore(nextStore);
        setStore(nextStore);
        setRxProtocolId(item.protocol_id);
        setRxCeilingDeg(item.target_rom_deg);
        setRxSets(item.sets);
        setRxReps(item.reps_per_set);
        setRxHoldMs(item.hold_ms);
      }
      if (store.activeProfileId) {
        setVaultPrescriptions(await listVaultPrescriptions(store.activeProfileId));
      }
      setRxImportText('');
      setRxImportPreview(null);
      showToast('Verified prescription applied to your plan.');
    } finally {
      setRxBusy(false);
    }
  };

  const handleScanQrWithCamera = async () => {
    if (!qrScanSupported || qrScanning) return;
    setQrScanning(true);
    setRxImportError(null);
    let stream: MediaStream | null = null;
    try {
      const DetectorCtor = (
        window as unknown as {
          BarcodeDetector: new (opts: { formats: string[] }) => {
            detect: (src: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
          };
        }
      ).BarcodeDetector;
      const detector = new DetectorCtor({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      const deadline = Date.now() + 8000;
      let found: string | null = null;
      while (Date.now() < deadline && !found) {
        const codes = await detector.detect(video);
        const val = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue.trim())?.rawValue;
        if (val) found = val.trim();
        else await new Promise((r) => window.setTimeout(r, 250));
      }
      if (found) {
        setRxImportText(found);
        showToast('QR code read.');
      } else {
        setRxImportError('No QR code detected. Try uploading or pasting the .json file.');
      }
    } catch (err) {
      setRxImportError(err instanceof Error ? err.message : 'Camera QR scan unavailable.');
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      setQrScanning(false);
    }
  };

  const handleVerifyAudit = async () => {
    setSecurityBusy(true);
    try {
      const count = await verifyVaultAuditChain();
      if (count !== null) {
        setVaultInfo((prev) => ({ ...prev, auditEntries: count }));
        setSecurityMsg({ text: `Audit chain verified (${count} intact entries).`, tone: 'ok' });
      } else {
        setSecurityMsg({
          text: 'Audit-chain verification runs inside the encrypted Tauri vault.',
          tone: 'ok',
        });
      }
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleExportBackup = async () => {
    setSecurityBusy(true);
    setSecurityMsg(null);
    try {
      const res = await exportEncryptedVaultBackup(backupPassphrase);
      if (res.ok && res.b64) {
        downloadTextFile('kinesis-backup.kvault.b64', res.b64, 'text/plain');
        setBackupPassphrase('');
        setSecurityMsg({ text: 'Encrypted backup downloaded.', tone: 'ok' });
      } else {
        setSecurityMsg({ text: res.error ?? 'Backup export failed.', tone: 'err' });
      }
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleChangePin = async () => {
    if (!store.activeProfileId) {
      setSecurityMsg({ text: 'Unlock a Tauri vault profile to update its PIN.', tone: 'err' });
      return;
    }
    setSecurityBusy(true);
    setSecurityMsg(null);
    try {
      const res = await changeVaultPin(store.activeProfileId, currentPin || null, newPin || null);
      if (res.ok) {
        setCurrentPin('');
        setNewPin('');
        setSecurityMsg({ text: newPin ? 'Vault PIN updated.' : 'Vault PIN cleared.', tone: 'ok' });
      } else {
        setSecurityMsg({ text: res.error ?? 'Could not update PIN.', tone: 'err' });
      }
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleRotateDek = async () => {
    setSecurityBusy(true);
    setSecurityMsg(null);
    try {
      const res = await rotateVaultEncryptionKey();
      if (res.ok) {
        setSecurityMsg({ text: 'Vault encryption key rotated cleanly.', tone: 'ok' });
      } else {
        setSecurityMsg({ text: res.error ?? 'Could not rotate encryption key.', tone: 'err' });
      }
    } finally {
      setSecurityBusy(false);
    }
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  const isBetweenVisits = store.careMode === 'between_visits';

  const SECTIONS: ReadonlyArray<{ id: DisplaySection; label: string }> = [
    { id: 'progress', label: 'Overview' },
    { id: 'checkins', label: 'Body Check-In' },
    { id: 'clinician', label: isBetweenVisits ? 'Clinician & Plan' : 'Plan & Export' },
  ];

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = SECTIONS.findIndex((t) => t.id === section);
    if (idx < 0) return;
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % SECTIONS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = SECTIONS.length - 1;
    else return;
    e.preventDefault();
    const target = SECTIONS[next];
    if (target) {
      setSection(target.id);
      tabRefs.current[next]?.focus();
    }
  };

  // Progress calculations
  const mdc95 = rxProtocol.meta.mdc95 || 6.0;
  const slope = useMemo(
    () => computeTheilSenSlope(store.sessions.map((s, i) => ({ x: i, y: s.meanRomDeg }))),
    [store.sessions],
  );
  const baselineRom = store.sessions[0]?.meanRomDeg ?? 0;
  const latestRom = store.sessions[store.sessions.length - 1]?.meanRomDeg ?? 0;
  const deltaRom = latestRom - baselineRom;
  const meaningfulGain = deltaRom >= mdc95;
  const adherence = useMemo(
    () => computeAdherenceMetrics(store.sessions, store.dailyCheckIns),
    [store.sessions, store.dailyCheckIns],
  );

  // Offline Prescription QR
  const rxCompactPayload = useMemo(
    () =>
      JSON.stringify({
        v: 3,
        id: rxProtocol.id,
        rom: Math.round(rxCeilingDeg),
        s: rxSets,
        r: rxReps,
        h: rxHoldMs,
      }),
    [rxCeilingDeg, rxHoldMs, rxProtocol.id, rxReps, rxSets],
  );
  const qrMatrix = useMemo(() => encodeQrMatrix(rxCompactPayload), [rxCompactPayload]);
  const qrPath = useMemo(() => qrMatrixToSvgPath(qrMatrix), [qrMatrix]);

  const liveProm = useMemo(() => {
    if (promKind === 'PSFS') {
      const res = scorePsfs([
        { label: 'Reach overhead', score: psfsScores[0] },
        { label: 'Put on coat', score: psfsScores[1] },
      ]);
      const feel = res.meanScore >= 7 ? 'Getting easier' : res.meanScore >= 4 ? 'Manageable' : 'Needs gentle care';
      return {
        score: res.meanScore,
        text: `${res.meanScore.toFixed(1)} / 10 — ${feel}`,
        meaning: 'Higher means everyday tasks feel easier.',
        benchmark: `Clinician benchmark: +${MCID_PSFS} pts`,
      };
    }
    if (promKind === 'QuickDASH') {
      const res = scoreQuickDash(qdScores);
      const level = res.disabilityScore <= 25 ? 'Mild difficulty' : res.disabilityScore <= 55 ? 'Moderate difficulty' : 'Higher difficulty';
      return {
        score: res.disabilityScore,
        text: `${res.disabilityScore.toFixed(0)}% difficulty — ${level}`,
        meaning: 'Lower means less arm and shoulder difficulty.',
        benchmark: `Clinician benchmark: −${MCID_QUICKDASH} pts`,
      };
    }
    if (promKind === 'KOOS-JR') {
      const res = scoreKoosJr(koosScores);
      const level = res.intervalScore >= 70 ? 'Good comfort' : res.intervalScore >= 45 ? 'Fair comfort' : 'Extra stiffness';
      return {
        score: res.intervalScore,
        text: `${res.intervalScore.toFixed(0)}% comfort — ${level}`,
        meaning: 'Higher means better knee comfort and ease.',
        benchmark: `Clinician benchmark: +${MCID_KOOS_JR} pts`,
      };
    }
    const res = scoreNdi(ndiScores);
    const level = res.disabilityPct <= 20 ? 'Mild impact' : res.disabilityPct <= 45 ? 'Moderate impact' : 'Higher impact';
    return {
      score: res.disabilityPct,
      text: `${res.disabilityPct.toFixed(0)}% impact — ${level}`,
      meaning: 'Lower means less neck discomfort day to day.',
      benchmark: `Clinician benchmark: −${MCID_NDI_PCT}%`,
    };
  }, [koosScores, ndiScores, promKind, psfsScores, qdScores]);

  const handleSaveProm = () => {
    const meta = PROM_PLAIN_META[promKind];
    const newProm: StoredPromRecord = {
      id: `prom-${Date.now()}`,
      kind: promKind,
      dateIso: new Date().toISOString().slice(0, 10),
      score: Number(liveProm.score.toFixed(1)),
      summary: liveProm.text,
    };
    const nextStore: ClinicalStoreState = {
      ...store,
      proms: [...store.proms, newProm],
      usingSampleData: false,
    };
    saveClinicalStore(nextStore);
    setStore(nextStore);
    void syncPromToVault(store.activeProfileId, newProm);
    showToast(`${meta.plainLabel} check-in saved.`);
  };

  const soapHtml = useMemo(
    () => buildSoapReportHtmlPreview(store, rxProtocol.meta.name, mdc95, soapNotes),
    [mdc95, rxProtocol.meta.name, soapNotes, store],
  );

  const handleDownloadSoapHtml = async () => {
    const html = await generateClinicalSoapHtml(
      store,
      rxProtocol.id,
      rxProtocol.meta.name,
      mdc95,
      soapNotes,
    );
    downloadTextFile('kinesis-progress-summary.html', html, 'text/html');
    showToast('Progress summary downloaded.');
  };

  const handleDownloadFhir = async () => {
    const json = await generateClinicalFhirBundle(
      store,
      rxProtocol.id,
      rxProtocol.meta.name,
      rxProtocol.meta.coding.loinc,
    );
    downloadTextFile('kinesis-fhir-r4-bundle.json', json, 'application/json');
    showToast('FHIR R4 bundle downloaded.');
  };
  void buildFhirBundlePreview;

  // Smooth SVG chart geometry
  const cw = 720;
  const ch = 230;
  const padX = 44;
  const padY = 30;
  const maxVal = Math.max(130, ...store.sessions.map((s) => s.peakRomDeg + 15));
  const minVal = Math.max(0, Math.min(50, ...store.sessions.map((s) => s.meanRomDeg - 18)));
  const xStep = store.sessions.length > 1 ? (cw - padX * 2) / (store.sessions.length - 1) : 0;
  const mapY = (v: number) => ch - padY - ((v - minVal) / Math.max(1, maxVal - minVal)) * (ch - padY * 2);

  const meanLine = store.sessions
    .map((s, i) => `${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg).toFixed(1)}`)
    .join(' ');
  const areaPath =
    store.sessions.length > 0
      ? `M ${padX},${ch - padY} ` +
        store.sessions
          .map((s, i) => `L ${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg).toFixed(1)}`)
          .join(' ') +
        ` L ${(padX + (store.sessions.length - 1) * xStep).toFixed(1)},${ch - padY} Z`
      : '';
  const upperBand = store.sessions
    .map((s, i) => `${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg + mdc95).toFixed(1)}`)
    .join(' ');
  const lowerBand = [...store.sessions]
    .reverse()
    .map((s, ri) => {
      const i = store.sessions.length - 1 - ri;
      return `${(padX + i * xStep).toFixed(1)},${mapY(s.meanRomDeg - mdc95).toFixed(1)}`;
    })
    .join(' ');
  const gridTicks = [minVal, (minVal + maxVal) / 2, maxVal].map((v) => Math.round(v));

  const latestSession = store.sessions[store.sessions.length - 1] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-[var(--ink-primary)] sm:text-3xl">
            {isBetweenVisits ? 'Progress & Care' : 'Progress'}
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            {isBetweenVisits
              ? 'Follow your comfort trends, log check-ins, and share a summary with your clinician.'
              : 'See how your comfort and consistency are growing over time.'}
          </p>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open display and comfort settings"
            className="btn-tactile flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:border-[var(--border-strong)] lg:hidden"
          >
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" aria-hidden="true">
              <path
                d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              <path
                d="M16.2 10a6.2 6.2 0 0 0-.1-1l1.5-1.2-1.4-2.4-1.8.6a6 6 0 0 0-1.7-1L12.3 3H9.7l-.4 2a6 6 0 0 0-1.7 1l-1.8-.6-1.4 2.4L5.9 9a6.2 6.2 0 0 0 0 2l-1.5 1.2 1.4 2.4 1.8-.6a6 6 0 0 0 1.7 1l.4 2h2.6l.4-2a6 6 0 0 0 1.7-1l1.8.6 1.4-2.4-1.5-1.2a6.2 6.2 0 0 0 .1-1Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
        {toast && (
          <div
            role="status"
            className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
          >
            {toast}
          </div>
        )}
      </div>

      {/* Clean 3-Section Switch */}
      <div
        role="tablist"
        aria-label="Progress sections"
        onKeyDown={handleTabKeyDown}
        className="inline-flex w-full flex-wrap gap-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-1 sm:w-auto"
      >
        {SECTIONS.map((t, idx) => {
          const active = section === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              role="tab"
              type="button"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setSection(t.id)}
              className={`btn-tactile min-h-10 flex-1 rounded-xl px-4 text-xs font-bold sm:flex-none sm:px-5 ${
                active
                  ? 'bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: OVERVIEW */}
      {section === 'progress' && (
        <div className="space-y-5">
          {/* Plain-English Insight Banner */}
          <section className="hero-stage-card rounded-[24px] p-5 sm:p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="max-w-lg">
                <h2 className="text-xl font-extrabold tracking-[-0.025em] text-[var(--ink-primary)] sm:text-2xl">
                  {store.sessions.length === 0
                    ? 'Ready for your first session'
                    : meaningfulGain
                      ? "You're moving more freely"
                      : 'Building a steady habit'}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
                  {store.sessions.length === 0
                    ? 'Your comfort and movement trends will appear here once you finish a session.'
                    : meaningfulGain
                      ? `Your comfort and range have steadily improved across ${store.sessions.length} sessions.`
                      : `You've logged ${store.sessions.length} session${store.sessions.length === 1 ? '' : 's'} so far — steady consistency matters most.`}
                </p>
                {isBetweenVisits && store.sessions.length > 0 && (
                  <p className="mt-2 font-mono text-xs font-semibold text-[var(--accent-ink)]">
                    Range change: {deltaRom >= 0 ? '+' : ''}
                    {deltaRom.toFixed(0)}° · Latest: {latestRom.toFixed(0)}°
                    {slope !== null ? ` · Pace: ${slope >= 0 ? '+' : ''}${slope.toFixed(1)}°/session` : ''}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-3 gap-4 sm:flex sm:gap-7">
                <div>
                  <div className="text-[11px] font-semibold text-[var(--ink-muted)]">Sessions</div>
                  <div className="tabular-nums mt-0.5 text-2xl font-extrabold text-[var(--ink-primary)]">
                    {store.sessions.length}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[var(--ink-muted)]">Comfort</div>
                  <div className="mt-0.5 text-base font-extrabold leading-tight text-[var(--accent-ink)] sm:text-lg">
                    {painPlainLabel(latestSession?.postPain010 ?? null)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[var(--ink-muted)]">Active Days</div>
                  <div className="tabular-nums mt-0.5 text-2xl font-extrabold text-[var(--ink-primary)]">
                    {adherence.activeDaysLast30}
                    <span className="ml-1 text-xs font-medium text-[var(--ink-muted)]">of 30</span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Elevated Gradient Vector Mobility Chart */}
          {store.sessions.length > 0 && (
            <section className="surface-card rounded-[24px] p-5 sm:p-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                  Mobility Over Time
                </h2>
                <span className="text-xs text-[var(--ink-muted)]">
                  {hoveredIdx !== null && store.sessions[hoveredIdx]
                    ? `${store.sessions[hoveredIdx]!.dateIso} · ${store.sessions[hoveredIdx]!.repCount} reps · ${painPlainLabel(store.sessions[hoveredIdx]!.postPain010)}`
                    : 'Tap or hover any point to see that day'}
                </span>
              </div>

              <svg
                role="img"
                aria-label={`Mobility trend across ${store.sessions.length} sessions`}
                viewBox={`0 0 ${cw} ${ch}`}
                className="mt-4 h-[210px] w-full sm:h-[230px]"
              >
                <defs>
                  <linearGradient id="kinesisRomFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="var(--accent-bright)" stopOpacity="0" />
                  </linearGradient>
                </defs>

                {gridTicks.map((val) => (
                  <g key={val}>
                    <line
                      x1={padX}
                      y1={mapY(val)}
                      x2={cw - padX}
                      y2={mapY(val)}
                      stroke="var(--border-hairline)"
                      strokeDasharray="4 4"
                    />
                    {isBetweenVisits && (
                      <text
                        x={padX - 10}
                        y={mapY(val) + 4}
                        textAnchor="end"
                        style={{ fill: 'var(--ink-muted)', fontSize: '10.5px', fontFamily: 'var(--font-mono)' }}
                      >
                        {val}°
                      </text>
                    )}
                  </g>
                ))}

                {isBetweenVisits && (
                  <polygon points={`${upperBand} ${lowerBand}`} fill="var(--accent)" fillOpacity="0.09" />
                )}
                {areaPath && <path d={areaPath} fill="url(#kinesisRomFill)" />}
                <polyline
                  points={meanLine}
                  fill="none"
                  stroke="var(--accent-bright)"
                  strokeWidth="3"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {store.sessions.map((s, i) => {
                  const cx = padX + i * xStep;
                  const cy = mapY(s.meanRomDeg);
                  const isHover = hoveredIdx === i;
                  return (
                    <g
                      key={s.id}
                      onMouseEnter={() => setHoveredIdx(i)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      onClick={() => setHoveredIdx(i)}
                      className="cursor-pointer"
                    >
                      <circle cx={cx} cy={cy} r={isHover ? 12 : 9} fill="transparent" />
                      {isHover && (
                        <circle cx={cx} cy={cy} r="9" fill="var(--accent)" fillOpacity="0.2" />
                      )}
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isHover ? 5.5 : 4.5}
                        fill="var(--surface-card)"
                        stroke="var(--accent-bright)"
                        strokeWidth="2.8"
                      />
                      <text
                        x={cx}
                        y={ch - 8}
                        textAnchor="middle"
                        style={{ fill: 'var(--ink-muted)', fontSize: '10px', fontFamily: 'var(--font-mono)' }}
                      >
                        {s.dateIso.slice(5)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </section>
          )}

          {/* Recent Sessions — clean stacked list on mobile (zero horizontal scroll!), expandable details table */}
          <section className="surface-card rounded-[24px] p-5 sm:p-6">
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">Recent Sessions</h2>

            {store.sessions.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--ink-secondary)]">
                No sessions logged yet. Start your first session from Today or Exercise.
              </p>
            ) : (
              <>
                <ul className="mt-3.5 space-y-2.5 md:hidden">
                  {[...store.sessions].reverse().map((s) => {
                    const plainTitle = getExerciseGuide(s.protocolId).plainTitle;
                    const statusLabel =
                      s.zone === 'green' ? 'Comfortable' : s.zone === 'amber' ? 'Steady' : 'Rest day';
                    return (
                      <li
                        key={s.id}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)]/60 px-4 py-3.5"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-[var(--ink-primary)]">
                            {plainTitle}
                          </div>
                          <div className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                            {s.dateIso} · {s.repCount} reps
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold ${
                            s.zone === 'green'
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                              : s.zone === 'amber'
                                ? 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                                : 'bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </li>
                    );
                  })}
                </ul>

                <details
                  open={isBetweenVisits}
                  className="mt-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/60 p-3.5"
                >
                  <summary className="cursor-pointer list-none text-xs font-bold text-[var(--ink-primary)]">
                    Detailed Measurements (Degrees &amp; Accuracy)
                  </summary>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full min-w-[540px] text-left text-[13px]">
                      <caption className="sr-only">Detailed session measurements</caption>
                      <thead className="border-b border-[var(--border-hairline)] text-[11px] font-semibold text-[var(--ink-muted)] uppercase">
                        <tr>
                          <th scope="col" className="pb-2.5 pr-3">Date</th>
                          <th scope="col" className="pb-2.5 pr-3">Exercise</th>
                          <th scope="col" className="pb-2.5 pr-3">Range (Avg / Peak)</th>
                          <th scope="col" className="pb-2.5 pr-3">Reps</th>
                          <th scope="col" className="pb-2.5 pr-3">Reliability</th>
                          <th scope="col" className="pb-2.5 pr-3">Comfort</th>
                          <th scope="col" className="pb-2.5">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-hairline)]">
                        {[...store.sessions].reverse().map((s) => {
                          const confPct =
                            s.meanConfidence !== null &&
                            s.meanConfidence !== undefined &&
                            Number.isFinite(s.meanConfidence)
                              ? Math.round(Math.max(0, Math.min(1, s.meanConfidence)) * 100)
                              : null;
                          const errText =
                            s.estimatedErrorDeg !== null &&
                            s.estimatedErrorDeg !== undefined &&
                            Number.isFinite(s.estimatedErrorDeg)
                              ? ` ±${s.estimatedErrorDeg.toFixed(1)}°`
                              : '';
                          return (
                            <tr key={s.id}>
                              <td className="tabular-nums py-2.5 pr-3 font-mono text-xs text-[var(--ink-muted)]">
                                {s.dateIso}
                              </td>
                              <td className="py-2.5 pr-3 font-medium text-[var(--ink-primary)]">
                                {getExerciseGuide(s.protocolId).plainTitle}
                              </td>
                              <td className="tabular-nums py-2.5 pr-3 font-mono text-xs">
                                {s.meanRomDeg.toFixed(0)}° / {s.peakRomDeg.toFixed(0)}°
                              </td>
                              <td className="tabular-nums py-2.5 pr-3 font-mono text-xs">{s.repCount}</td>
                              <td className="tabular-nums py-2.5 pr-3 font-mono text-xs text-[var(--ink-secondary)]">
                                {confPct !== null ? `${confPct}%${errText}` : '—'}
                              </td>
                              <td className="tabular-nums py-2.5 pr-3 font-mono text-xs">
                                {s.postPain010}/10
                              </td>
                              <td className="py-2.5">
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                    s.zone === 'green'
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                      : s.zone === 'amber'
                                        ? 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                                        : 'bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                                  }`}
                                >
                                  {s.zone === 'green'
                                    ? 'Comfortable'
                                    : s.zone === 'amber'
                                      ? 'Steady'
                                      : 'Rest day'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            )}
          </section>
        </div>
      )}

      {/* SECTION 2: PLAIN-ENGLISH BODY CHECK-IN */}
      {section === 'checkins' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="surface-card rounded-[24px] p-5 sm:p-6">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="Choose body area check-in">
              {(['PSFS', 'QuickDASH', 'KOOS-JR', 'NDI'] as const).map((k) => {
                const meta = PROM_PLAIN_META[k];
                const active = promKind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPromKind(k)}
                    className={`btn-tactile min-h-11 rounded-2xl border px-4 py-2 text-left text-xs font-bold sm:rounded-full ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span>{meta.plainLabel}</span>
                    {isBetweenVisits && (
                      <span className="ml-1.5 text-[10.5px] font-medium opacity-85">({k})</span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="mt-2.5 text-xs text-[var(--ink-secondary)]">
              {PROM_PLAIN_META[promKind].shortHint}
            </p>

            <div className="mt-6 space-y-5">
              {promKind === 'PSFS' && (
                <>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Rate how easily you can perform these everyday activities today (0 = unable, 10 = effortless).
                  </p>
                  {['Reach a top shelf overhead', 'Put on a coat or jacket'].map((label, idx) => (
                    <div key={label} className="space-y-2 rounded-2xl bg-[var(--surface-well)]/70 p-4">
                      <div className="flex items-center justify-between text-sm font-semibold text-[var(--ink-primary)]">
                        <span>{label}</span>
                        <span className="tabular-nums font-mono text-base font-bold text-[var(--accent-ink)]">
                          {psfsScores[idx]} / 10
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={10}
                        step={1}
                        aria-label={`${label} score 0 to 10`}
                        value={psfsScores[idx]}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setPsfsScores((prev) => (idx === 0 ? [val, prev[1]] : [prev[0], val]));
                        }}
                        className="w-full"
                      />
                      <div className="flex justify-between text-[11px] text-[var(--ink-muted)]">
                        <span>0 · Unable</span>
                        <span>10 · No difficulty</span>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {promKind === 'QuickDASH' && (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Over the past week, how much difficulty did you have with each task?
                  </p>
                  {QUICKDASH_QUESTIONS.map((q, i) => (
                    <div key={q} className="rounded-2xl bg-[var(--surface-well)]/65 p-3.5">
                      <div className="mb-2.5 text-[13px] font-medium text-[var(--ink-primary)]">{q}</div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {QUICKDASH_OPTIONS.map((opt, optIdx) => {
                          const val = optIdx + 1;
                          const active = qdScores[i] === val;
                          return (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setQdScores((prev) => prev.map((x, idx) => (idx === i ? val : x)))
                              }
                              className={`btn-tactile min-h-9 rounded-xl border text-[11px] font-semibold ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                  : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                              }`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {promKind === 'KOOS-JR' && (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Think about how your knee has felt over the last 7 days.
                  </p>
                  {KOOS_JR_QUESTIONS.map((q, i) => (
                    <div key={q} className="rounded-2xl bg-[var(--surface-well)]/65 p-3.5">
                      <div className="mb-2.5 text-[13px] font-medium text-[var(--ink-primary)]">{q}</div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {KOOS_JR_OPTIONS.map((opt, val) => {
                          const active = koosScores[i] === val;
                          return (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setKoosScores((prev) => prev.map((x, idx) => (idx === i ? val : x)))
                              }
                              className={`btn-tactile min-h-9 rounded-xl border text-[11px] font-semibold ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                  : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                              }`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {promKind === 'NDI' && (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Select how much neck discomfort affects each part of your day (0 = no impact, 5 = severe).
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {NDI_QUESTIONS.map((q, i) => (
                      <div key={q} className="rounded-2xl bg-[var(--surface-well)]/65 p-3.5">
                        <div className="mb-2 text-[13px] font-medium text-[var(--ink-primary)]">{q}</div>
                        <div className="grid grid-cols-3 gap-1">
                          {NDI_OPTIONS.map((opt, val) => {
                            const active = ndiScores[i] === val;
                            return (
                              <button
                                key={opt}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  setNdiScores((prev) => prev.map((x, idx) => (idx === i ? val : x)))
                                }
                                className={`btn-tactile min-h-8 rounded-lg border text-[10.5px] font-semibold ${
                                  active
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                    : 'border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--ink-secondary)]'
                                }`}
                              >
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-5">
              <div>
                <div className="text-lg font-extrabold text-[var(--accent-ink)]">
                  {liveProm.text}
                </div>
                <div className="mt-0.5 text-xs font-medium text-[var(--ink-primary)]">
                  {liveProm.meaning}
                </div>
                {isBetweenVisits && (
                  <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                    {liveProm.benchmark}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={handleSaveProm}
                className="btn-tactile min-h-11 rounded-full bg-[var(--accent)] px-6 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
              >
                Save {PROM_PLAIN_META[promKind].plainLabel} Check-In
              </button>
            </div>
          </section>

          <aside className="surface-card rounded-[24px] p-5">
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">Past Check-Ins</h2>
            {store.proms.length === 0 ? (
              <p className="mt-3 text-xs text-[var(--ink-secondary)]">
                No check-ins saved yet. Save one to track how everyday tasks feel over time.
              </p>
            ) : (
              <ul className="mt-3.5 space-y-2.5">
                {[...store.proms].reverse().map((p) => {
                  const info = describePromRecord(p, store.proms, isBetweenVisits);
                  return (
                    <li
                      key={p.id}
                      className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/70 p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--ink-primary)]">{info.title}</span>
                        <span className="tabular-nums text-xs font-extrabold text-[var(--accent-ink)]">
                          {info.badge}
                        </span>
                      </div>
                      <div className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
                        {info.detail}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">{p.dateIso}</div>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        </div>
      )}

      {/* SECTION 3: PLAN, EXPORT & OPTIONAL CLINICIAN TOOLS */}
      {section === 'clinician' && (
        <div className="space-y-5">
          {/* Plain-English All 10 Exercises List */}
          <section className="surface-card rounded-[24px] p-5 sm:p-6">
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              All {ALL_PROTOCOLS.length} Exercises
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Choose an exercise to prepare it for your summary or shareable care plan.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ALL_PROTOCOLS.map((p) => {
                const selected = p.id === rxProtocolId;
                const pGuide = getExerciseGuide(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setRxProtocolId(p.id);
                      if (p.meta.fsm.target_deg > 0) setRxCeilingDeg(p.meta.fsm.target_deg);
                      setRxHoldMs(p.meta.fsm.hold_ms);
                    }}
                    className={`btn-tactile flex flex-col items-start rounded-2xl border p-3.5 text-left ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)]/60 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="text-sm font-bold text-[var(--ink-primary)]">
                      {pGuide.plainTitle}
                    </span>
                    <span className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                      {pGuide.tagline}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Share & Privacy Cards */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <section className="surface-card rounded-[24px] p-5 sm:p-6">
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">Share a Progress Summary</h2>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                Create a printable summary for your doctor or physiotherapist.
              </p>
              {(store.dailyCheckIns.length > 0 || store.appointment.notes.length > 0) && (
                <p className="mt-2 text-xs font-semibold text-[var(--accent-ink)]">
                  Includes {store.dailyCheckIns.length} check-in{store.dailyCheckIns.length === 1 ? '' : 's'}
                  {' · '}
                  {store.appointment.notes.length} visit note{store.appointment.notes.length === 1 ? '' : 's'}
                </p>
              )}

              <label htmlFor={notesId} className="mt-4 block text-xs font-semibold text-[var(--ink-secondary)]">
                Notes to include
              </label>
              <textarea
                id={notesId}
                rows={2}
                value={soapNotes}
                onChange={(e) => setSoapNotes(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3 text-xs text-[var(--ink-primary)]"
              />

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSoapPreviewOpen((v) => !v)}
                  className="btn-tactile min-h-11 rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)]"
                >
                  {soapPreviewOpen ? 'Hide Preview' : 'Preview Summary'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadSoapHtml()}
                  className="btn-tactile min-h-11 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold"
                >
                  Download HTML
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadFhir()}
                  className="btn-tactile min-h-11 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-semibold text-[var(--ink-secondary)]"
                >
                  Export FHIR R4
                </button>
              </div>

              {soapPreviewOpen && (
                <iframe
                  title="Progress Summary Report Preview"
                  sandbox=""
                  srcDoc={soapHtml}
                  className="mt-4 h-72 w-full rounded-2xl border border-[var(--border-hairline)] bg-white"
                />
              )}
            </section>

            <section className="surface-card space-y-4 rounded-[24px] p-5 sm:p-6">
              <div>
                <h2 className="text-sm font-bold text-[var(--ink-primary)]">Privacy &amp; Device Storage</h2>
                <div className="mt-3 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-xs">
                  <div className="font-bold text-[var(--accent-ink)]">
                    {vaultInfo.runtime === 'tauri' ? 'Encrypted Local Storage Active' : 'Private Browser Preview Active'}
                  </div>
                  <div className="mt-1 text-[var(--ink-secondary)]">
                    All progress stays strictly on this device.
                    {vaultInfo.auditEntries !== null ? ` · ${vaultInfo.auditEntries} audit entries verified` : ''}
                  </div>
                </div>
              </div>

              <label className="flex cursor-pointer items-start justify-between gap-3 rounded-2xl bg-[var(--surface-well)] p-4">
                <div>
                  <div className="text-xs font-semibold text-[var(--ink-primary)]">
                    Optional Face Sign-In
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    Off by default. Stays on this device and can be wiped anytime.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={store.biometricConsentOptIn}
                  onChange={(e) => {
                    const next = { ...store, biometricConsentOptIn: e.target.checked };
                    saveClinicalStore(next);
                    setStore(next);
                    showToast(e.target.checked ? 'Opt-in preference saved locally.' : 'Disabled.');
                  }}
                  className="mt-0.5 h-5 w-5 accent-[var(--accent)]"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3">
                <button
                  type="button"
                  disabled={securityBusy}
                  onClick={() => void handleVerifyAudit()}
                  className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] disabled:opacity-50"
                >
                  Verify Storage
                </button>
                {vaultInfo.runtime === 'tauri' && onOpenVaultLock && (
                  <button
                    type="button"
                    onClick={onOpenVaultLock}
                    className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)]"
                  >
                    Lock / Switch Profile
                  </button>
                )}
                {onOpenOnboarding && (
                  <button
                    type="button"
                    onClick={onOpenOnboarding}
                    className="btn-tactile min-h-10 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-well)] px-4 text-xs font-semibold text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                  >
                    Re-run Setup
                  </button>
                )}
              </div>

              {securityMsg && (
                <p
                  role="status"
                  className={`rounded-xl border px-3.5 py-2 text-xs font-medium ${
                    securityMsg.tone === 'err'
                      ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose-ink)]'
                      : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  }`}
                >
                  {securityMsg.text}
                </p>
              )}

              <details className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3.5 text-xs">
                <summary className="cursor-pointer font-semibold text-[var(--ink-primary)]">
                  Security &amp; Encrypted Backup
                </summary>
                <div className="mt-3 space-y-3">
                  {vaultInfo.runtime !== 'tauri' && (
                    <p className="text-[11px] text-[var(--ink-secondary)]">
                      Encrypted backup, PIN changes, and key rotation run inside the native desktop and mobile app.
                    </p>
                  )}
                  <div className="flex flex-wrap items-end gap-2">
                    <label htmlFor={backupPassId} className="min-w-44 flex-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                      Backup passphrase (8+ chars)
                      <input
                        id={backupPassId}
                        type="password"
                        value={backupPassphrase}
                        onChange={(e) => setBackupPassphrase(e.target.value)}
                        className="mt-1 min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs text-[var(--ink-primary)]"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={securityBusy || vaultInfo.runtime !== 'tauri'}
                      onClick={() => void handleExportBackup()}
                      className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] disabled:opacity-50"
                    >
                      Export Backup
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label htmlFor={curPinId} className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      Current PIN
                      <input
                        id={curPinId}
                        type="password"
                        inputMode="numeric"
                        value={currentPin}
                        onChange={(e) => setCurrentPin(e.target.value)}
                        className="mt-1 min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs text-[var(--ink-primary)]"
                      />
                    </label>
                    <label htmlFor={newPinId} className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      New PIN (blank clears)
                      <input
                        id={newPinId}
                        type="password"
                        inputMode="numeric"
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value)}
                        className="mt-1 min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-xs text-[var(--ink-primary)]"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={securityBusy || vaultInfo.runtime !== 'tauri'}
                      onClick={() => void handleChangePin()}
                      className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] disabled:opacity-50"
                    >
                      Set / Change PIN
                    </button>
                    <button
                      type="button"
                      disabled={securityBusy || vaultInfo.runtime !== 'tauri'}
                      onClick={() => void handleRotateDek()}
                      className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] disabled:opacity-50"
                    >
                      Rotate Encryption Key
                    </button>
                  </div>
                </div>
              </details>
            </section>
          </div>

          {/* Shareable Care Plan (QR & Signed File) — open by default in Between Visits mode */}
          <details
            open={isBetweenVisits}
            className="surface-card rounded-[24px] p-5 sm:p-6"
          >
            <summary className="cursor-pointer list-none text-sm font-bold text-[var(--ink-primary)]">
              Shareable Care Plan (QR &amp; Signed File)
              <span className="mt-0.5 block text-xs font-normal text-[var(--ink-secondary)]">
                Physiotherapists can create or import a signed exercise plan as a QR code or file — works 100% offline.
              </span>
            </summary>

            <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
              <div className="flex flex-col items-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]/70 p-5 text-center">
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {getExerciseGuide(rxProtocol.id).plainTitle}
                </h3>

                <div className="mt-3 rounded-2xl border border-[var(--border-hairline)] bg-white p-3 shadow-xs">
                  <svg
                    role="img"
                    aria-label={`QR code for ${getExerciseGuide(rxProtocol.id).plainTitle} care plan`}
                    viewBox={`-2 -2 ${qrMatrix.size + 4} ${qrMatrix.size + 4}`}
                    className="h-40 w-40"
                    shapeRendering="crispEdges"
                  >
                    <rect x="-2" y="-2" width={qrMatrix.size + 4} height={qrMatrix.size + 4} fill="#ffffff" />
                    <path d={qrPath} fill="#11181c" />
                  </svg>
                </div>

                <div className="mt-4 w-full space-y-3 text-left text-xs">
                  <label className="block">
                    <div className="mb-1.5 flex justify-between font-medium">
                      <span className="text-[var(--ink-secondary)]">Safe range limit</span>
                      <span className="tabular-nums font-mono font-bold text-[var(--ink-primary)]">
                        {Math.round(rxCeilingDeg)}°
                      </span>
                    </div>
                    <input
                      type="range"
                      min={30}
                      max={165}
                      step={1}
                      value={rxCeilingDeg}
                      onChange={(e) => setRxCeilingDeg(Number(e.target.value))}
                      className="w-full"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-[var(--surface-well)] p-2.5">
                      <div className="text-[10.5px] font-medium text-[var(--ink-muted)]">Sets</div>
                      <div className="mt-1 flex items-center justify-between">
                        <button
                          type="button"
                          aria-label="Decrease sets"
                          onClick={() => setRxSets((s) => Math.max(1, s - 1))}
                          className="btn-tactile flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                        >
                          −
                        </button>
                        <span className="tabular-nums font-mono text-sm font-bold">{rxSets}</span>
                        <button
                          type="button"
                          aria-label="Increase sets"
                          onClick={() => setRxSets((s) => Math.min(6, s + 1))}
                          className="btn-tactile flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[var(--surface-well)] p-2.5">
                      <div className="text-[10.5px] font-medium text-[var(--ink-muted)]">Reps / set</div>
                      <div className="mt-1 flex items-center justify-between">
                        <button
                          type="button"
                          aria-label="Decrease reps"
                          onClick={() => setRxReps((r) => Math.max(3, r - 1))}
                          className="btn-tactile flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                        >
                          −
                        </button>
                        <span className="tabular-nums font-mono text-sm font-bold">{rxReps}</span>
                        <button
                          type="button"
                          aria-label="Increase reps"
                          onClick={() => setRxReps((r) => Math.min(25, r + 1))}
                          className="btn-tactile flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-card)] font-mono font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <label htmlFor={rxClinicianId} className="mt-4 block w-full text-left text-xs font-medium text-[var(--ink-secondary)]">
                  Clinician name
                  <input
                    id={rxClinicianId}
                    type="text"
                    value={clinicianLabel}
                    onChange={(e) => setClinicianLabel(e.target.value)}
                    className="mt-1 min-h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] px-3 text-xs text-[var(--ink-primary)]"
                  />
                </label>

                <button
                  type="button"
                  disabled={rxBusy}
                  onClick={() => void handleExportSignedRx()}
                  className="btn-tactile mt-4 min-h-11 w-full rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {rxBusy ? 'Signing…' : 'Save Signed Plan File (.json)'}
                </button>

                {signedFingerprint && (
                  <div className="mt-2.5 w-full rounded-xl bg-[var(--surface-well)] p-2.5 text-left text-[11px] text-[var(--ink-secondary)]">
                    <div className="font-semibold text-[var(--accent-ink)]">Signed offline</div>
                    <div className="mt-0.5 truncate font-mono">{signedFingerprint.slice(0, 24)}…</div>
                  </div>
                )}
              </div>

              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                      Import a Clinician&apos;s Care Plan
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                      Upload a signed <span className="font-mono">.kinesis-rx.json</span> file, scan a QR code, or paste it below.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <label
                      htmlFor={rxFileId}
                      className="btn-tactile inline-flex min-h-10 cursor-pointer items-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)]"
                    >
                      Upload .json
                      <input
                        id={rxFileId}
                        type="file"
                        accept=".json,application/json"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          void file.text().then(setRxImportText);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {qrScanSupported && (
                      <button
                        type="button"
                        disabled={qrScanning}
                        onClick={() => void handleScanQrWithCamera()}
                        className="btn-tactile min-h-10 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--ink-primary)] disabled:opacity-50"
                      >
                        {qrScanning ? 'Scanning…' : 'Scan QR with Camera'}
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label htmlFor={rxImportId} className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Plan file contents
                  </label>
                  <textarea
                    id={rxImportId}
                    rows={3}
                    value={rxImportText}
                    onChange={(e) => setRxImportText(e.target.value)}
                    placeholder='Paste signed {"schema_version":1,...} plan file here'
                    className="mt-1.5 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-well)] p-3 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                </div>

                {rxImportError && (
                  <p
                    role="alert"
                    className="rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--rose-ink)]"
                  >
                    {rxImportError}
                  </p>
                )}

                {rxImportPreview && (
                  <div
                    className={`rounded-2xl border p-4 text-xs ${
                      rxImportPreview.check.valid
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                        : 'border-[var(--rose-border)] bg-[var(--rose-soft)]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`font-bold ${
                          rxImportPreview.check.valid
                            ? 'text-[var(--accent-ink)]'
                            : 'text-[var(--rose-ink)]'
                        }`}
                      >
                        {rxImportPreview.check.valid
                          ? 'Verified plan signature'
                          : `Verification failed: ${rxImportPreview.check.reason ?? 'Invalid signature'}`}
                      </span>
                      {rxImportPreview.check.fingerprint && (
                        <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                          Key {rxImportPreview.check.fingerprint.slice(0, 16)}…
                        </span>
                      )}
                    </div>
                    {rxImportPreview.rx.items[0] && (
                      <div className="mt-2 text-[var(--ink-primary)]">
                        <span className="font-semibold">{rxImportPreview.rx.clinician_label}</span>
                        {' · '}
                        {getExerciseGuide(rxImportPreview.rx.items[0].protocol_id).plainTitle}
                        {' · '}
                        {rxImportPreview.rx.items[0].sets} × {rxImportPreview.rx.items[0].reps_per_set}
                      </div>
                    )}
                    {rxImportPreview.check.valid && (
                      <button
                        type="button"
                        disabled={rxBusy}
                        onClick={() => void handleApplyImportedRx()}
                        className="btn-tactile mt-3 min-h-10 rounded-full bg-[var(--accent)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                      >
                        Apply This Plan
                      </button>
                    )}
                  </div>
                )}

                {vaultPrescriptions.length > 0 && (
                  <div className="border-t border-[var(--border-hairline)] pt-4">
                    <h4 className="text-xs font-bold text-[var(--ink-primary)]">Saved Care Plans</h4>
                    <ul className="mt-2 space-y-2">
                      {vaultPrescriptions.map((vp) => (
                        <li
                          key={vp.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-well)] px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <span className="font-semibold text-[var(--ink-primary)]">{vp.clinician_label}</span>
                            <span className="ml-2 text-[var(--ink-muted)]">
                              {vp.imported_at.slice(0, 10)}
                              {vp.revoked_at ? ' · Revoked' : ' · Active'}
                            </span>
                          </div>
                          {!vp.revoked_at && (
                            <button
                              type="button"
                              onClick={() => {
                                void revokeVaultPrescription(store.activeProfileId, vp.id).then(async (r) => {
                                  if (r.ok && store.activeProfileId) {
                                    setVaultPrescriptions(await listVaultPrescriptions(store.activeProfileId));
                                    showToast('Care plan removed.');
                                  }
                                });
                              }}
                              className="btn-tactile min-h-9 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-[11px] font-semibold text-[var(--ink-primary)]"
                            >
                              Revoke
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
