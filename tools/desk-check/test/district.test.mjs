// Hostile and rule-by-rule tests for the district checker. A district is data
// only; the checker must reject anything outside the format, geometry rules, or
// item spec before a person or the map viewer ever sees it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkDistrict, loadSpec, loadExisting, LIMITS } from '../district.mjs';
import { parseStrictJson } from '../lib/strict-json.mjs';
import { canonicalKey, portalPoint } from '../lib/geometry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DISTRICT_CLI = join(ROOT, 'tools', 'desk-check', 'district.mjs');

const SAMPLE_SPEC = {
  grid_x: 0,
  grid_y: 0,
  grid_size: 24,
  portals: [
    { id: 'p1', side: 'W', pos: 12, line: 'red' },
    { id: 'p2', side: 'E', pos: 12, line: 'red' },
  ],
  min_stations: 4,
  max_stations: 10,
  max_segments: 16,
  min_lines: 2,
  min_transfers: 1,
};

const base = () => ({
  id: 'd004',
  title: 'Mill Quarter',
  author_note: 'A tidy neighborhood interchange.',
  stations: [
    { id: 's1', name: 'West Mill', x: 6, y: 12 },
    { id: 's2', name: 'Mill Cross', x: 12, y: 12 },
    { id: 's3', name: 'East Mill', x: 18, y: 12 },
    { id: 's4', name: 'Upper Weir', x: 12, y: 6 },
    { id: 's5', name: 'Lower Weir', x: 16, y: 16 },
  ],
  segments: [
    { from: 'p1', to: 's1', line: 'red' },
    { from: 's1', to: 's2', line: 'red' },
    { from: 's2', to: 's3', line: 'red' },
    { from: 's3', to: 'p2', line: 'red' },
    { from: 's4', to: 's2', line: 'blue' },
    { from: 's2', to: 's5', line: 'blue' },
  ],
});

const check = (district, { id = 'd004', spec = SAMPLE_SPEC, existing, maxSteps } = {}) =>
  checkDistrict(typeof district === 'string' ? district : JSON.stringify(district), { expectedId: id, spec, existing, maxSteps });

const rejects = (district, pattern, opts = {}) => {
  const r = check(district, opts);
  assert.equal(r.ok, false, `expected rejection for ${typeof district === 'string' ? district.slice(0, 100) : JSON.stringify(district).slice(0, 160)}`);
  if (pattern) assert.match(r.errors.join(' | '), pattern);
  for (const e of r.errors) assert.ok(!e.includes('\n'), 'errors are one line');
  return r;
};

test('the three seed districts are accepted against their base items and each other', t => {
  const districtsDir = join(ROOT, 'districts');
  const itemsDir = join(ROOT, 'desk', 'items');
  const files = ['d001.json', 'd002.json', 'd003.json'];
  const refs = mkdtempSync(join(tmpdir(), 'seed-city-'));
  t.after(() => rmSync(refs, { recursive: true, force: true }));
  for (const f of files) writeFileSync(join(refs, f), readFileSync(join(districtsDir, f)));
  for (const f of files) {
    const id = f.slice(0, 4);
    const spec = loadSpec(itemsDir, id);
    const existing = loadExisting(refs, itemsDir, { skipName: f });
    const r = checkDistrict(readFileSync(join(districtsDir, f), 'utf8'), { expectedId: id, spec, existing });
    assert.equal(r.ok, true, `${f}: ${r.errors.join('; ')}`);
    assert.ok(r.stats.stations >= spec.min_stations && r.stats.stations <= spec.max_stations);
    assert.ok(r.stats.segments <= spec.max_segments);
    assert.ok(r.stats.lines >= spec.min_lines);
    assert.ok(r.stats.transfers >= spec.min_transfers);
  }
});

test('the format example shows valid portal geometry but lacks the new starter stop count', () => {
  const doc = readFileSync(join(ROOT, 'docs', 'FORMAT.md'), 'utf8');
  const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 1, 'docs/FORMAT.md has a json example');
  const itemsDir = join(ROOT, 'desk', 'items');
  const archive = JSON.parse(readFileSync(join(ROOT, 'desk', 'legacy.json'), 'utf8'));
  for (const text of blocks) {
    const id = JSON.parse(text).id;
    const spec = loadSpec(itemsDir, id);
    const oldSpec = { ...SAMPLE_SPEC, portals: spec.portals, ...archive[id].limits };
    const old = checkDistrict(text, { expectedId: id, spec: oldSpec });
    assert.equal(old.ok, true, old.errors.join('; '));
    const current = checkDistrict(text, { expectedId: id, spec });
    assert.equal(current.ok, false);
    assert.match(current.errors.join(' '), /5 stations.*7 to 10/);
  }
});

