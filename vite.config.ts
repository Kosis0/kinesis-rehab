import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const MODELS_DIR = resolve(__dirname, 'models');
const DIST_MODELS_DIR = resolve(__dirname, 'dist', 'models');

const GOOGLE_TTS_URL = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const TTS_DEFAULT_VOICE = 'en-US-Chirp3-HD-Aoede';
const TTS_DEFAULT_SPEAKING_RATE = 0.96;
const TTS_MAX_TEXT_LEN = 400;
const TTS_MAX_BODY_BYTES = 16 * 1024;
const TTS_ALLOWED_VOICES = new Set<string>([
  'en-US-Chirp3-HD-Aoede',
  'en-US-Chirp3-HD-Leda',
  'en-US-Chirp3-HD-Orus',
  'en-US-Chirp3-HD-Puck',
]);

const MIME_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.task': 'application/octet-stream',
};

const WRAPPER_TARGETS = new Set([
  'vision_wasm_internal.mjs',
  'vision_wasm_nosimd_internal.mjs',
]);

function isBrowserVisionAsset(filename: string): boolean {
  if (filename === 'manifest.json') return true;
  if (filename.endsWith('.task')) return true;
  if (filename.startsWith('vision_wasm_') && (filename.endsWith('.wasm') || filename.endsWith('.js'))) {
    return true;
  }
  return false;
}

function wrapEmscriptenAsEsm(rawJs: string): string {
  // MediaPipe's Emscripten loader declares `var ModuleFactory = (() => { ... })();`
  // with UMD footer only, and relies on sloppy-mode Annex B block-function hoisting
  // for `if (typeof custom_dbg === "undefined") { function custom_dbg(...) {} }`.
  // Pre-declaring `custom_dbg` and exporting `ModuleFactory` lets strict ES module
  // Web Workers load it from `'self'` with zero `importScripts`, zero `unsafe-eval`,
  // and zero `blob:` script execution under KINESIS's zero-network CSP.
  return `function custom_dbg(...args) { console.warn(...args); }\n${rawJs}\nexport default ModuleFactory;\n`;
}

function createModelsMiddleware() {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const rawUrl = req.url?.split('?')[0] ?? '';
    if (!rawUrl.startsWith('/models/')) {
      next();
      return;
    }

    const rel = decodeURIComponent(rawUrl.slice('/models/'.length));
    if (!rel || rel.includes('/') || rel.includes('\\') || rel.includes('..')) {
      res.statusCode = 400;
      res.end('Invalid model asset path');
      return;
    }

    if (WRAPPER_TARGETS.has(rel)) {
      const sourceJs = join(MODELS_DIR, rel.replace(/\.mjs$/, '.js'));
      if (!existsSync(sourceJs)) {
        res.statusCode = 404;
        res.end(`Missing MediaPipe loader: ${rel}`);
        return;
      }
      const wrapped = wrapEmscriptenAsEsm(readFileSync(sourceJs, 'utf8'));
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(wrapped);
      return;
    }

    if (!isBrowserVisionAsset(rel)) {
      res.statusCode = 404;
      res.end('Not a browser vision model asset');
      return;
    }

    const fullPath = join(MODELS_DIR, rel);
    if (!existsSync(fullPath)) {
      res.statusCode = 404;
      res.end(`Model asset not fetched yet: ${rel}. Run: node scripts/fetch-models.mjs --phase 3 --download`);
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[extname(rel)] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    createReadStream(fullPath).pipe(res);
  };
}

function kinesisLocalModelsPlugin(): Plugin {
  return {
    name: 'kinesis-local-models',
    configureServer(server) {
      server.middlewares.use(createModelsMiddleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(createModelsMiddleware());
    },
    closeBundle() {
      if (!existsSync(MODELS_DIR)) return;
      mkdirSync(DIST_MODELS_DIR, { recursive: true });
      for (const entry of readdirSync(MODELS_DIR)) {
        if (!isBrowserVisionAsset(entry)) continue;
        const src = join(MODELS_DIR, entry);
        const dest = join(DIST_MODELS_DIR, entry);
        const buf = readFileSync(src);
        writeFileSync(dest, buf);
        if (entry.startsWith('vision_wasm_') && entry.endsWith('.js')) {
          const mjsDest = join(DIST_MODELS_DIR, entry.replace(/\.js$/, '.mjs'));
          writeFileSync(mjsDest, wrapEmscriptenAsEsm(buf.toString('utf8')), 'utf8');
        }
      }
    },
  };
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        rejectBody(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      resolveBody(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      rejectBody(err);
    });
  });
}

