#!/usr/bin/env node
// Last step of desk-check. Exits 0 only when the template's own check wrote
// an accepted verdict, so a green check run always means "accepted".
//   node base/tools/desk-check/final.mjs --out scratch --stage district
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { safeText } from './lib/common.mjs';

const { values } = parseArgs({ options: { out: { type: 'string' }, stage: { type: 'string' } } });
let verdict = null;
try {
  verdict = JSON.parse(readFileSync(join(values.out ?? '.', 'verdict.json'), 'utf8'));
} catch {
  verdict = null;
}
if (!verdict || verdict.accepted !== true || verdict.stage !== values.stage) {
  console.log(`REJECTED: ${safeText(verdict?.reason ?? 'no accepted verdict was written')}`);
  process.exit(1);
}
console.log(`ACCEPTED: ${safeText(verdict.item_id)}`);
