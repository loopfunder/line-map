import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCitySlots } from '../tools/registry/registry-format.mjs';
import { sampleDistricts } from '../src/samples.js';

test('a station plate survives filling and reopening the slot at its permanent preview URL', async t => {
  const tool = new URL('../tools/make-thumbs.mjs', import.meta.url);
  assert.ok(existsSync(tool), 'the publication path needs an offline thumbnail renderer');
  const { writeThumbs } = await import(tool);
  const dir = mkdtempSync(join(tmpdir(), 'line-plates-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const district = sampleDistricts[0];
  const slot = { ...district, detail: { tier: 'showcase' } };
  const index = { districts: [], city: { slots: [slot] } };
  const preview = join(dir, 'slot-d001.svg');
  writeThumbs(index, dir);
  const sketch = readFileSync(preview, 'utf8');
  assert.match(sketch, /showcase/i);
  assert.match(sketch, /stroke-dasharray/);
  index.districts.push(district);
  writeThumbs(index, dir);
  const built = readFileSync(join(dir, 'd001.svg'), 'utf8');
  assert.equal(readFileSync(preview, 'utf8'), built);
  assert.equal((built.match(/data-station=/g) || []).length, district.stations.length);
  assert.equal((built.match(/data-route=/g) || []).length, district.segments.length);
  assert.ok(Buffer.byteLength(built) < 20000);
  index.districts.pop();
  writeThumbs(index, dir);
  assert.equal(readFileSync(preview, 'utf8'), sketch);
  assert.ok(!existsSync(join(dir, 'd001.svg')));
});

test('published city slots include their complete illustrated brief', () => {
  const [slot] = loadCitySlots(new URL('../desk/items/', import.meta.url).pathname);
  assert.ok(slot.detail?.summary);
  assert.equal(slot.detail.preview, 'thumbs/slot-d001.svg');
});
