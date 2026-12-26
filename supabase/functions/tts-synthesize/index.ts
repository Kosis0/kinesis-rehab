// Supabase Edge Function (Deno): Authenticated Cloud Neural TTS proxy for Google Cloud Text-to-Speech v1
// Requires a valid signed-in Supabase user JWT, enforces per-user daily character quota,
// restricts CORS to an explicit origin allowlist, caps body size, and returns audio/mpeg (MP3).

import { createClient } from 'jsr:@supabase/supabase-js@2';

const GOOGLE_TTS_URL = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const DEFAULT_VOICE = 'en-US-Chirp3-HD-Aoede';
const DEFAULT_SPEAKING_RATE = 0.96;
const MIN_TEXT_LEN = 1;
const MAX_TEXT_LEN = 400;
const MAX_BODY_BYTES = 16 * 1024;
const DAILY_CHAR_QUOTA = 25_000;
const UPSTREAM_TIMEOUT_MS = 8_000;
const MIN_SPEAKING_RATE = 0.5;
const MAX_SPEAKING_RATE = 2.0;

const ALLOWED_VOICES = new Set<string>([
  'en-US-Chirp3-HD-Aoede',
  'en-US-Chirp3-HD-Leda',
  'en-US-Chirp3-HD-Orus',
  'en-US-Chirp3-HD-Puck',
]);

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:1420',
  'http://127.0.0.1:1420',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
];

function getAllowedOrigins(): Set<string> {
  const raw = Deno.env.get('ALLOWED_TTS_ORIGINS')?.trim();
  const list = raw
    ? raw
        .split(',')
        .map((o) => o.trim().replace(/\/+$/, ''))
        .filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  return new Set(list);
}

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin')?.trim().replace(/\/+$/, '');
  const allowed = getAllowedOrigins();
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    Vary: 'Origin',
  };
  if (origin && allowed.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  const contentLength = req.headers.get('content-length');
  if (contentLength) {
    const parsed = Number.parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
  }
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('PAYLOAD_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

Deno.serve(async (req: Request): Promise<Response> => {
  const corsHeaders = buildCorsHeaders(req);
  const reqOrigin = req.headers.get('origin')?.trim().replace(/\/+$/, '');
  if (reqOrigin && !corsHeaders['Access-Control-Allow-Origin']) {
    return jsonResponse({ error: 'ORIGIN_NOT_ALLOWED' }, 403, corsHeaders);
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405, corsHeaders);
  }

  const authHeader = req.headers.get('authorization')?.trim() ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return jsonResponse({ error: 'UNAUTHORIZED' }, 401, corsHeaders);
  }
  const jwt = authHeader.slice(7).trim();
  if (!jwt) {
    return jsonResponse({ error: 'UNAUTHORIZED' }, 401, corsHeaders);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim();
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim();
  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: 'AUTH_NOT_CONFIGURED' }, 503, corsHeaders);
  }

  const sb = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authError } = await sb.auth.getUser(jwt);
  if (authError || !userData?.user) {
    return jsonResponse({ error: 'UNAUTHORIZED' }, 401, corsHeaders);
  }

  const apiKey = Deno.env.get('GOOGLE_TTS_API_KEY')?.trim();
  if (!apiKey) {
    return jsonResponse({ error: 'TTS_NOT_CONFIGURED' }, 503, corsHeaders);
  }

  let rawBody: string;
  try {
    rawBody = await readBodyWithLimit(req, MAX_BODY_BYTES);
  } catch (err) {
    const tooLarge = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE';
    return jsonResponse({ error: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_BODY' }, tooLarge ? 413 : 400, corsHeaders);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'INVALID_JSON' }, 400, corsHeaders);
  }

  if (!payload || typeof payload !== 'object') {
    return jsonResponse({ error: 'INVALID_PAYLOAD' }, 400, corsHeaders);
  }

  const record = payload as {
    text?: unknown;
    voice?: unknown;
    speakingRate?: unknown;
  };

  if (typeof record.text !== 'string') {
    return jsonResponse({ error: 'INVALID_TEXT' }, 400, corsHeaders);
  }

  const text = record.text.trim();
  if (text.length < MIN_TEXT_LEN || text.length > MAX_TEXT_LEN) {
    return jsonResponse(
      { error: 'TEXT_OUT_OF_RANGE', min: MIN_TEXT_LEN, max: MAX_TEXT_LEN },
      400,
      corsHeaders,
    );
  }

  let voice = DEFAULT_VOICE;
  if (record.voice !== undefined && record.voice !== '') {
    if (typeof record.voice !== 'string' || !ALLOWED_VOICES.has(record.voice)) {
      return jsonResponse({ error: 'INVALID_VOICE' }, 400, corsHeaders);
    }
    voice = record.voice;
  }

  let speakingRate = DEFAULT_SPEAKING_RATE;
  if (record.speakingRate !== undefined) {
    if (typeof record.speakingRate !== 'number' || !Number.isFinite(record.speakingRate)) {
      return jsonResponse({ error: 'INVALID_SPEAKING_RATE' }, 400, corsHeaders);
    }
    speakingRate = clamp(record.speakingRate, MIN_SPEAKING_RATE, MAX_SPEAKING_RATE);
  }

  const { data: allowedQuota, error: quotaError } = await sb.rpc('consume_tts_quota', {
    p_chars: text.length,
    p_daily_limit: DAILY_CHAR_QUOTA,
  });
  if (quotaError) {
    console.error('consume_tts_quota error:', quotaError.message);
    return jsonResponse({ error: 'QUOTA_CHECK_FAILED' }, 503, corsHeaders);
  }
  if (allowedQuota !== true) {
    return jsonResponse({ error: 'QUOTA_EXCEEDED' }, 429, corsHeaders);
  }

  let upstream: Response;
  try {
    upstream = await fetch(GOOGLE_TTS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Goog-Api-Key': apiKey,
      },
      body: JSON.stringify({
        input: { text },
        voice: {
          languageCode: 'en-US',
          name: voice,
        },
        audioConfig: {
          audioEncoding: 'MP3',
          speakingRate,
        },
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return jsonResponse({ error: 'TTS_UPSTREAM_UNREACHABLE' }, 502, corsHeaders);
  }

  if (!upstream.ok) {
    console.error('Google TTS upstream error:', upstream.status);
    return jsonResponse({ error: 'TTS_UPSTREAM_ERROR' }, 502, corsHeaders);
  }

  let upstreamData: { audioContent?: unknown };
  try {
    upstreamData = (await upstream.json()) as { audioContent?: unknown };
  } catch {
    return jsonResponse({ error: 'TTS_UPSTREAM_INVALID_RESPONSE' }, 502, corsHeaders);
  }

  if (typeof upstreamData.audioContent !== 'string' || upstreamData.audioContent.length === 0) {
    return jsonResponse({ error: 'TTS_EMPTY_AUDIO' }, 502, corsHeaders);
  }

  let mp3Bytes: Uint8Array;
  try {
    mp3Bytes = decodeBase64ToBytes(upstreamData.audioContent);
  } catch {
    return jsonResponse({ error: 'TTS_DECODE_FAILED' }, 502, corsHeaders);
  }

  return new Response(mp3Bytes, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'private, no-store',
    },
  });
});
