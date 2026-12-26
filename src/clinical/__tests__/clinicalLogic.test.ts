import { describe, expect, it } from 'vitest';
import {
  adaptSilbernagelDose,
  buildFhirBundlePreview,
  buildPostSetKrSummary,
  buildSoapReportHtmlPreview,
  computeAdherenceMetrics,
  computeDualTaskCost,
  computeKindStreak,
  computeRestingPainTrendRising,
  computeTheilSenSlope,
  createFreshUserStore,
  daysUntilDate,
  evaluateDailyCheckIn,
  isMcidImproved,
  loadClinicalStore,
  MCID_PSFS,
  MCID_QUICKDASH,
  recordDailyCheckIn,
  scoreKoosJr,
  scoreNdi,
  scorePsfs,
  scoreQuickDash,
  type DailyDose,
} from '../clinicalLogic';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../qrMatrix';

describe('PROM exact parity with crates/kinesis-rx', () => {
  it('scores PSFS and validates MCID thresholds', () => {
    const r = scorePsfs([
      { label: 'Reach shelf', score: 4 },
      { label: 'Put on coat', score: 6 },
    ]);
    expect(r.meanScore).toBeCloseTo(5.0, 6);
    expect(isMcidImproved(4.0, 6.0, MCID_PSFS, true)).toBe(true);
    expect(isMcidImproved(4.0, 5.5, MCID_PSFS, true)).toBe(false);
    expect(isMcidImproved(50.0, 32.0, MCID_QUICKDASH, false)).toBe(true);
    expect(() => scorePsfs([])).toThrow();
  });

  it('scores QuickDASH complete, 10/11 partial, and rejects <10', () => {
    expect(scoreQuickDash(Array(11).fill(1)).disabilityScore).toBeCloseTo(0, 6);
    expect(scoreQuickDash(Array(11).fill(5)).disabilityScore).toBeCloseTo(100, 6);
    const partial = Array<number | null>(11).fill(3);
    partial[10] = null;
    const res = scoreQuickDash(partial);
    expect(res.answeredCount).toBe(10);
    expect(res.disabilityScore).toBeCloseTo(50, 6);
    partial[9] = null;
    expect(() => scoreQuickDash(partial)).toThrow();
  });

  it('scores KOOS-JR using exact HSS interval lookup table', () => {
    expect(scoreKoosJr([0, 0, 0, 0, 0, 0, 0]).intervalScore).toBeCloseTo(100.0, 3);
    expect(scoreKoosJr([2, 2, 2, 2, 2, 2, 2]).intervalScore).toBeCloseTo(52.465, 3);
    expect(scoreKoosJr([4, 4, 4, 4, 4, 4, 4]).intervalScore).toBeCloseTo(0.0, 3);
  });

  it('scores NDI disability percentage', () => {
    const ndi = scoreNdi([1, 2, 1, 2, 1, 2, 1, 2, 1, 2]);
    expect(ndi.rawSum).toBe(15);
    expect(ndi.disabilityPct).toBeCloseTo(30, 6);
  });
});

describe('Silbernagel v2 dosing', () => {
  const baseDose: DailyDose = {
    protocolId: 'ortho_shoulder_abduction',
    targetRomDeg: 100,
    sets: 3,
    repsPerSet: 10,
    holdMs: 1500,
    restBetweenSetsS: 45,
    consecutiveFlares: 0,
    consecutiveGreen: 0,
  };

  it('progresses in green zone within clinician ceiling', () => {
    const d = adaptSilbernagelDose(baseDose, 1, false, false, 98, 120);
    expect(d.zone).toBe('green');
    expect(d.nextDose.targetRomDeg).toBe(103);
    expect(d.nextDose.repsPerSet).toBe(11);
  });

  it('holds steady in amber zone with extra rest', () => {
    const d = adaptSilbernagelDose(baseDose, 4, false, false, 98, 120);
    expect(d.zone).toBe('amber');
    expect(d.nextDose.targetRomDeg).toBe(100);
    expect(d.nextDose.restBetweenSetsS).toBe(60);
  });

  it('Rule #3 downgrades low-pain session to red when resting trend rises', () => {
    const d = adaptSilbernagelDose(baseDose, 1, false, true, 98, 120);
    expect(d.zone).toBe('red');
    expect(d.notifyClinician).toBe(true);
    expect(d.nextDose.repsPerSet).toBe(7);
  });
});

