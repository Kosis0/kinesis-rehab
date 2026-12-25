import type { Page } from '@playwright/test';

export interface MockSupabaseSeed {
  userId?: string;
  email?: string;
  password?: string;
  displayName?: string;
  onboarded?: boolean;
  withSampleSessions?: boolean;
}

function buildSeededProfile(userId: string, displayName: string, onboarded: boolean) {
  const now = Date.now();
  const isoDay = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
  const shortDay = (offset: number) =>
    new Date(now + offset * 86_400_000).toLocaleDateString('en-US', { weekday: 'short' });
  return {
    user_id: userId,
    display_name: displayName,
    care_mode: 'self_guided',
    focus_protocol_id: 'ortho_shoulder_abduction',
    preferred_posture: 'auto',
    onboarding_completed: onboarded,
    current_dose: {
      protocolId: 'ortho_shoulder_abduction',
      targetRomDeg: 112,
      sets: 3,
      repsPerSet: 10,
      holdMs: 1500,
      restBetweenSetsS: 45,
      consecutiveFlares: 0,
      consecutiveGreen: 2,
    },
    appointment: { nextVisitDateIso: null, clinicianName: '', notes: [] },
    rhythm: [
      { dateIso: isoDay(-6), label: shortDay(-6), kind: 'completed', note: '10 reps' },
      { dateIso: isoDay(-5), label: shortDay(-5), kind: 'rest', note: 'Rest day' },
      { dateIso: isoDay(-4), label: shortDay(-4), kind: 'deload', note: 'Gentle pace' },
      { dateIso: isoDay(-3), label: shortDay(-3), kind: 'rest', note: 'Rest day' },
      { dateIso: isoDay(-2), label: shortDay(-2), kind: 'completed', note: '10 reps' },
      { dateIso: isoDay(-1), label: shortDay(-1), kind: 'completed', note: '10 reps' },
      { dateIso: isoDay(0), label: 'Today', kind: 'upcoming', note: 'Ready when you are' },
    ],
    last_daily_dose_adjustment: null,
    app_preferences: {},
  };
}

function buildSeededSessions(userId: string) {
  const now = Date.now();
  const isoDay = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
  return [
    {
      client_id: 'seed-1',
      user_id: userId,
      date_iso: isoDay(-12),
      protocol_id: 'ortho_shoulder_abduction',
      protocol_name: 'Side Arm Raise',
      mean_rom_deg: 86,
      peak_rom_deg: 94,
      rep_count: 8,
      mean_ldlj: -9.8,
      mean_lsi_pct: 76.4,
      mean_confidence: 0.9,
      estimated_error_deg: 2.3,
      post_pain_0_10: 4,
      post_rpe_1_10: 6,
      zone: 'amber',
      next_day_flare: false,
      resting_pain_trend_rising: false,
    },
    {
      client_id: 'seed-2',
      user_id: userId,
      date_iso: isoDay(-1),
      protocol_id: 'ortho_shoulder_abduction',
      protocol_name: 'Side Arm Raise',
      mean_rom_deg: 110,
      peak_rom_deg: 118,
      rep_count: 10,
      mean_ldlj: -6.8,
      mean_lsi_pct: 90.4,
      mean_confidence: 0.93,
      estimated_error_deg: 1.9,
      post_pain_0_10: 1,
      post_rpe_1_10: 4,
      zone: 'green',
      next_day_flare: false,
      resting_pain_trend_rising: false,
    },
  ];
}

function makeFakeJwt(sub: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email,
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');
  return `${header}.${payload}.fakesig`;
}

/**
 * Intercepts all Supabase Auth & PostgREST calls in memory so Playwright tests stay
 * fast, deterministic, and strictly zero-external-network while exercising the real SDK.
 */