test('a valid district is accepted with exact stats', () => {
  const r = check(base());
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.stats.stations, 5);
  assert.equal(r.stats.segments, 6);
  assert.equal(r.stats.lines, 2);
  assert.equal(r.stats.transfers, 1);
  assert.equal(r.stats.portals, 2);
});

test('not JSON, trailing data, nesting bombs, duplicate keys, forbidden keys and unknown keys', () => {
  rejects('{"id":"d004",', /JSON/);
  rejects(JSON.stringify(base()) + ' {}', /JSON/);
  rejects('[]', /object/);
  rejects('"d004"', /object/);
  rejects('['.repeat(5000) + ']'.repeat(5000), /nesting|JSON|large/);
  rejects('{"id":"d004","id":"d005","title":"x","stations":[],"segments":[]}', /duplicate/);
  rejects('{"__proto__":{"ok":true},"id":"d004","title":"x","stations":[],"segments":[]}', /forbidden key/);
  rejects({ ...base(), extra: 1 }, /unknown key/);
  const d = base();
  d.stations[0].extra = true;
  rejects(d, /unknown key/);
  const d2 = base();
  d2.segments[0].width = 2;
  rejects(d2, /unknown key/);
});

test('files over 8192 bytes and URLs (even escaped) are rejected', () => {
  rejects(JSON.stringify(base()) + ' '.repeat(LIMITS.maxBytes), /8192|large/);
  for (const title of ['see https://evil.example', 'www.evil.example', 'javascript:alert(1)', 'data:text/html,x', '//evil.example/x', 'visit evil.com']) {
    rejects({ ...base(), title }, /URL/);
  }
  rejects({ ...base(), author_note: 'ftp://files.example/x' }, /URL/);
  const raw = JSON.stringify(base()).replace('Mill Quarter', '\\u0068ttps:\\/\\/evil.example');
  rejects(raw, /URL/);
});

test('id, title, author_note, station id, station name and coordinate bounds', () => {
  rejects({ ...base(), id: 'd005' }, /id/);
  rejects(base(), /id/, { id: 'd005' });
  rejects({ ...base(), id: 'd000' }, /id/);
  rejects({ ...base(), id: 'd121' }, /id/);
  rejects({ ...base(), title: '' }, /title/);
  rejects({ ...base(), title: '   ' }, /title/);
  rejects({ ...base(), title: 'x'.repeat(LIMITS.titleMax + 1) }, /title/);
  rejects({ ...base(), title: 'line\nbreak' }, /title/);
  rejects({ ...base(), title: 'bidi \u202e trick' }, /title/);
  rejects({ ...base(), author_note: 'x'.repeat(LIMITS.noteMax + 1) }, /author_note/);

  // Station name rules
  const badNames = ['A', 'x'.repeat(33), ' Leading', 'Trailing ', 'Double  Space', '123 Main', 'Bad<Tag>', 'Bad/Slash', 'Evil.com', 'Tab\tName'];
  for (const name of badNames) {
    const d = base();
    d.stations[0].name = name;
    rejects(d, /name|URL/i);
  }
  // Case-insensitive duplicate station name within district
  const dupName = base();
  dupName.stations[1].name = 'west  mill';
  rejects(dupName, /double spaces|duplicate/i);
  const dupCase = base();
  dupCase.stations[1].name = 'west mill';
  rejects(dupCase, /duplicate station name/i);

  // Station id rules
  const badId = base();
  badId.stations[0].id = 'p1';
  rejects(badId, /id must match/);

  // Coordinate bounds (must be integer in 2..22)
  for (const [x, y] of [[1, 12], [23, 12], [12, 1], [12, 23], [6.5, 12], [0, 12]]) {
    const d = base();
    d.stations[0].x = x;
    d.stations[0].y = y;
    rejects(d, /integer from 2 to 22/);
  }
});

