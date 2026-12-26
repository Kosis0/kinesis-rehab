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

function decodeJwtSub(authHeader: string | undefined): string | null {
  if (!authHeader || !/^Bearer\s+/i.test(authHeader)) return null;
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
      sub?: unknown;
      exp?: unknown;
    };
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload.sub;
  } catch {
    return null;
  }
}

function upsertByKey(
  existing: Array<Record<string, unknown>>,
  incoming: Array<Record<string, unknown>>,
  keyField: string,
): Array<Record<string, unknown>> {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const row of existing) {
    const k = String(row[keyField] ?? '');
    if (k) byKey.set(k, row);
  }
  for (const row of incoming) {
    const k = String(row[keyField] ?? '');
    if (k) {
      byKey.set(k, { ...(byKey.get(k) ?? {}), ...row });
    }
  }
  return [...byKey.values()];
}

/**
 * Intercepts all Supabase Auth, PostgREST & Edge Function calls in memory so Playwright tests
 * stay fast, deterministic, and isolated from external services while exercising the real SDK.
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
  let deletedUserIds: string[] = [];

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
    const headers = req.headers();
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

    const requireBearerUserId = (): string | null => {
      const sub = decodeJwtSub(headers.authorization);
      if (!sub) return null;
      const exists = [...users.values()].some((u) => u.id === sub);
      return exists ? sub : null;
    };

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
      const uid = requireBearerUserId();
      const active = uid ? [...users.values()].find((u) => u.id === uid) : undefined;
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

    // Edge Functions
    if (path === '/functions/v1/delete-account' && method === 'POST') {
      const uid = requireBearerUserId();
      if (!uid) return json({ error: 'Unauthorized' }, 401);
      for (const [email, user] of users.entries()) {
        if (user.id === uid) users.delete(email);
      }
      profiles.delete(uid);
      sessionsByUser.delete(uid);
      checkInsByUser.delete(uid);
      promsByUser.delete(uid);
      deletedUserIds = [...deletedUserIds, uid];
      if (currentUserId === uid) currentUserId = null;
      return json({ deleted: true });
    }

    if (path === '/functions/v1/tts-synthesize' && method === 'POST') {
      const uid = requireBearerUserId();
      if (!uid) return json({ error: 'Unauthorized' }, 401);
      return json({
        audioContent: Buffer.from('mock-mp3').toString('base64'),
        contentType: 'audio/mpeg',
      });
    }

    // PostgREST endpoints (require Authorization: Bearer)
    if (path.startsWith('/rest/v1/')) {
      const authUid = requireBearerUserId();
      if (!authUid) return json({ message: 'Unauthorized' }, 401);

      const requestedUid = url.searchParams.get('user_id')?.replace(/^eq\./, '');
      const uid = requestedUid || authUid;
      if (uid !== authUid) return json([], method === 'GET' ? 200 : 403);

      const onConflict = url.searchParams.get('on_conflict');
      const keyField = onConflict?.includes('client_id')
        ? 'client_id'
        : onConflict?.includes('user_id')
          ? 'user_id'
          : 'client_id';

      if (path === '/rest/v1/user_profiles') {
        if (method === 'GET') {
          const row = profiles.get(uid) ?? null;
          return json(headers.accept?.includes('vnd.pgrst.object') ? row : row ? [row] : []);
        }
        if (method === 'POST' || method === 'PATCH') {
          const payload = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
          const row = Array.isArray(payload) ? payload[0] : payload;
          const merged = { ...(profiles.get(uid) ?? {}), ...(row as Record<string, unknown>), user_id: uid };
          profiles.set(uid, merged);
          return json(merged, 201);
        }
      }

      if (path === '/rest/v1/workout_sessions') {
        if (method === 'GET') return json(sessionsByUser.get(uid) ?? []);
        if (method === 'POST') {
          const raw = JSON.parse(req.postData() || '[]');
          const incoming = (Array.isArray(raw) ? raw : [raw]) as Array<Record<string, unknown>>;
          const next = upsertByKey(sessionsByUser.get(uid) ?? [], incoming, keyField);
          sessionsByUser.set(uid, next);
          return json(incoming, 201);
        }
      }

      if (path === '/rest/v1/daily_check_ins') {
        if (method === 'GET') return json(checkInsByUser.get(uid) ?? []);
        if (method === 'POST') {
          const raw = JSON.parse(req.postData() || '[]');
          const incoming = (Array.isArray(raw) ? raw : [raw]) as Array<Record<string, unknown>>;
          const next = upsertByKey(checkInsByUser.get(uid) ?? [], incoming, keyField);
          checkInsByUser.set(uid, next);
          return json(incoming, 201);
        }
      }

      if (path === '/rest/v1/prom_records') {
        if (method === 'GET') return json(promsByUser.get(uid) ?? []);
        if (method === 'POST') {
          const raw = JSON.parse(req.postData() || '[]');
          const incoming = (Array.isArray(raw) ? raw : [raw]) as Array<Record<string, unknown>>;
          const next = upsertByKey(promsByUser.get(uid) ?? [], incoming, keyField);
          promsByUser.set(uid, next);
          return json(incoming, 201);
        }
      }
    }

    return json({});
  });

  return { profiles, sessionsByUser, getDeletedUserIds: () => deletedUserIds };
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
