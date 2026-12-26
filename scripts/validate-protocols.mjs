#!/usr/bin/env node
/**
 * Validates every declarative clinical exercise protocol JSON in `protocols/`
 * against `protocols/schema/protocol.schema.json` using AJV Draft-07.
 */
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const protocolsDir = resolve(__dirname, '..', 'protocols');
const schemaPath = join(protocolsDir, 'schema', 'protocol.schema.json');

async function main() {
  const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const validate = ajv.compile(schema);

  const entries = (await readdir(protocolsDir)).filter((f) => f.endsWith('.json')).sort();
  if (entries.length === 0) {
    throw new Error('No protocol JSON files found in protocols/.');
  }

  let failed = 0;
  const seenIds = new Set();

  for (const file of entries) {
    const fullPath = join(protocolsDir, file);
    const data = JSON.parse(await readFile(fullPath, 'utf8'));
    const ok = validate(data);

    if (!ok) {
      console.error(`[INVALID] ${file}:`, validate.errors);
      failed++;
      continue;
    }

    if (seenIds.has(data.id)) {
      console.error(`[DUPLICATE ID] ${file}: id "${data.id}" already defined.`);
      failed++;
      continue;
    }
    seenIds.add(data.id);

    if (data.id !== file.replace(/\.json$/, '')) {
      console.error(`[ID MISMATCH] ${file}: id "${data.id}" does not match filename.`);
      failed++;
      continue;
    }

    // Additional clinical FSM sanity checks beyond JSON Schema
    if (data.modality === 'full_body' || data.modality === 'balance' || data.modality === 'posture') {
      if (!data.primary_joint) {
        console.error(`[JOINT ERROR] ${file}: primary_joint is required for ${data.modality}.`);
        failed++;
        continue;
      }
      if (!(data.fsm.entry_deg > data.fsm.rest_max_deg)) {
        console.error(`[FSM ERROR] ${file}: entry_deg must be > rest_max_deg.`);
        failed++;
        continue;
      }
      if (!(data.fsm.target_deg > data.fsm.entry_deg)) {
        console.error(`[FSM ERROR] ${file}: target_deg must be > entry_deg.`);
        failed++;
        continue;
      }
      if (!(data.fsm.exit_deg < data.fsm.target_deg)) {
        console.error(`[FSM ERROR] ${file}: exit_deg must be < target_deg.`);
        failed++;
        continue;
      }
    }

    console.log(`[OK] ${file} (pack=${data.pack}, id=${data.id})`);
  }

  if (failed > 0) {
    console.error(`Protocol validation failed: ${failed} error(s).`);
    process.exit(1);
  }

  console.log(`All ${entries.length} clinical protocols passed schema validation.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
