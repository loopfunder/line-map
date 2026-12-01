#!/usr/bin/env node
import { credit, addedCredit } from './history.mjs';
import { loadProject } from '../desk-check/lib/common.mjs';
// Builds districts/index.json from the district files, base item specs, and
// git history. The file is never committed: .github/workflows/main.yml builds
// it when the site is deployed, and you build it locally to preview.
//   node tools/registry/build-districts-index.mjs           write districts/index.json
//   node tools/registry/build-districts-index.mjs --check   exit 1 if it would change
//
// Author: the GitHub handle of whoever added the file, taken from the commit
// that added it (git log --diff-filter=A). A district can be removed by the desk
// and added again later, so the credit comes from the most recent addition:
// the file as it exists now.
//
// A builder without a GitHub account: the desk's GitHub App opens the pull
// request and squash-merges it with the message "Builder: ~name". Only when
// the adding commit was authored by that App (its noreply e-mail) and its
// message has that exact line is the author "~name". The same line in anyone
// else's commit is ignored.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDistrict, loadSpec, publicationSpec } from '../desk-check/district.mjs';
import { writeThumbs } from '../make-thumbs.mjs';
import { GRID_SIZE } from '../desk-check/lib/geometry.mjs';
import { CITY_WIDTH, CITY_HEIGHT } from '../desk-check/make-items.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export { handleFrom, parseLog } from './history.mjs';
export function authorFrom(record) {
  return credit(record, loadProject(join(ROOT, 'desk/project.json')).desk_bot_id);
}

export function loadCitySlots(specsDir) {
  const slots = [];
  let files = [];
  try {
    files = readdirSync(specsDir).filter((f) => /^d[0-9]{3}\.json$/.test(f)).sort();
  } catch {
    return slots;
  }
  for (const f of files) {
    try {
      const item = JSON.parse(readFileSync(join(specsDir, f), 'utf8'));
      if (item?.item_id && item?.spec) {
        slots.push({
          id: item.item_id,
          title: item.title,
          points: item.points,
          detail: item.detail,
          grid_x: item.spec.grid_x,
          grid_y: item.spec.grid_y,
          portals: item.spec.portals,
        });
      }
    } catch {
      // ignore malformed item file
    }
  }
  return slots;
}

// entries: [{ file: 'd001.json', text, spec, email, name, message }] -> { index, skipped }
export function buildDistrictsIndex(entries, { slots = [] } = {}) {
  const districts = [];
  const skipped = [];
  for (const e of [...entries].sort((a, b) => a.file.localeCompare(b.file))) {
    const id = e.file.replace(/\.json$/, '');
    try {
      if (!e.spec) {
        skipped.push({ file: e.file, reason: 'missing item spec' });
        continue;
      }
      const r = checkDistrict(e.text, { expectedId: id, spec: e.spec });
      if (!r.ok || !r.stats) {
        skipped.push({ file: e.file, reason: r.errors[0] ?? 'invalid district' });
        continue;
      }
      const parsed = JSON.parse(e.text);
      districts.push({
        id,
        title: parsed.title,
        author_note: parsed.author_note ?? '',
        author: authorFrom(e) ?? 'unknown',
        grid_x: e.spec.grid_x,
        grid_y: e.spec.grid_y,
        grid_size: e.spec.grid_size,
        portals: e.spec.portals,
        stations: parsed.stations,
        segments: parsed.segments,
        stats: {
          stations: r.stats.stations,
          segments: r.stats.segments,
          lines: r.stats.lines,
          transfers: r.stats.transfers,
          portals: r.stats.portals,
        },
      });
    } catch (err) {
      skipped.push({ file: e.file, reason: err?.message ?? 'failed to process district' });
    }
  }
  return {
    index: {
      version: 1,
      generated_by: 'tools/registry/build-districts-index.mjs',
      city: {
        width: CITY_WIDTH,
        height: CITY_HEIGHT,
        grid_size: GRID_SIZE,
        slots,
      },
      districts,
    },
    skipped,
  };
}

export function serialize(index) {
  return `${JSON.stringify(index, null, 2)}\n`;
}

export function addedBy(file, cwd = ROOT) {
  return addedCredit("districts/" + file, cwd);
}

export function main() {
  const dir = join(ROOT, 'districts');
  const specsDir = join(ROOT, 'desk', 'items');
  const files = readdirSync(dir).filter((f) => /^d[0-9]{3}\.json$/.test(f)).sort();
  const entries = files.map((file) => {
    const id = file.replace(/\.json$/, '');
    let spec = null;
    try {
      spec = loadSpec(specsDir, id);
    } catch {}
    const text = readFileSync(join(dir, file), 'utf8');
    return { file, text, spec: spec && publicationSpec(spec, text, id, ROOT), ...addedBy(file) };
  });
  const slots = loadCitySlots(specsDir);
  const { index, skipped } = buildDistrictsIndex(entries, { slots });
  for (const s of skipped) console.log(`skipped ${s.file}: ${s.reason}`);
  const next = serialize(index);
  const target = join(dir, 'index.json');
  let prev = '';
  try {
    prev = readFileSync(target, 'utf8');
  } catch {}
  if (process.argv.includes('--check')) {
    if (prev !== next) {
      console.log('districts/index.json is out of date');
      process.exit(1);
    }
    return;
  }
  if (skipped.length) throw new Error("could not publish every checked district");
  writeThumbs(index, join(ROOT, 'thumbs'));
  if (prev !== next) writeFileSync(target, next);
  console.log(`districts/index.json: ${index.districts.length} districts${prev === next ? ' (unchanged)' : ''}`);
}
