// Supabase Edge Function (Deno): Live Cloud Neural TTS proxy for Google Cloud Text-to-Speech v1
// Accepts POST JSON { text: string, voice?: string, speakingRate?: number }
// Returns audio/mpeg (MP3) with CORS and 24-hour cache headers.

const GOOGLE_TTS_URL = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const DEFAULT_VOICE = 'en-US-Chirp3-HD-Aoede';
const DEFAULT_SPEAKING_RATE = 0.96;
const MIN_TEXT_LEN = 1;
const MAX_TEXT_LEN = 400;
const MIN_SPEAKING_RATE = 0.5;
const MAX_SPEAKING_RATE = 2.0;

const ALLOWED_VOICES = new Set<string>([
  'en-US-Chirp3-HD-Aoede',
  'en-US-Chirp3-HD-Leda',
  'en-US-Chirp3-HD-Orus',
  'en-US-Chirp3-HD-Puck',
]);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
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

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);
  }

  const apiKey = Deno.env.get('GOOGLE_TTS_API_KEY')?.trim();
  if (!apiKey) {
    return jsonResponse({ error: 'TTS_NOT_CONFIGURED' }, 503);
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'INVALID_JSON' }, 400);
  }

  if (!payload || typeof payload !== 'object') {
    return jsonResponse({ error: 'INVALID_PAYLOAD' }, 400);
  }

  const record = payload as {
    text?: unknown;
    voice?: unknown;
    speakingRate?: unknown;
  };

  if (typeof record.text !== 'string') {
    return jsonResponse({ error: 'INVALID_TEXT' }, 400);
  }

  const text = record.text.trim();
  if (text.length < MIN_TEXT_LEN || text.length > MAX_TEXT_LEN) {
    return jsonResponse(
      { error: 'TEXT_OUT_OF_RANGE', min: MIN_TEXT_LEN, max: MAX_TEXT_LEN },
      400,
    );
  }

  let voice = DEFAULT_VOICE;
  if (record.voice !== undefined && record.voice !== '') {
    if (typeof record.voice !== 'string' || !ALLOWED_VOICES.has(record.voice)) {
      return jsonResponse({ error: 'INVALID_VOICE' }, 400);
    }
    voice = record.voice;
  }

  let speakingRate = DEFAULT_SPEAKING_RATE;
  if (record.speakingRate !== undefined) {
    if (typeof record.speakingRate !== 'number' || !Number.isFinite(record.speakingRate)) {
      return jsonResponse({ error: 'INVALID_SPEAKING_RATE' }, 400);
    }
    speakingRate = clamp(record.speakingRate, MIN_SPEAKING_RATE, MAX_SPEAKING_RATE);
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
    });
  } catch {
    return jsonResponse({ error: 'TTS_UPSTREAM_UNREACHABLE' }, 502);
  }

  if (!upstream.ok) {
    return jsonResponse(
      { error: 'TTS_UPSTREAM_ERROR', status: upstream.status },
      502,
    );
  }

  let upstreamData: { audioContent?: unknown };
  try {
    upstreamData = (await upstream.json()) as { audioContent?: unknown };
  } catch {
    return jsonResponse({ error: 'TTS_UPSTREAM_INVALID_RESPONSE' }, 502);
  }

  if (typeof upstreamData.audioContent !== 'string' || upstreamData.audioContent.length === 0) {
    return jsonResponse({ error: 'TTS_EMPTY_AUDIO' }, 502);
  }

  let mp3Bytes: Uint8Array;
  try {
    mp3Bytes = decodeBase64ToBytes(upstreamData.audioContent);
  } catch {
    return jsonResponse({ error: 'TTS_DECODE_FAILED' }, 502);
  }

  return new Response(mp3Bytes, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'public, max-age=86400',
    },
  });
});