describe('Kind Streak, Dual-Task Cost, Theil-Sen, Exports & QR Matrix', () => {
  it('computes Kind Streak without penalizing recovery rest days', () => {
    const res = computeKindStreak([
      { dateIso: '2026-12-01', label: 'Mon', kind: 'completed', note: '' },
      { dateIso: '2026-12-02', label: 'Tue', kind: 'rest', note: 'Honored rest' },
      { dateIso: '2026-12-03', label: 'Wed', kind: 'deload', note: 'Gentle' },
      { dateIso: '2026-12-04', label: 'Thu', kind: 'upcoming', note: '' },
    ]);
    expect(res.streakDays).toBe(3);
    expect(res.protectedRestDays).toBe(1);
    expect(res.completedDays).toBe(2);
  });

  it('computes Dual-Task Cost percentage and interpretation', () => {
    expect(computeDualTaskCost(10, 8, true)).toEqual({ costPct: 20, interpretation: 'elevated' });
    expect(computeDualTaskCost(10, 9.2, true)).toEqual({ costPct: 8, interpretation: 'minimal' });
  });

  it('computes robust Theil-Sen slope resisting an outlier', () => {
    const pts = [
      { x: 0, y: 80 },
      { x: 1, y: 85 },
      { x: 2, y: 90 },
      { x: 3, y: 95 },
      { x: 4, y: 150 }, // outlier
    ];
    const slope = computeTheilSenSlope(pts);
    expect(slope).not.toBeNull();
    expect(slope!).toBeGreaterThan(4.5);
    expect(slope!).toBeLessThan(12);
  });

  it('escapes XSS in SOAP HTML preview and builds valid FHIR R4 bundle', () => {
    const store = loadClinicalStore();
    const html = buildSoapReportHtmlPreview(store, '<script>alert(1)</script>', 6, '<b>note</b>');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const bundle = JSON.parse(buildFhirBundlePreview(store, 'ortho_shoulder_abduction', 'Shoulder', '89842-2'));
    expect(bundle.resourceType).toBe('Bundle');
    // Includes Patient resource + one Observation per session.
    expect(bundle.entry.length).toBe(store.sessions.length + 1);
    expect(bundle.entry[0].resource.resourceType).toBe('Patient');
  });

  it('encodes valid offline QR matrix with finder patterns and SVG path', () => {
    const qr = encodeQrMatrix(JSON.stringify({ v: 3, id: 'ortho_shoulder_abduction', rom: 112 }));
    expect(qr.size).toBeGreaterThanOrEqual(21);
    // Top-left finder corners must be dark
    expect(qr.modules[0]![0]).toBe(true);
    expect(qr.modules[0]![6]).toBe(true);
    expect(qr.modules[6]![0]).toBe(true);
    expect(qr.modules[3]![3]).toBe(true);
    const path = qrMatrixToSvgPath(qr);
    expect(path.startsWith('M0,0h1v1h-1z')).toBe(true);
  });
});

