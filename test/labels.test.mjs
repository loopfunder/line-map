// Station names on the city map: computed boxes for the current built network
// must never overlap, and interchanges and termini must always be named.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { placeStationLabels, stationRoles, districtTag, abbreviate, LABEL_SIZE, TAG_SIZE } from '../src/labels.js';
import { sampleDistricts } from '../src/samples.js';

const root = new URL('../', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
// The built network as the published index assembles it: each district file
// with the border portals and grid of its slot.
const built = readdirSync(new URL('districts/', root)).filter(f => /^d\d{3}\.json$/.test(f)).sort().map(file => {
  const district = read('districts/' + file);
  const {spec} = read('desk/items/' + file);
  return {...district, grid_size:spec.grid_size, portals:spec.portals};
});
const networks = [...built, ...sampleDistricts.map(d => ({...d, id:'sample-' + d.id}))];

// Advance widths (per 1000 em) of the map's bold system font at the map's
// label size, read from a headless Chromium canvas. The browser measures real
// text at run time; this table stands in for it where there is no canvas.
const CHARS = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~…";
const WIDTHS = ('298,396,609,711,711,1076,785,388,469,469,524,711,388,524,388,375,725,552,683,709,727,704,724,645,'
  + '734,724,388,388,711,711,711,597,967,772,733,781,788,662,638,800,823,358,641,749,635,947,808,827,714,827,734,715,'
  + '700,800,761,1049,770,748,716,469,375,469,711,667,540,630,691,627,691,641,448,686,672,327,327,642,335,972,667,660,'
  + '687,687,475,606,453,667,623,887,621,637,606,469,339,469,711,994').split(',').map(Number);
const ADVANCE = new Map([...CHARS].map((ch, i) => [ch, WIDTHS[i] / 1000]));
const measureWith = scale => (text, size) => ({
  width:[...text].reduce((sum, ch) => sum + (ADVANCE.get(ch) ?? 0.8), 0) * size * scale,
  ascent:0.967 * size, descent:0.211 * size,
});
const measure = measureWith(1);

const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const markerRadius = (district, roles) => s => roles.get(s.id).interchange ? 0.88 + 0.18 : 0.62 + 0.17;

function problems(district, labels, measureText) {
  const found = [];
  const gs = district.grid_size ?? 24;
  const roles = stationRoles(district);
  const radius = markerRadius(district, roles);
  const tag = measureText(districtTag(district.title), TAG_SIZE, 700);
  const tagBox = {x0:0.8, y0:2.1 - tag.ascent, x1:0.8 + tag.width, y1:2.1 + tag.descent};
  const shown = district.stations.filter(s => labels.get(s.id).shown).map(s => ({s, ...labels.get(s.id)}));
  for (const [i, a] of shown.entries()) {
    for (const b of shown.slice(i + 1)) {
      if (overlap(a.box, b.box)) found.push(`"${a.text}" overlaps "${b.text}"`);
    }
    if (overlap(a.box, tagBox)) found.push(`"${a.text}" overlaps the district name`);
    if (a.box.x0 < 0 || a.box.y0 < 0 || a.box.x1 > gs || a.box.y1 > gs) found.push(`"${a.text}" leaves its square`);
    for (const m of district.stations) {
      const dx = Math.max(a.box.x0 - m.x, m.x - a.box.x1, 0), dy = Math.max(a.box.y0 - m.y, m.y - a.box.y1, 0);
      if (Math.hypot(dx, dy) < radius(m)) found.push(`"${a.text}" covers the marker of ${m.name}`);
    }
  }
  return found;
}

test('the current network has stations to label', () => {
  assert.ok(networks.length >= 3);
  assert.ok(networks.some(d => d.stations.length >= 15), 'a dense district is part of the check');
});

for (const district of networks) {
  test(`${district.id} ${district.title}: shown station names never overlap`, () => {
    const labels = placeStationLabels(district, measure);
    assert.deepEqual(problems(district, labels, measure), []);
    const roles = stationRoles(district);
    const unnamed = district.stations.filter(s => (roles.get(s.id).interchange || roles.get(s.id).terminus)
      && !labels.get(s.id).shown).map(s => s.name);
    assert.deepEqual(unnamed, [], 'interchanges and termini keep their names');
    for (const s of district.stations) {
      const label = labels.get(s.id);
      assert.ok(label.text === s.name || label.text === abbreviate(s.name), `${s.name} keeps its own name`);
      assert.ok(Number.isFinite(label.x) && Number.isFinite(label.y));
    }
  });
}

test('the same district and fonts always give the same layout', () => {
  for (const district of networks) {
    const first = [...placeStationLabels(district, measure)];
    const again = [...placeStationLabels(structuredClone(district), measure)];
    assert.deepEqual(again, first);
  }
});

test('names stay apart with wider or narrower fonts than the table', () => {
  for (const scale of [0.85, 1.1, 1.25]) {
    const other = measureWith(scale);
    for (const district of networks) {
      assert.deepEqual(problems(district, placeStationLabels(district, other), other), [], `${district.id} at ${scale}x`);
    }
  }
});

test('the whole network is placed quickly enough for a phone', () => {
  const started = performance.now();
  for (let round = 0; round < 5; round++) for (const district of networks) placeStationLabels(district, measure);
  const each = (performance.now() - started) / 5;
  assert.ok(each < 250, `one pass over the network took ${each.toFixed(1)} ms`);
});

test('labels use the size the close view draws', () => {
  const css = readFileSync(new URL('src/style.css', root), 'utf8');
  const drawn = css.match(/\.named-stop text \{[^}]*font-size:\s*([\d.]+)px/)?.[1];
  assert.equal(Number(drawn), LABEL_SIZE);
});

// With a Playwright driver available (LINE_MAP_PLAYWRIGHT=/path/to/playwright),
// repeat the check in a headless browser with the real system fonts.
test('real fonts in a headless browser', {skip:!process.env.LINE_MAP_PLAYWRIGHT && 'set LINE_MAP_PLAYWRIGHT to run'}, () => {
  const run = spawnSync(process.execPath, [new URL('tools/check-labels.mjs', root).pathname,
    '--driver', process.env.LINE_MAP_PLAYWRIGHT], {encoding:'utf8', timeout:240_000});
  assert.equal(run.status, 0, run.stderr || run.stdout);
});