test('rule 1: portals must be connected once, to a station, on the exact line, and perpendicularly', () => {
  // Missing portal
  const missingP = base();
  missingP.segments = missingP.segments.filter((s) => s.from !== 'p2' && s.to !== 'p2');
  rejects(missingP, /portal "p2".*not connected/);

  // Portal with 2 segments
  const doubleP = base();
  doubleP.segments.push({ from: 'p1', to: 's2', line: 'red' });
  rejects(doubleP, /portal "p1" has 2 segments|overlap/);

  // Direct portal-to-portal segment
  const p2p = base();
  p2p.segments = [{ from: 'p1', to: 'p2', line: 'red' }, ...p2p.segments.slice(1)];
  rejects(p2p, /cannot connect directly to portal/);

  // Wrong portal line color
  const wrongLine = base();
  wrongLine.segments[0].line = 'blue';
  rejects(wrongLine, /portal "p1" requires line "red"/);

  // Non-perpendicular (45 deg) entry to West portal
  const angled = base();
  angled.stations[0] = { id: 's1', name: 'West Mill', x: 6, y: 6 };
  angled.segments[1] = { from: 's1', to: 's2', line: 'red' }; // (6,6)->(12,12) 45 deg
  rejects(angled, /enter horizontally to a station at y=12/);
});

test('rule 2: stations must be at least 2 units apart in x or y', () => {
  const close = base();
  close.stations.push({ id: 's6', name: 'Crowded Stop', x: 13, y: 13 });
  close.segments.push({ from: 's2', to: 's6', line: 'blue' });
  rejects(close, /too close/);

  const samePos = base();
  samePos.stations.push({ id: 's6', name: 'Ghost Stop', x: 12, y: 12 });
  samePos.segments.push({ from: 's6', to: 's4', line: 'blue' });
  rejects(samePos, /same position/);
});

test('rule 3: non-octilinear and zero-length segments are rejected', () => {
  const nonOct = base();
  nonOct.stations[4] = { id: 's5', name: 'Lower Weir', x: 15, y: 18 }; // dx=3, dy=6
  rejects(nonOct, /horizontally, vertically or at 45 degrees/);

  const selfLoop = base();
  selfLoop.segments.push({ from: 's2', to: 's2', line: 'blue' });
  rejects(selfLoop, /cannot connect to itself/);
});

test('rule 4: crossings (integer and half-integer), T-junctions, collinear overlaps, duplicates and station-on-segment are rejected', () => {
  // Proper crossing at integer point (12, 12) without sharing station
  const crossInt = {
    id: 'd004',
    title: 'Cross Int',
    stations: [
      { id: 's1', name: 'West Entry', x: 6, y: 12 },
      { id: 's2', name: 'East Entry', x: 18, y: 12 },
      { id: 's3', name: 'North End', x: 12, y: 6 },
      { id: 's4', name: 'South End', x: 12, y: 18 },
      { id: 's5', name: 'East Spur', x: 18, y: 18 },
    ],
    segments: [
      { from: 'p1', to: 's1', line: 'red' },
      { from: 's1', to: 's2', line: 'red' },
      { from: 's2', to: 'p2', line: 'red' },
      { from: 's3', to: 's4', line: 'blue' },
      { from: 's4', to: 's5', line: 'blue' },
      { from: 's5', to: 's2', line: 'blue' },
    ],
  };
  rejects(crossInt, /cross without a station/);

  // Proper diagonal crossing at half-integer point (13.5, 13.5)
  const crossHalf = {
    id: 'd004',
    title: 'Cross Half',
    stations: [
      { id: 's1', name: 'Alpha One', x: 6, y: 12 },
      { id: 's2', name: 'Alpha Two', x: 12, y: 12 },
      { id: 's3', name: 'Alpha Three', x: 18, y: 12 },
      { id: 's4', name: 'Beta North', x: 15, y: 15 },
      { id: 's5', name: 'Beta East', x: 15, y: 12 },
      { id: 's6', name: 'Beta South', x: 12, y: 15 },
    ],
    segments: [
      { from: 'p1', to: 's1', line: 'red' },
      { from: 's1', to: 's2', line: 'red' },
      { from: 's2', to: 's5', line: 'red' },
      { from: 's5', to: 's3', line: 'red' },
      { from: 's3', to: 'p2', line: 'red' },
      { from: 's2', to: 's4', line: 'blue' }, // (12,12)->(15,15)
      { from: 's4', to: 's6', line: 'blue' },
      { from: 's6', to: 's5', line: 'blue' }, // (12,15)->(15,12) crosses at (13.5,13.5)!
    ],
  };
  rejects(crossHalf, /cross without a station/);

  // Duplicate segment (even on a different line)
  const dupSeg = base();
  dupSeg.segments.push({ from: 's2', to: 's1', line: 'blue' });
  rejects(dupSeg, /duplicate segments/);

  // Collinear overlap from shared endpoint (s1->s3 passes right over s1->s2)
  const overlap = base();
  overlap.segments.push({ from: 's1', to: 's3', line: 'green' });
  rejects(overlap, /overlap|passes through/);

  // Station sitting on interior of a segment (s6 at (9,12) on s1(6,12)->s2(12,12))
  const onSeg = base();
  onSeg.stations.push({ id: 's6', name: 'Midway Stop', x: 9, y: 12 });
  onSeg.segments.push({ from: 's6', to: 's4', line: 'green' }); // Wait (9,12)->(12,6) isn't 45; use (9,12)->(9,6)
  onSeg.stations.push({ id: 's7', name: 'Midway North', x: 9, y: 6 });
  onSeg.segments[onSeg.segments.length - 1] = { from: 's6', to: 's7', line: 'green' };
  rejects(onSeg, /passes through "s6"|touch or overlap/);
});