function isLoopbackHost(rawHost: string | undefined): boolean {
  if (!rawHost) return false;
  const host = rawHost.trim().toLowerCase().split(':')[0] ?? '';
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function isLoopbackOrigin(rawOrigin: string | undefined): boolean {
  if (!rawOrigin) return true;
  try {
    const parsed = new URL(rawOrigin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function createTtsDevProxyMiddleware(mode: string, rootDir: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const rawUrl = req.url?.split('?')[0] ?? '';
    if (rawUrl !== '/api/tts') {
      next();
      return;
    }

    if (!isLoopbackHost(req.headers.host) || !isLoopbackOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'ORIGIN_NOT_ALLOWED' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'content-type');
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }

    void (async () => {
      const env = loadEnv(mode, rootDir, '');
      const apiKey = (env.GOOGLE_TTS_API_KEY || process.env.GOOGLE_TTS_API_KEY || '').trim();
      if (!apiKey) {
        sendJson(res, 503, { error: 'TTS_NOT_CONFIGURED' });
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readRequestBody(req, TTS_MAX_BODY_BYTES);
      } catch (err) {
        const msg = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE'
          ? 'PAYLOAD_TOO_LARGE'
          : 'READ_FAILED';
        sendJson(res, msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: msg });
        return;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, { error: 'INVALID_JSON' });
        return;
      }

      if (!payload || typeof payload !== 'object') {
        sendJson(res, 400, { error: 'INVALID_PAYLOAD' });
        return;
      }

      const record = payload as {
        text?: unknown;
        voice?: unknown;
        speakingRate?: unknown;
      };

      if (typeof record.text !== 'string') {
        sendJson(res, 400, { error: 'INVALID_TEXT' });
        return;
      }

      const text = record.text.trim();
      if (text.length < 1 || text.length > TTS_MAX_TEXT_LEN) {
        sendJson(res, 400, { error: 'TEXT_OUT_OF_RANGE', min: 1, max: TTS_MAX_TEXT_LEN });
        return;
      }

      let voice = TTS_DEFAULT_VOICE;
      if (record.voice !== undefined && record.voice !== '') {
        if (typeof record.voice !== 'string' || !TTS_ALLOWED_VOICES.has(record.voice)) {
          sendJson(res, 400, { error: 'INVALID_VOICE' });
          return;
        }
        voice = record.voice;
      }

      let speakingRate = TTS_DEFAULT_SPEAKING_RATE;
      if (record.speakingRate !== undefined) {
        if (typeof record.speakingRate !== 'number' || !Number.isFinite(record.speakingRate)) {
          sendJson(res, 400, { error: 'INVALID_SPEAKING_RATE' });
          return;
        }
        speakingRate = Math.min(2.0, Math.max(0.5, record.speakingRate));
      }

      try {
        const upstream = await fetch(GOOGLE_TTS_URL, {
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
          signal: AbortSignal.timeout(8000),
        });

        if (!upstream.ok) {
          sendJson(res, 502, { error: 'TTS_UPSTREAM_ERROR' });
          return;
        }

        const data = (await upstream.json()) as { audioContent?: unknown };
        if (typeof data.audioContent !== 'string' || data.audioContent.length === 0) {
          sendJson(res, 502, { error: 'TTS_EMPTY_AUDIO' });
          return;
        }

        const mp3Buffer = Buffer.from(data.audioContent, 'base64');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'private, no-store');
        res.end(mp3Buffer);
      } catch {
        sendJson(res, 502, { error: 'TTS_UPSTREAM_UNREACHABLE' });
      }
    })();
  };
}

function kinesisTtsDevProxyPlugin(): Plugin {
  return {
    name: 'kinesis-tts-dev-proxy',
    configureServer(server) {
      server.middlewares.use(createTtsDevProxyMiddleware(server.config.mode, server.config.root));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), kinesisLocalModelsPlugin(), kinesisTtsDevProxyPlugin()],
  clearScreen: false,
  server: {
    host: process.env.VITE_LAN_HOST === '1' ? true : '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/target/**', '**/src-tauri/**', '**/crates/**'],
    },
    fs: {
      allow: [__dirname],
    },
  },
  preview: {
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  },
  optimizeDeps: {
    include: ['@mediapipe/tasks-vision'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (id.includes('/node_modules/@supabase/')) {
            return 'supabase-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
