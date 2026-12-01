// The project's own check, called by tools/desk-check/local.mjs.
// CI calls district.mjs directly with the same functions.
// Copies and duplicate station names are compared with the districts/ folder
// and specs are read from desk/items/ of the checkout it runs in, leaving out
// the slot being checked.
import { join, basename } from 'node:path';
import { checkDistrict, loadSpec, loadExisting, publicationSpec, statsSummary } from './district.mjs';

export async function runTemplateCheck({ text, itemId, path, root, published = false }) {
  const specsDir = join(root, 'desk', 'items');
  let spec;
  try {
    spec = loadSpec(specsDir, itemId);
    if (published) spec = publicationSpec(spec, text, itemId, root);
  } catch (e) {
    return { stage: 'district', accepted: false, item_id: itemId, reason: e.message };
  }
  let existing;
  try {
    existing = loadExisting(join(root, 'districts'), specsDir, { skipName: basename(path) });
  } catch (error) {
    return { stage: 'district', accepted: false, item_id: itemId, reason: error.message };
  }
  const r = checkDistrict(text, { expectedId: itemId, spec, existing });
  for (const e of r.errors.slice(0, 20)) console.log(`  - ${e}`);
  if (r.stats) {
    console.log(`  stats: ${r.stats.stations} stations, ${r.stats.segments} segments, ${r.stats.lines} lines, ${r.stats.transfers} transfers, ${r.stats.portals} portals (${r.stats.steps} steps)`);
  }
  return {
    stage: 'district',
    accepted: r.ok,
    item_id: itemId,
    reason: r.errors[0],
    summary: statsSummary(itemId, r.stats),
  };
}