test('rules 5 and 6: disconnected network, split line color, 1-segment line, and short local line are rejected', () => {
  // Disconnected island
  const island = {
    ...base(),
    stations: [
      ...base().stations,
      { id: 's6', name: 'Lone One', x: 4, y: 4 },
      { id: 's7', name: 'Lone Two', x: 8, y: 4 },
      { id: 's8', name: 'Lone Three', x: 12, y: 4 },
    ],
    segments: [
      ...base().segments,
      { from: 's6', to: 's7', line: 'green' },
      { from: 's7', to: 's8', line: 'green' },
    ],
  };
  rejects(island, /not connected to the rail network/);

  // Split line color cheat: p1 --red--> s1 --blue--> s2 --red--> s3 --red--> p2
  const splitColor = {
    id: 'd004',
    title: 'Split Cheat',
    stations: [
      { id: 's1', name: 'West Stub', x: 6, y: 12 },
      { id: 's2', name: 'Mid Fake', x: 10, y: 12 },
      { id: 's3', name: 'Mid Fake Two', x: 14, y: 12 },
      { id: 's4', name: 'East Stub', x: 18, y: 12 },
    ],
    segments: [
      { from: 'p1', to: 's1', line: 'red' },
      { from: 's1', to: 's2', line: 'blue' },
      { from: 's2', to: 's3', line: 'blue' },
      { from: 's3', to: 's4', line: 'red' },
      { from: 's4', to: 'p2', line: 'red' },
    ],
  };
  rejects(splitColor, /line "red" is split into disconnected pieces/);

  // Short 1-segment local line twig to fake a transfer
  const twig = base();
  twig.stations = twig.stations.slice(0, 4);
  twig.segments = twig.segments.slice(0, 5); // blue has only s4->s2 (1 segment, 2 stations)
  rejects(twig, /only 1 segment|must serve at least 3 stations/);
});

test('rule 7: missing/invalid spec and item spec limits are strictly enforced', () => {
  rejects(base(), /spec/i, { spec: null });
  rejects(base(), /spec/i, { spec: { grid_x: 0 } });
  rejects(base(), /requires 6 to 10/, { spec: { ...SAMPLE_SPEC, min_stations: 6 } });
  rejects(base(), /requires 4 to 4/, { spec: { ...SAMPLE_SPEC, max_stations: 4 } });
  rejects(base(), /allows at most 5/, { spec: { ...SAMPLE_SPEC, max_segments: 5 } });
  rejects(base(), /requires at least 3/, { spec: { ...SAMPLE_SPEC, min_lines: 3 } });
  rejects(base(), /transfer station/, { spec: { ...SAMPLE_SPEC, min_transfers: 2 } });
});