describe('Self-Guided & Between-Visits daily check-in helpers', () => {
  it('evaluates all four daily check-in recommendations cleanly', () => {
    expect(evaluateDailyCheckIn(1, false, false).recommendation).toBe('full_session');
    expect(evaluateDailyCheckIn(4, false, false).recommendation).toBe('gentle_pace');
    expect(evaluateDailyCheckIn(6, false, false).recommendation).toBe('rest_day');
    expect(evaluateDailyCheckIn(2, true, false).recommendation).toBe('rest_day');
    // Red flag always overrides even with low pain
    expect(evaluateDailyCheckIn(1, false, true).recommendation).toBe('seek_care');
  });

  it('upserts daily check-ins and honors protected rest days without overwriting completed days', () => {
    const base = loadClinicalStore();
    const todayIso = base.rhythm.find((d) => d.label === 'Today')!.dateIso;

    const afterRest = recordDailyCheckIn(base, {
      pain010: 6,
      stiffnessOrFlare: true,
      redFlagWarning: false,
      tookRestDay: true,
      note: 'Sore after stairs',
      dateIso: todayIso,
    });
    expect(afterRest.dailyCheckIns).toHaveLength(1);
    expect(afterRest.rhythm.find((d) => d.label === 'Today')?.kind).toBe('rest');

    // Updating the same day replaces instead of duplicating
    const updated = recordDailyCheckIn(afterRest, {
      pain010: 4,
      stiffnessOrFlare: false,
      redFlagWarning: false,
      tookRestDay: true,
      note: 'Feeling calmer',
      dateIso: todayIso,
    });
    expect(updated.dailyCheckIns).toHaveLength(1);
    expect(updated.dailyCheckIns[0]?.note).toBe('Feeling calmer');

    // Completed day must not be overwritten by rest
    const completedStore = {
      ...base,
      rhythm: base.rhythm.map((d) =>
        d.label === 'Today' ? { ...d, kind: 'completed' as const } : d,
      ),
    };
    const afterCheck = recordDailyCheckIn(completedStore, {
      pain010: 5,
      stiffnessOrFlare: false,
      redFlagWarning: false,
      tookRestDay: true,
      note: 'Post-session check',
      dateIso: todayIso,
    });
    expect(afterCheck.rhythm.find((d) => d.label === 'Today')?.kind).toBe('completed');
  });

  it('closes the 24-hour Silbernagel flare loop once per day and computes Rule #3 trends automatically', () => {
    const base = loadClinicalStore();
    const initialReps = base.currentDose.repsPerSet;
    const todayIso = '2026-12-25';

    // Consecutive flares trigger Rule #3 automatically
    expect(
      computeRestingPainTrendRising([
        { id: '1', dateIso: '2026-12-23', pain010: 2, stiffnessOrFlare: true, redFlagWarning: false, recommendation: 'rest_day', tookRestDay: false, note: '' },
        { id: '2', dateIso: '2026-12-24', pain010: 3, stiffnessOrFlare: true, redFlagWarning: false, recommendation: 'rest_day', tookRestDay: false, note: '' },
      ]),
    ).toBe(true);

    // Rising pain mean >= +1.5 over >= 6 days triggers Rule #3
    expect(
      computeRestingPainTrendRising([
        { id: '1', dateIso: '2026-12-10', pain010: 1, stiffnessOrFlare: false, redFlagWarning: false, recommendation: 'full_session', tookRestDay: false, note: '' },
        { id: '2', dateIso: '2026-12-12', pain010: 1, stiffnessOrFlare: false, redFlagWarning: false, recommendation: 'full_session', tookRestDay: false, note: '' },
        { id: '3', dateIso: '2026-12-15', pain010: 3, stiffnessOrFlare: false, redFlagWarning: false, recommendation: 'gentle_pace', tookRestDay: false, note: '' },
        { id: '4', dateIso: '2026-12-18', pain010: 4, stiffnessOrFlare: false, redFlagWarning: false, recommendation: 'gentle_pace', tookRestDay: false, note: '' },
      ]),
    ).toBe(true);

    // Morning flare auto-deloads dose once per day
    const flared = recordDailyCheckIn(base, {
      pain010: 4,
      stiffnessOrFlare: true,
      redFlagWarning: false,
      tookRestDay: true,
      note: 'Morning flare',
      dateIso: todayIso,
    });
    expect(flared.lastDailyDoseAdjustment?.dateIso).toBe(todayIso);
    expect(flared.lastDailyDoseAdjustment?.zone).toBe('red');
    expect(flared.currentDose.repsPerSet).toBeLessThan(initialReps);

    // Same-day edit must NOT double-deload
    const edited = recordDailyCheckIn(flared, {
      pain010: 5,
      stiffnessOrFlare: true,
      redFlagWarning: false,
      tookRestDay: true,
      note: 'Updated flare note',
      dateIso: todayIso,
    });
    expect(edited.currentDose.repsPerSet).toBe(flared.currentDose.repsPerSet);
  });

  it('computes 30-day active days, 6-in-14 habit point, clean onboarding store, and post-set KR summary', () => {
    const fresh = createFreshUserStore({
      displayName: 'Jordan',
      focusProtocolId: 'ortho_shoulder_abduction',
      careMode: 'between_visits',
      preferredPosture: 'seated_desk',
      baselinePain: 2,
      psfsActivity: 'Reach top shelf',
      psfsScore: 4,
      todayIso: '2026-12-25',
    });
    expect(fresh.onboardingCompleted).toBe(true);
    expect(fresh.usingSampleData).toBe(false);
    expect(fresh.sessions).toHaveLength(0);
    expect(fresh.proms).toHaveLength(1);
    expect(fresh.dailyCheckIns).toHaveLength(1);
    expect(fresh.preferredPosture).toBe('seated_desk');

    const seeded = loadClinicalStore();
    const todayIso = seeded.rhythm.find((d) => d.label === 'Today')!.dateIso;
    const adherence = computeAdherenceMetrics(seeded.sessions, seeded.dailyCheckIns, todayIso);
    expect(adherence.habitGoalTarget).toBe(6);
    expect(adherence.sessionsLast14).toBe(6);
    expect(adherence.habitGoalMet).toBe(true);
    expect(adherence.activeDaysLast30).toBe(6);

    const kr = buildPostSetKrSummary(
      [
        {
          rep_index: 1,
          peak_rom_deg: 112,
          target_rom_used_deg: 110,
          hold_ms: 1500,
          hold_met: true,
          hold_sd_deg: 1.2,
          ldlj_smoothness: -6.5,
          ldlj_concentric: -6.2,
          ldlj_eccentric: -6.8,
          lsi_pct: 90,
          trajectory_quality: {
            quality_score_0_100: 88,
            tempo_score_0_100: 90,
            dtw_distance: 0.12,
            concentric_s: 1.5,
            hold_s: 1.5,
            eccentric_s: 1.8,
            eccentric_ratio: 1.0,
            eccentric_collapse: false,
            momentum_cheating: false,
            hesitation_arcs_deg: [],
          },
          compensations: ['shoulder_hike'],
          duration_ms: 4200,
          mean_confidence: 0.94,
        },
      ],
      10,
      110,
    );
    expect(kr).toContain('1 of 10 reps reached target smoothly');
    expect(kr).toContain('keep your shoulder soft');
    expect(buildPostSetKrSummary([], 10, 110)).toBeNull();
  });

  it('includes measurement reliability metadata in SOAP HTML and FHIR R4 previews', () => {
    const store = loadClinicalStore();
    store.sessions[0] = {
      ...store.sessions[0]!,
      meanConfidence: 0.92,
      estimatedErrorDeg: 3.1,
    };
    const html = buildSoapReportHtmlPreview(store, 'Shoulder', 6, 'Notes');
    expect(html).toContain('92% (±3.1°)');

    const bundle = JSON.parse(
      buildFhirBundlePreview(store, 'ortho_shoulder_abduction', 'Shoulder', '89842-2'),
    );
    const obs = bundle.entry.find(
      (e: { resource: { resourceType: string } }) => e.resource.resourceType === 'Observation',
    );
    expect(obs.resource.note[0].text).toContain('Confidence 92%');
    expect(obs.resource.note[0].text).toContain('Est. error ±3.1 deg');
  });

  it('computes UTC calendar days until appointment without timezone drift', () => {
    expect(daysUntilDate('2026-12-30', '2026-12-24')).toBe(6);
    expect(daysUntilDate('2026-12-24', '2026-12-24')).toBe(0);
    expect(daysUntilDate('2026-12-20', '2026-12-24')).toBe(-4);
    expect(daysUntilDate(null, '2026-12-24')).toBeNull();
    expect(daysUntilDate('invalid', '2026-12-24')).toBeNull();
  });

  it('includes and XSS-escapes between-visit check-ins and notes in SOAP HTML preview', () => {
    const base = loadClinicalStore();
    const withCheckIn = recordDailyCheckIn(base, {
      pain010: 4,
      stiffnessOrFlare: false,
      redFlagWarning: false,
      tookRestDay: false,
      note: '<img src=x onerror=alert(1)>',
      dateIso: '2026-12-24',
    });
    withCheckIn.appointment = {
      nextVisitDateIso: '2026-12-30',
      clinicianName: 'Dr. <Test>',
      notes: [
        {
          id: 'n1',
          dateIso: '2026-12-24',
          kind: 'question',
          text: 'Should I stretch <script>bad()</script>?',
        },
      ],
    };

    const html = buildSoapReportHtmlPreview(withCheckIn, 'Shoulder', 6, 'Notes');
    expect(html).toContain('Between-Visit Check-Ins');
    expect(html).toContain('2026-12-30');
    expect(html).not.toContain('<script>bad()</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Dr. &lt;Test&gt;');
  });

  it('hydrates legacy localStorage payloads missing new careMode/check-in/appointment fields', () => {
    const origWindow = globalThis.window;
    const storeMap = new Map<string, string>();
    const legacy = {
      ...loadClinicalStore(),
      careMode: undefined,
      dailyCheckIns: undefined,
      appointment: undefined,
    };
    storeMap.set('kinesis-clinical-store-v4', JSON.stringify(legacy));
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => storeMap.get(k) ?? null,
          setItem: (k: string, v: string) => void storeMap.set(k, v),
        },
      },
    });
    try {
      const loaded = loadClinicalStore();
      expect(loaded.careMode).toBe('self_guided');
      expect(loaded.dailyCheckIns).toEqual([]);
      expect(loaded.appointment).toEqual({
        nextVisitDateIso: null,
        clinicianName: '',
        notes: [],
      });
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: origWindow,
      });
    }
  });
});
