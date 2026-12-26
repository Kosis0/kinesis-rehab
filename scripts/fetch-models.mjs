#!/usr/bin/env node
/**
 * Checksum-verified local AI model manager for KINESIS v3.
 * Refuses to download unpinned models unless `--pin` is explicitly passed.
 *
 * Usage:
 *   node scripts/fetch-models.mjs --check
 *   node scripts/fetch-models.mjs --phase 3 --download
 *   node scripts/fetch-models.mjs --phase 3 --download --pin [--include-optional]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const modelsDir = join(rootDir, 'models');
const manifestPath = join(modelsDir, 'manifest.json');

const args = process.argv.slice(2);
const doDownload = args.includes('--download');
const doCheck = args.includes('--check') || !doDownload;
const doPin = args.includes('--pin');
const includeOptional = args.includes('--include-optional');
const force = args.includes('--force');
const phaseIdx = args.indexOf('--phase');
const targetPhase = phaseIdx !== -1 ? Number(args[phaseIdx + 1]) : null;
const idIdx = args.indexOf('--id');
const targetIds =
  idIdx !== -1 && args[idIdx + 1]
    ? new Set(args[idIdx + 1].split(',').map((s) => s.trim()).filter(Boolean))
    : null;

const HEX64 = /^[0-9a-f]{64}$/i;

function sha256File(filePath) {
  return new Promise((res, rej) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => res(hash.digest('hex')));
    stream.on('error', rej);
  });
}

function ensureExtracted(dest, filename) {
  if (!filename.endsWith('.tar.bz2')) return;
  const extractedDir = join(modelsDir, filename.slice(0, -'.tar.bz2'.length));
  if (force || !existsSync(extractedDir)) {
    execFileSync('tar', ['-xjf', dest, '-C', modelsDir], { stdio: 'inherit' });
    console.log(`[EXTRACTED] ${filename}`);
  }
}

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.models)) {
    throw new Error('Invalid models/manifest.json: expected `models` array.');
  }

  let updated = false;
  let errors = 0;

  const selected = manifest.models.filter((m) => {
    if (targetIds !== null) return targetIds.has(m.id);
    if (targetPhase !== null && m.phase !== targetPhase) return false;
    if (m.optional && !includeOptional && doDownload) return false;
    return true;
  });

  for (const model of selected) {
    const dest = join(modelsDir, model.filename);
    const pinned = typeof model.sha256 === 'string' && HEX64.test(model.sha256);

    if (doCheck && !doDownload) {
      if (!pinned) {
        if (!model.optional) {
          console.error(`[UNPINNED REQUIRED] ${model.id} (${model.filename}, ~${model.approxSizeMb} MB) — required model must have a pinned SHA-256`);
          errors++;
        } else {
          console.log(`[PENDING OPTIONAL] ${model.id} (${model.filename}, ~${model.approxSizeMb} MB) — SHA-256 awaiting pin`);
        }
        continue;
      }
      if (!existsSync(dest)) {
        if (!model.optional) {
          console.error(`[MISSING] ${model.id}: ${dest}`);
          errors++;
        } else {
          console.log(`[MISSING OPTIONAL] ${model.id}: ${dest}`);
        }
        continue;
      }
      const actual = await sha256File(dest);
      if (actual !== model.sha256.toLowerCase()) {
        console.error(`[CHECKSUM MISMATCH] ${model.id}: expected ${model.sha256}, got ${actual}`);
        errors++;
      } else {
        console.log(`[OK] ${model.id}: ${actual}`);
      }
      continue;
    }

    if (!pinned && !doPin) {
      console.error(`[REFUSED] ${model.id} has no pinned SHA-256. Pass --pin to fetch and record its digest.`);
      errors++;
      continue;
    }

    if (pinned && !force && existsSync(dest)) {
      const existing = await sha256File(dest);
      if (existing === model.sha256.toLowerCase()) {
        console.log(`[CACHED] ${model.id}: ${existing}`);
        ensureExtracted(dest, model.filename);
        continue;
      }
      console.warn(`[STALE] ${model.id}: checksum mismatch on disk, re-downloading...`);
    }

    console.log(`[FETCH] ${model.id} (~${model.approxSizeMb} MB) from ${model.url}`);
    const response = await fetch(model.url);
    if (!response.ok) {
      console.error(`[HTTP ${response.status}] Failed to fetch ${model.id}`);
      errors++;
      continue;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const digest = createHash('sha256').update(buffer).digest('hex');
    const tmpDest = `${dest}.tmp`;

    try {
      await writeFile(tmpDest, buffer);
      if (pinned && digest !== model.sha256.toLowerCase()) {
        await unlink(tmpDest).catch(() => {});
        console.error(`[CHECKSUM MISMATCH] ${model.id}: expected ${model.sha256}, got ${digest}`);
        errors++;
        continue;
      }
      await rename(tmpDest, dest);
      if (!pinned && doPin) {
        model.sha256 = digest;
        updated = true;
        console.log(`[PINNED] ${model.id}: ${digest}`);
      } else {
        console.log(`[VERIFIED] ${model.id}: ${digest}`);
      }
      ensureExtracted(dest, model.filename);
    } catch (err) {
      await unlink(tmpDest).catch(() => {});
      throw err;
    }
  }

  if (updated) {
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`Updated ${manifestPath}`);
  }

  if (errors > 0) {
    process.exitCode = 1;
  } else {
    console.log(`models check/fetch complete (${selected.length} entries inspected).`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