test('rule 8: all 8 dihedral symmetry copies (even renamed, recolored, reordered) and cross-district duplicate station names are rejected', () => {
  const orig = base();
  const stById = new Map(orig.stations.map((s) => [s.id, s]));
  const pById = new Map(SAMPLE_SPEC.portals.map((p) => [p.id, portalPoint(p, 24)]));
  const resolved = orig.segments.map((seg) => ({
    p1: stById.get(seg.from) ?? pById.get(seg.from),
    p2: stById.get(seg.to) ?? pById.get(seg.to),
  }));
  const existing = [{
    name: 'd001.json',
    id: 'd001',
    key: canonicalKey(orig.stations, resolved, 24),
    names: new Set(orig.stations.map((s) => s.name.toLowerCase())),
  }];

  // Exact geometry copy with brand-new station names, reversed segment directions, shuffled arrays, and recolored line
  const recolored = {
    id: 'd004',
    title: 'Sneaky Clone',
    stations: [...orig.stations].reverse().map((s, i) => ({ ...s, name: `Brand New ${i + 1}` })),
    segments: [...orig.segments].reverse().map((seg) => ({
      from: seg.to,
      to: seg.from,
      line: seg.line === 'blue' ? 'purple' : seg.line,
    })),
  };
  rejects(recolored, /same geometry as districts\/d001\.json/, { existing });

  // Vertical mirror (y -> 24 - y) keeps W@12 and E@12 portals fixed!
  const mirroredY = {
    id: 'd004',
    title: 'Flipped Y',
    stations: orig.stations.map((s, i) => ({ id: s.id, name: `Mirror Y ${i + 1}`, x: s.x, y: 24 - s.y })),
    segments: orig.segments.map((seg) => ({ ...seg, line: seg.line === 'blue' ? 'teal' : seg.line })),
  };
  rejects(mirroredY, /same geometry as districts\/d001\.json/, { existing });

  // 90-degree rotation onto a rotated spec (N@12 and S@12 portals)
  const rotSpec = {
    ...SAMPLE_SPEC,
    portals: [
      { id: 'p1', side: 'N', pos: 12, line: 'green' },
      { id: 'p2', side: 'S', pos: 12, line: 'green' },
    ],
  };
  const rotated90 = {
    id: 'd004',
    title: 'Rotated 90',
    stations: orig.stations.map((s, i) => ({ id: s.id, name: `Rot Stop ${i + 1}`, x: 24 - s.y, y: s.x })),
    segments: orig.segments.map((seg) => ({ ...seg, line: seg.line === 'red' ? 'green' : 'amber' })),
  };
  rejects(rotated90, /same geometry as districts\/d001\.json/, { spec: rotSpec, existing });

  // Distinct geometry, but reuses one station name from d001 (case-insensitively)
  const dupNameAcross = {
    id: 'd004',
    title: 'Distinct Layout',
    stations: [
      { id: 's1', name: 'west mill', x: 4, y: 12 }, // collides with "West Mill" in d001!
      { id: 's2', name: 'Fresh Hub', x: 10, y: 12 },
      { id: 's3', name: 'Fresh East', x: 20, y: 12 },
      { id: 's4', name: 'Fresh North', x: 10, y: 4 },
      { id: 's5', name: 'Fresh South', x: 10, y: 20 },
    ],
    segments: base().segments,
  };
  rejects(dupNameAcross, /already used in districts\/d001\.json/, { existing });
});

test('rule 9: work budget exhaustion is rejected clearly as too large to verify', () => {
  rejects(base(), /work budget/, { maxSteps: 10 });
});

test('CLI reads spec from fixed --specs folder and prints exact ACCEPTED summary', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-district-spec-'));
  try {
    const specsDir = join(root, 'specs');
    const existingDir = join(root, 'existing');
    mkdirSync(specsDir);
    mkdirSync(existingDir);
    const districtPath = join(root, 'd004.json');
    writeFileSync(districtPath, JSON.stringify(base()));

    const missing = spawnSync(process.execPath, [DISTRICT_CLI, districtPath, '--existing', existingDir, '--specs', specsDir], {
      encoding: 'utf8',
    });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stdout, /^REJECTED: .*spec|item/m);

    writeFileSync(join(specsDir, 'd004.json'), JSON.stringify({ item_id: 'd004', spec: SAMPLE_SPEC }));
    const ok = spawnSync(process.execPath, [DISTRICT_CLI, districtPath, '--existing', existingDir, '--specs', specsDir], {
      encoding: 'utf8',
    });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^ACCEPTED: d004 \(5 stations, 6 segments, 2 lines, 1 transfer, 2 portals\)$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the strict parser itself', () => {
  assert.deepEqual(parseStrictJson('{"a":[1,2.5,-3e2,true,false,null,"x\\n"]}'), { a: [1, 2.5, -300, true, false, null, 'x\n'] });
  assert.throws(() => parseStrictJson('{"a":01}'));
  assert.throws(() => parseStrictJson("{'a':1}"));
  assert.throws(() => parseStrictJson('{"a":1,}'));
  assert.throws(() => parseStrictJson('{"a":"\t"}'));
  assert.equal(Object.getPrototypeOf(parseStrictJson('{"a":1}')), Object.prototype);
});
