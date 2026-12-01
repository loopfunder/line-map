// The desk files in this repository must load into the desk server as-is:
// same field names and limits as the server's work_items table, valid words.json,
// well-formed district specs, and 100% seam-consistent border portals across the city grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject, matchSlot, isSafePath, ITEM_ID_RE } from '../lib/common.mjs';
import { buildAllItems } from '../make-items.mjs';
import { validateSpec } from '../district.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ITEM_KEYS = ['item_id', 'title', 'brief', 'acceptance', 'slot_path', 'check_kind', 'points', 'depends_on', 'spec', 'detail'].sort();

const project = loadProject(join(ROOT, 'desk', 'project.json'));
const words = JSON.parse(readFileSync(join(ROOT, 'desk', 'words.json'), 'utf8'));
const itemsDir = join(ROOT, 'desk', 'items');
const items = readdirSync(itemsDir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => ({ file: f, item: JSON.parse(readFileSync(join(itemsDir, f), 'utf8')) }));

test('project.json is valid and protects the checker and generated district index', () => {
  assert.equal(project.slug, 'line-map');
  for (const p of ['tools/**', '.github/**', 'desk/**', 'package.json', 'districts/index.json', 'LICENSE-DISTRICTS']) {
    assert.ok(project.protected.includes(p), p);
  }
});

test('desk/words.json matches the required schema and character limits', () => {
  const expectedKeys = ['slug', 'title', 'summary', 'item_one', 'item_many', 'built_one', 'built_many', 'whole_name', 'site_label'].sort();
  assert.deepEqual(Object.keys(words).sort(), expectedKeys);
  assert.equal(words.slug, 'line-map');
  for (const k of ['title', 'item_one', 'item_many', 'built_one', 'built_many', 'whole_name']) {
    assert.match(words[k], /^[A-Za-z0-9 -]{1,30}$/, k);
  }
  assert.match(words.site_label, /^[A-Za-z0-9 -]{1,40}$/, 'site_label');
  assert.ok(typeof words.summary === 'string' && words.summary.length >= 20 && words.summary.length <= 300);
});

test('generator reproduces every published commission and each summary describes a different district', () => {
  assert.deepEqual(buildAllItems(), items.map(({ item }) => item));
  assert.equal(new Set(items.map(({ item }) => item.detail.summary)).size, items.length);
});

test('there are all 33 item files (d001 to d033)', () => {
  assert.equal(items.length, 33);
  for (let n = 1; n <= 33; n++) {
    const id = `d${String(n).padStart(3, '0')}`;
    assert.ok(items.some((i) => i.file === `${id}.json`), `missing ${id}.json`);
  }
});

for (const { file, item } of items) {
  test(`item ${file} matches the desk server's fields, limits and spec`, () => {
    assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS);
    assert.match(item.item_id, ITEM_ID_RE);
    assert.equal(`${item.item_id}.json`, file);
    assert.ok(typeof item.title === 'string' && item.title.length >= 1 && item.title.length <= 120);
    assert.ok(typeof item.brief === 'string' && item.brief.length >= 1 && item.brief.length <= 12000);
    assert.ok(typeof item.acceptance === 'string' && item.acceptance.length >= 1 && item.acceptance.length <= 8000);
    assert.equal(isSafePath(item.slot_path), null);
    assert.ok(!item.slot_path.includes('\\'));
    const slot = matchSlot(project, item.slot_path);
    assert.ok(slot, `slot_path ${item.slot_path} is not inside a slot`);
    assert.equal(slot.itemId, item.item_id, 'the item id must be the one derived from its slot path');
    assert.ok(['auto', 'creator'].includes(item.check_kind));
    assert.ok(Number.isInteger(item.points) && item.points >= 1 && item.points <= 200);
    assert.ok(Array.isArray(item.depends_on));
    for (const dep of item.depends_on) {
      assert.ok(items.some((o) => o.item.item_id === dep), `unknown dependency ${dep}`);
      assert.notEqual(dep, item.item_id);
    }
    const { detail } = item;
    assert.deepEqual(Object.keys(detail).sort(), ['effort', 'needs', 'preview', 'summary', 'tier']);
    assert.ok(['starter', 'standard', 'showcase'].includes(detail.tier));
    assert.ok(detail.summary.length >= 20 && detail.summary.length <= 600);
    assert.equal(detail.preview, `thumbs/slot-${item.item_id}.svg`);
    assert.deepEqual(Object.keys(detail.effort).sort(), ['minutes', 'model', 'why']);
    assert.ok(Number.isInteger(detail.effort.minutes) && detail.effort.minutes >= 1 && detail.effort.minutes <= 600);
    assert.ok(['light', 'standard', 'heavy'].includes(detail.effort.model));
    assert.ok(detail.effort.why.length >= 1 && detail.effort.why.length <= 200);
    assert.ok(Array.isArray(detail.needs) && detail.needs.length >= 1 && detail.needs.length <= 8);
    for (const line of detail.needs) assert.ok(line.length >= 1 && line.length <= 120 && !/[\r\n]/.test(line));
    assert.equal(validateSpec(item.spec), null, `invalid spec in ${file}`);
  });
}