export async function attachMockSupabase(page: Page, seed?: MockSupabaseSeed) {
  const users = new Map<
    string,
    { id: string; email: string; password: string; displayName: string }
  >();
  const profiles = new Map<string, Record<string, unknown>>();
  const sessionsByUser = new Map<string, Array<Record<string, unknown>>>();
  const checkInsByUser = new Map<string, Array<Record<string, unknown>>>();
  const promsByUser = new Map<string, Array<Record<string, unknown>>>();

  if (seed?.email && seed.password) {
    const uid = seed.userId ?? '00000000-0000-4000-8000-000000000001';
    const name = seed.displayName ?? 'Alex';
    users.set(seed.email.toLowerCase(), {
      id: uid,
      email: seed.email,
      password: seed.password,
      displayName: name,
    });
    if (seed.onboarded !== false) {
      profiles.set(uid, buildSeededProfile(uid, name, true));
    }
    if (seed.withSampleSessions) {
      sessionsByUser.set(uid, buildSeededSessions(uid));
    }
  }

  let currentUserId: string | null = null;

  await page.route('https://*.supabase.co/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'content-type': 'application/json',
    };

    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors, body: '' });
      return;
    }

    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, headers: cors, body: JSON.stringify(body) });

    // Auth endpoints
    if (path === '/auth/v1/signup' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}') as {
        email?: string;
        password?: string;
        data?: { display_name?: string };
      };
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !body.password || body.password.length < 8) {
        return json({ message: 'Password should be at least 8 characters' }, 400);
      }
      if (users.has(email)) {
        return json({ message: 'User already registered' }, 422);
      }
      const id = `00000000-0000-4000-8000-${String(users.size + 1).padStart(12, '0')}`;
      const displayName = body.data?.display_name?.trim() || 'Alex';
      users.set(email, { id, email, password: body.password, displayName });
      currentUserId = id;
      const userObj = {
        id,
        aud: 'authenticated',
        role: 'authenticated',
        email,
        user_metadata: { display_name: displayName },
      };
      return json({
        access_token: makeFakeJwt(id, email),
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: `refresh-${id}`,
        user: userObj,
      });
    }

    if (path === '/auth/v1/token' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}') as { email?: string; password?: string };
      const email = String(body.email || '').trim().toLowerCase();
      const found = users.get(email);
      if (!found || found.password !== body.password) {
        return json({ message: 'Invalid login credentials' }, 400);
      }
      currentUserId = found.id;
      return json({
        access_token: makeFakeJwt(found.id, found.email),
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: `refresh-${found.id}`,
        user: {
          id: found.id,
          aud: 'authenticated',
          role: 'authenticated',
          email: found.email,
          user_metadata: { display_name: found.displayName },
        },
      });
    }

    if (path === '/auth/v1/recover' && method === 'POST') {
      return json({});
    }

    if (path === '/auth/v1/logout' && method === 'POST') {
      currentUserId = null;
      return route.fulfill({ status: 204, headers: cors, body: '' });
    }

    if (path === '/auth/v1/user') {
      const active = [...users.values()].find((u) => u.id === currentUserId);
      if (!active) return json({ message: 'Unauthorized' }, 401);
      if (method === 'PUT') {
        const body = JSON.parse(req.postData() || '{}') as { data?: { display_name?: string } };
        if (body.data?.display_name) active.displayName = body.data.display_name;
      }
      return json({
        id: active.id,
        aud: 'authenticated',
        role: 'authenticated',
        email: active.email,
        user_metadata: { display_name: active.displayName },
      });
    }

    // PostgREST endpoints
    if (path === '/rest/v1/user_profiles') {
      if (method === 'GET') {
        const uid = url.searchParams.get('user_id')?.replace(/^eq\./, '') || currentUserId;
        const row = uid ? profiles.get(uid) ?? null : null;
        return json(req.headers().accept?.includes('vnd.pgrst.object') ? row : row ? [row] : []);
      }
      if (method === 'POST') {
        const payload = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
        const uid = String(payload.user_id || currentUserId || '');
        profiles.set(uid, payload);
        return json(payload, 201);
      }
    }

    if (path === '/rest/v1/workout_sessions') {
      const uid = url.searchParams.get('user_id')?.replace(/^eq\./, '') || currentUserId || '';
      if (method === 'GET') return json(sessionsByUser.get(uid) ?? []);
      if (method === 'POST') {
        const rows = JSON.parse(req.postData() || '[]') as Array<Record<string, unknown>>;
        sessionsByUser.set(uid, Array.isArray(rows) ? rows : [rows]);
        return json(rows, 201);
      }
    }

    if (path === '/rest/v1/daily_check_ins') {
      const uid = url.searchParams.get('user_id')?.replace(/^eq\./, '') || currentUserId || '';
      if (method === 'GET') return json(checkInsByUser.get(uid) ?? []);
      if (method === 'POST') {
        const rows = JSON.parse(req.postData() || '[]') as Array<Record<string, unknown>>;
        checkInsByUser.set(uid, Array.isArray(rows) ? rows : [rows]);
        return json(rows, 201);
      }
    }

    if (path === '/rest/v1/prom_records') {
      const uid = url.searchParams.get('user_id')?.replace(/^eq\./, '') || currentUserId || '';
      if (method === 'GET') return json(promsByUser.get(uid) ?? []);
      if (method === 'POST') {
        const rows = JSON.parse(req.postData() || '[]') as Array<Record<string, unknown>>;
        promsByUser.set(uid, Array.isArray(rows) ? rows : [rows]);
        return json(rows, 201);
      }
    }

    return json({});
  });

  return { profiles, sessionsByUser };
}

export async function signInViaUi(page: Page, email: string, password: string) {
  const signInBtn = page.locator('header').getByRole('button', { name: 'Sign In' });
  if (await signInBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await signInBtn.click();
  }
  await page.locator('#signin-email').fill(email);
  await page.locator('#signin-password').fill(password);
  await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
}