test('tier specs for d004 to d033 match the three-tier schedule (10 at each tier)', () => {
  const byId = new Map(items.map((i) => [i.item.item_id, i.item]));
  const tiers = [
    [4, 13, 'starter', 1, 7, 10, 16, 1],
    [14, 23, 'standard', 3, 8, 14, 22, 2],
    [24, 33, 'showcase', 6, 9, 18, 28, 3],
  ];
  for (const [start, end, tier, points, minSt, maxSt, maxSeg, minTr] of tiers) {
    for (let n = start; n <= end; n++) {
      const id = `d${String(n).padStart(3, '0')}`;
      const item = byId.get(id);
      assert.ok(item, `missing ${id}`);
      assert.equal(item.detail.tier, tier, id);
      assert.equal(item.points, points, id);
      assert.equal(item.check_kind, 'auto', id);
      assert.deepEqual(item.depends_on, [], id);
      assert.equal(item.slot_path, `districts/${id}.json`, id);
      assert.equal(item.spec.min_stations, minSt, id);
      assert.equal(item.spec.max_stations, maxSt, id);
      assert.equal(item.spec.max_segments, maxSeg, id);
      assert.equal(item.spec.min_transfers, minTr, id);
      assert.ok(item.brief.includes(`node tools/desk-check/local.mjs districts/${id}.json`), `${id}: brief includes exact check command`);
      assert.ok(item.brief.includes('docs/FORMAT.md'), `${id}: brief points to docs/FORMAT.md`);
      assert.ok(item.acceptance.includes('ACCEPTED'), `${id}: acceptance mentions ACCEPTED`);
    }
  }
});

test('every border portal matches its adjacent city district on the opposite side with exact pos and line', () => {
  const byCell = new Map();
  for (const { item } of items) {
    const key = `${item.spec.grid_x},${item.spec.grid_y}`;
    assert.ok(!byCell.has(key), `duplicate city cell ${key}`);
    byCell.set(key, item);
  }
  const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' };
  const delta = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };

  for (const { item } of items) {
    for (const p of item.spec.portals) {
      const [dx, dy] = delta[p.side];
      const neighbor = byCell.get(`${item.spec.grid_x + dx},${item.spec.grid_y + dy}`);
      assert.ok(neighbor, `${item.item_id} portal ${p.id} (${p.side}@${p.pos}) points outside the 33-district city`);
      const match = neighbor.spec.portals.find((q) => q.side === opposite[p.side] && q.pos === p.pos && q.line === p.line);
      assert.ok(match, `${item.item_id} portal ${p.id} (${p.side}@${p.pos}, ${p.line}) has no matching portal on ${neighbor.item_id}`);
    }
  }
});

test('slot paths are unique', () => {
  const paths = items.map((i) => i.item.slot_path);
  assert.equal(new Set(paths).size, paths.length);
});
