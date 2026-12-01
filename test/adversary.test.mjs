import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkDistrict, loadExisting, reportMarkdown } from '../tools/desk-check/district.mjs';
import { runTemplateCheck } from '../tools/desk-check/template-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const witness = JSON.parse(readFileSync(join(root, 'docs/FORMAT.md'), 'utf8').match(/```json\n([\s\S]+?)\n```/)[1]);
// The independent geometric oracle exercises the original format separately
// from the admission floor. Keep its worked example and size limits fixed.
const witnessSpec = {
  grid_size: 24, grid_x: 0, grid_y: 0, min_stations: 4, max_stations: 10,
  min_lines: 2, min_transfers: 1, max_segments: 16,
  portals: [{ id: 'p1', side: 'E', pos: 6, line: 'green' }, { id: 'p2', side: 'S', pos: 12, line: 'red' }],
};
function seedCatalogue(t) {
  const dir = scratch(t);
  for (const id of ['d001', 'd002', 'd003']) {
    writeFileSync(join(dir, id + '.json'), JSON.stringify(read('districts/' + id + '.json')));
  }
  return loadExisting(dir, join(root, 'desk/items'));
}
const colors = ['red', 'blue', 'green', 'amber', 'purple', 'teal'];
const cli = join(root, 'tools/desk-check/district.mjs');

function portalPosition({ side, pos }) {
  return { N: [pos, 0], E: [24, pos], S: [pos, 24], W: [0, pos] }[side];
}

// A segment lies on x=c, y=c, x+y=c or x-y=c. Intersect the two
// line equations, then test the answer against both closed intervals.
function support([x, y], [u, v]) {
  if (x === u && y === v) return null;
  if (x === u) return [1, 0, x];
  if (y === v) return [0, 1, y];
  if (x + y === u + v) return [1, 1, x + y];
  if (x - y === u - v) return [1, -1, x - y];
  return null;
}

const same = ([x, y], [u, v]) => x === u && y === v;
const between = (v, a, b) => a <= v && v <= b || b <= v && v <= a;
const inBox = ([x, y], { start: [x1, y1], end: [x2, y2] }) =>
  between(x, x1, x2) && between(y, y1, y2);

function improperMeeting(first, second) {
  const [a, b, c] = first.support;
  const [d, e, f] = second.support;
  const denominator = a * e - b * d;
  if (denominator === 0) {
    if (c !== f) return false;
    const axis = b === 0 ? 1 : 0;
    const low = Math.max(Math.min(first.start[axis], first.end[axis]), Math.min(second.start[axis], second.end[axis]));
    const high = Math.min(Math.max(first.start[axis], first.end[axis]), Math.max(second.start[axis], second.end[axis]));
    return low < high;
  }
  const point = [(c * e - b * f) / denominator, (a * f - c * d) / denominator];
  if (!inBox(point, first) || !inBox(point, second)) return false;
  const endpointAt = ({ start, end, from, to }) => same(point, start) ? from : same(point, end) ? to : undefined;
  const shared = endpointAt(first);
  return !shared?.startsWith('s') || shared !== endpointAt(second);
}

// Edge relaxation works independently of traversal order and uses no adjacency lists.
function connected(ids, edges) {
  const reached = new Set([ids[0]]);
  for (let pass = 0; pass < ids.length; pass++) {
    for (const { from, to } of edges) {
      if (reached.has(from) || reached.has(to)) {
        reached.add(from);
        reached.add(to);
      }
    }
  }
  return reached.size === ids.length;
}

const pointAt = ({ x, y }) => [x, y];
function drawing(district, spec) {
  const nodes = new Map(spec.portals.map((p) => [p.id, portalPosition(p)]));
  for (const s of district.stations) nodes.set(s.id, pointAt(s));
  return {
    nodes,
    edges: district.segments.map((edge) => {
      const start = nodes.get(edge.from);
      const end = nodes.get(edge.to);
      return { ...edge, start, end, support: start && end && support(start, end) };
    }),
  };
}

function originalGeometry(candidate, spec, prior) {
  const { edges } = drawing(candidate, spec);
  const old = drawing(prior.district, prior.spec);
  const edgeKey = (a, b) => [a.join(','), b.join(',')].sort().join('/');
  const candidateEdges = new Set(edges.map(({ start, end }) => edgeKey(start, end)));
  const candidateStations = new Set(candidate.stations.map((s) => pointAt(s).join(',')));
  // Each legal interior segment is a union of undirected unit links. Compare
  // those links directly even when a stop splits one route in a different place.
  const links = (drawingEdges, turn) => {
    const units = new Set();
    for (const { from, to, start, end } of drawingEdges) {
      if (!(from.startsWith('s') && to.startsWith('s'))) continue;
      let point = start;
      while (!same(point, end)) {
        const next = point.map((v, i) => v + Math.sign(end[i] - v));
        units.add(edgeKey(turn(point), turn(next)));
        point = next;
      }
    }
    return units;
  };
  const candidateLinks = links(edges, symmetries[0]);
  return symmetries.every((turn) => {
    const oldLinks = links(old.edges, turn);
    if (oldLinks.size === candidateLinks.size && [...oldLinks].every((key) => candidateLinks.has(key))) return false;
    const stationsMatch = candidateStations.size === prior.district.stations.length &&
      prior.district.stations.every((s) => candidateStations.has(turn(pointAt(s)).join(',')));
    return !stationsMatch || old.edges.length !== edges.length ||
      !old.edges.every(({ start, end }) => candidateEdges.has(edgeKey(turn(start), turn(end))));
  });
}

// The oracle takes well-shaped generated objects. Raw JSON and field syntax
// are tested separately against explicit expectations below.
function judge(district, spec, previous = []) {
  const { stations, segments } = district;
  const { nodes, edges } = drawing(district, spec);
  if (stations.length < spec.min_stations || stations.length > spec.max_stations || segments.length > spec.max_segments) return false;
  if (nodes.size !== stations.length + spec.portals.length) return false;
  const names = stations.map(({ name }) => name.toLowerCase());
  if (new Set(names).size !== names.length) return false;
  if (stations.some(({ x, y }) => ![x, y].every((v) => Number.isInteger(v) && v >= 2 && v <= 22))) return false;
  if (stations.some((a, i) => stations.slice(i + 1).some((b) => Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2))) return false;
  if (edges.some((edge) => !edge.support || !colors.includes(edge.line))) return false;
  for (const portal of spec.portals) {
    const attached = edges.filter(({ from, to }) => from === portal.id || to === portal.id);
    if (attached.length !== 1) return false;
    const [edge] = attached;
    const other = edge.from === portal.id ? edge.to : edge.from;
    const fixedAxis = ['N', 'S'].includes(portal.side) ? 0 : 1;
    if (!other.startsWith('s') || edge.line !== portal.line || nodes.get(other)[fixedAxis] !== portal.pos) return false;
  }
  for (const [i, edge] of edges.entries()) {
    const [a, b, c] = edge.support;
    for (const [id, point] of nodes) {
      if (id !== edge.from && id !== edge.to && a * point[0] + b * point[1] === c && inBox(point, edge)) return false;
    }
    if (edges.slice(i + 1).some((other) => improperMeeting(edge, other))) return false;
  }
  if (!connected([...nodes.keys()], edges)) return false;

  const used = new Set(segments.map(({ line }) => line));
  if (used.size < spec.min_lines) return false;
  for (const color of used) {
    const line = edges.filter((edge) => edge.line === color);
    const ids = [...new Set(line.flatMap(({ from, to }) => [from, to]))];
    const local = ids.every((id) => id.startsWith('s'));
    if (line.length < 2 || ids.filter((id) => id.startsWith('s')).length < (local ? 3 : 2) || !connected(ids, line)) return false;
  }
  const transfers = stations.filter(({ id }) =>
    new Set(edges.filter(({ from, to }) => from === id || to === id).map(({ line }) => line)).size >= 2);
  if (transfers.length < spec.min_transfers) return false;
  return previous.every((prior) => originalGeometry(district, spec, prior) &&
    prior.district.stations.every(({ name }) => !names.includes(name.toLowerCase())));
}

const rotate = ([x, y]) => [24 - y, x];
const reflect = ([x, y]) => [24 - x, y];
const symmetries = Array.from({ length: 8 }, (_, n) => (p) => {
  let point = n >= 4 ? reflect(p) : p;
  for (let i = 0; i < n % 4; i++) point = rotate(point);
  return point;
});

function transformed(district, spec, turn, n) {
  const paint = (line) => colors[(colors.indexOf(line) + n) % colors.length];
  const stations = district.stations.map((s, i) => {
    const [x, y] = turn(pointAt(s));
    return { id: 's' + (900 - i), name: 'Audit Stop ' + i, x, y };
  });
  const portals = spec.portals.map((p, i) => {
    const [x, y] = turn(portalPosition(p));
    const side = y === 0 ? 'N' : x === 24 ? 'E' : y === 24 ? 'S' : 'W';
    return { id: 'p' + (90 - i), side, pos: x === 0 || x === 24 ? y : x, line: paint(p.line) };
  });
  const ids = new Map([
    ...district.stations.map((s, i) => [s.id, stations[i].id]),
    ...spec.portals.map((p, i) => [p.id, portals[i].id]),
  ]);
  return {
    district: {
      id: 'd004',
      title: 'Audit District',
      stations: stations.reverse(),
      segments: district.segments.map(({ from, to, line }) => ({ from: ids.get(to), to: ids.get(from), line: paint(line) })).reverse(),
    },
    spec: { ...spec, portals: portals.reverse() },
  };
}

function scratch(t) {
  const path = mkdtempSync(join(root, '.line-map-audit-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function checker(district, spec = witnessSpec, options = {}) {
  return checkDistrict(typeof district === 'string' ? district : JSON.stringify(district),
    { expectedId: 'd004', spec, ...options });
}

function ladder(width, height, step, extraDiagonals = 0, x = 2, y = 2) {
  const stations = [];
  const segments = [];
  const stop = (row, col) => 's' + (row * width + col + 1);
  const add = (from, to, line) => segments.push({ from, to, line });
  const rowColors = ['red', 'blue', 'green', 'purple'];
  const portals = [
    { id: 'p1', side: 'N', pos: x, line: 'amber' },
    { id: 'p2', side: 'S', pos: x, line: 'amber' },
    { id: 'p3', side: 'N', pos: x + (width - 1) * step, line: 'teal' },
    { id: 'p4', side: 'S', pos: x + (width - 1) * step, line: 'teal' },
  ];
  for (let row = 0; row < height; row++) {
    const line = rowColors[row];
    for (let col = 0; col < width; col++) {
      const id = stop(row, col);
      stations.push({ id, name: 'Lattice Stop ' + id.slice(1), x: x + col * step, y: y + row * step });
      if (col > 0) add(stop(row, col - 1), id, line);
      if (row > 0) {
        if (col === 0 || col === width - 1) add(stop(row - 1, col), id, col === 0 ? 'amber' : 'teal');
        else if (extraDiagonals > 0) {
          add(stop(row - 1, col - 1), id, rowColors[row - 1]);
          extraDiagonals--;
        }
      }
    }
    portals.push({ id: 'p' + (row + 5), side: 'W', pos: y + row * step, line });
    add('p' + (row + 5), stop(row, 0), line);
  }
  add('p1', stop(0, 0), 'amber');
  add('p2', stop(height - 1, 0), 'amber');
  add('p3', stop(0, width - 1), 'teal');
  add('p4', stop(height - 1, width - 1), 'teal');
  return {
    district: { id: 'd004', title: 'Lattice', stations, segments },
    spec: { ...witnessSpec, portals, min_stations: 2, max_stations: 24, max_segments: 48, min_lines: 1, min_transfers: 0 },
  };
}

function denseLadder(y = 2) {
  const { district, spec } = ladder(6, 4, 4, 12, 2, y);
  district.segments.push({ from: 's5', to: 's12', line: 'red' }, { from: 's11', to: 's18', line: 'blue' });
  return { district, spec: { ...spec, min_stations: 24, min_lines: 6 } };
}

test('independent geometry and graph judge agrees on 800 generated districts', (t) => {
  const previous = ['d001', 'd002', 'd003'].map((id) => ({
    district: read('districts/' + id + '.json'), spec: read('desk/items/' + id + '.json').spec,
  }));
  const catalogue = seedCatalogue(t);
  let state = 0x15ad419;
  const pick = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % n;
  };
  let accepted = 0;
  let rejected = 0;
  let copies = 0;
  for (let i = 0; i < 800; i++) {
    const mode = i % 10;
    const seed = mode === 0 ? previous[pick(previous.length)] : { district: witness, spec: witnessSpec };
    const testCase = mode < 4
      ? transformed(seed.district, seed.spec, symmetries[pick(8)], pick(6))
      : ladder(3 + pick(4), 2 + pick(3), 2 + pick(2), pick(6), 2 + pick(4), 2 + pick(4));
    const { district, spec } = testCase;
    const edge = district.segments[pick(district.segments.length)];
    const s = district.stations[pick(district.stations.length)];
    if (mode === 2) edge.to = district.stations[pick(district.stations.length)].id;
    if (mode === 3) s.name = previous[0].district.stations[0].name.toUpperCase();
    if (mode === 5) district.segments.splice(pick(district.segments.length), 1);
    if (mode === 6) s.x += pick(2) ? -1 : 1;
    if (mode === 7) edge.line = colors[pick(6)];
    if (mode === 8) spec.min_transfers = pick(district.stations.length + 1);
    if (mode === 9) spec.max_segments = district.segments.length - pick(3);
    const expected = judge(district, spec, previous);
    const actual = checker(district, spec, { existing: catalogue });
    if (expected) accepted++;
    else rejected++;
    if (mode === 0 && !expected && judge(district, spec)) copies++;
    assert.equal(actual.ok, expected, 'case ' + i + ': ' + actual.errors.join(' | '));
  }
  assert.ok(accepted >= 120 && rejected >= 250);
  assert.equal(copies, 80);
  t.diagnostic(accepted + ' accepted, ' + rejected + ' rejected, ' + copies + ' transformed seed copies');
});

test('all eight transforms of every seed are rejected after recoloring and relabeling', (t) => {
  const catalogue = seedCatalogue(t);
  for (const id of ['d001', 'd002', 'd003']) {
    for (const [i, turn] of symmetries.entries()) {
      const { district, spec } = transformed(read('districts/' + id + '.json'), read('desk/items/' + id + '.json').spec, turn, i + 1);
      assert.equal(checker(district, spec).ok, true, id + ' transform ' + i);
      assert.match(checker(district, spec, { existing: catalogue }).errors.join(' '), /same geometry/);
    }
  }
});

test('trimming mismatched portals and moving a straight-through stop cannot reuse a seed interior', (t) => {
  const district = read('districts/d002.json');
  district.id = 'd027';
  district.title = 'Audit Junction';
  district.stations.forEach((station, i) => { station.name = 'Audit Junction ' + i; });
  const portals = { p1: 'p1', p4: 'p2', p6: 'p3', p8: 'p4' };
  district.segments = district.segments
    .filter(({ from, to }) => [from, to].every((id) => id.startsWith('s') || portals[id]))
    .map(({ from, to, line }) => ({ from: portals[from] ?? from, to: portals[to] ?? to, line: line === 'teal' ? 'amber' : line }));
  const spec = read('desk/items/d027.json').spec;
  const existing = seedCatalogue(t);
  const grandCentral = [{ district: read('districts/d002.json'), spec: read('desk/items/d002.json').spec }];
  const verdict = () => checkDistrict(JSON.stringify(district), { expectedId: 'd027', spec, existing });
  assert.equal(checkDistrict(JSON.stringify(district), { expectedId: 'd027', spec }).ok, true);
  for (const position of [{ x: 9, y: 9 }, { x: 8, y: 10 }]) {
    Object.assign(district.stations.find(({ id }) => id === 's9'), position);
    assert.equal(judge(district, spec, grandCentral), false);
    assert.match(verdict().errors.join(' '), /same interior track.*d002\.json/);
  }
  Object.assign(district.stations.find(({ id }) => id === 's9'), { x: 6, y: 6 });
  assert.equal(judge(district, spec, grandCentral), true);
  assert.match(verdict().errors.join(' '), /2 interior track axes.*at least 3/);
});

test('coordinate tokens must denote exact whole numbers, even when IEEE-754 rounds them', () => {
  const raw = JSON.stringify(witness);
  for (const token of ['12.00000000000000001', '11.99999999999999999999', '120000000000000001e-16']) {
    const result = checker(raw.replace('"x":12', '"x":' + token));
    assert.equal(result.ok, false, token);
    assert.match(result.errors.join(' '), /whole number|integer/);
  }
});

test('accepts exact decimal and exponent spellings even when the number token exceeds 64 characters', () => {
  const exact = ['12.0', '1.2e1', '12.' + '0'.repeat(80), '12' + '0'.repeat(80) + 'e-80', '12e+' + '0'.repeat(80)];
  for (const token of exact) {
    const result = checker(JSON.stringify(witness).replace('"x":12', '"x":' + token));
    assert.equal(result.ok, true, token + ': ' + result.errors.join(' '));
  }
  const raw = JSON.stringify(witness);
  const atLimit = raw.replace('"x":12', '"x":12.' + '0'.repeat(8192 - Buffer.byteLength(raw) - 1));
  assert.equal(Buffer.byteLength(atLimit), 8192);
  assert.equal(checker(atLimit).ok, true);
});

test('malformed station IDs get a rejection even if object-to-string conversion would throw', () => {
  const district = structuredClone(witness);
  district.stations[0].id = { toString: null };
  const result = checker(district);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /id must match/);
});

test('URL detection examines decoded strings without matching across escape spelling', () => {
  const raw = JSON.stringify(witness).replace(witness.title, 'Station\\u0020.com');
  assert.equal(checker(raw).ok, true);
  assert.match(checker(raw.replace('Station\\u0020.com', 'example\\u002ecom')).errors.join(' '), /URL/);
});

test('unpaired surrogate and invisible-only titles are rejected as non-plain text', () => {
  for (const title of ['\ud800', '\udfff', '\u00ad', '\u034f', '\u2060', '\ufe0f']) {
    const result = checker({ ...witness, title });
    assert.equal(result.ok, false, JSON.stringify(title));
    assert.match(result.errors.join(' '), /title/);
  }
  for (const title of ['🚉', 'München', '雪', '✈️']) {
    assert.equal(checker({ ...witness, title }).ok, true, title);
  }
});

test('diagnostics render contributor text literally in the job summary', () => {
  const result = checker({ ...witness, '[sample](relative)': true });
  const markdown = reportMarkdown('d004', result);
  assert.doesNotMatch(markdown, /\[sample\]\(relative\)/);
  assert.match(markdown, /sample/);
});

test('a missing or malformed merged district prevents a successful catalogue check', (t) => {
  const path = scratch(t);
  const districts = join(path, 'districts');
  mkdirSync(districts);
  const specs = join(root, 'desk/items');
  const file = join(districts, 'd001.json');
  writeFileSync(file, '{"stations":[],"segments":[]}');
  assert.throws(() => loadExisting(districts, specs), /d001\.json/);
  rmSync(file);
  mkdirSync(file);
  assert.throws(() => loadExisting(districts, specs), /d001\.json/);
});

test('the local check returns a rejection when it cannot verify the merged catalogue', async (t) => {
  const path = scratch(t);
  mkdirSync(join(path, 'districts'));
  mkdirSync(join(path, 'desk/items'), { recursive: true });
  writeFileSync(join(path, 'desk/items/d004.json'), JSON.stringify({ item_id: 'd004', spec: witnessSpec }));
  writeFileSync(join(path, 'districts/d001.json'), '{}');
  const result = await runTemplateCheck({
    root: path, path: 'districts/d004.json', itemId: 'd004', text: JSON.stringify(witness),
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason, /merged districts\/d001\.json/);
});

test('a read failure produces a clean nonzero CLI verdict', (t) => {
  const path = scratch(t);
  const file = join(path, 'd004.json');
  const result = spawnSync(process.execPath, [cli, file], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /REJECTED:.*read/i);
});

test('CLI rejects oversized files before loading their contents', (t) => {
  const path = scratch(t);
  const file = join(path, 'd004.json');
  writeFileSync(file, '');
  truncateSync(file, 32 * 1024 * 1024);
  const result = spawnSync(process.execPath, [cli, file], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /REJECTED:.*8192/);
});

test('bare domains with country suffixes and international labels are URLs', () => {
  for (const title of ['See example.uk', 'See münchen.de', 'See örnek。tr', 'See example．com', 'See //localhost/path']) {
    assert.match(checker({ ...witness, title }).errors.join(' '), /URL/i, title);
  }
  assert.equal(checker({ ...witness, title: 'File: Station Ledger' }).ok, true);
});

test('the comparison with merged districts uses the same verification budget', () => {
  const base = checker(witness);
  assert.equal(base.ok, true);
  const existing = Array.from({ length: 3 }, (_, i) => ({ key: 'other' + i, names: new Set() }));
  const tooSmall = checker(witness, witnessSpec, { existing, maxSteps: base.stats.steps });
  assert.equal(tooSmall.ok, false);
  assert.match(tooSmall.errors.join(' '), /work budget/);
  assert.ok(checker(witness, witnessSpec, { existing }).stats.steps > base.stats.steps);
});

test('UTF-8 byte, text, record and coordinate boundaries accept honest maximums', () => {
  const { district, spec } = denseLadder();
  assert.equal(district.stations.length, 24);
  assert.equal(district.segments.length, 48);
  assert.equal(spec.portals.length, 8);
  district.stations[0].name = 'AB';
  district.stations[1].name = 'W'.repeat(31) + '.';
  district.stations.at(-1).id = 's999';
  for (const edge of district.segments) {
    if (edge.from === 's24') edge.from = 's999';
    if (edge.to === 's24') edge.to = 's999';
  }
  district.title = '雪'.repeat(60);
  district.author_note = '🚉'.repeat(200);
  const raw = JSON.stringify(district);
  const padded = raw + ' '.repeat(8192 - Buffer.byteLength(raw));
  const result = checker(padded, spec);
  assert.equal(result.ok, true, result.errors.join(' '));
  assert.equal(result.stats.bytes, 8192);
  assert.equal(result.stats.lines, 6);
  assert.deepEqual([Math.min(...district.stations.map((s) => s.x)), Math.max(...district.stations.map((s) => s.x))], [2, 22]);
  assert.match(checker(padded + ' ', spec).errors.join(' '), /8192/);

  const variants = [
    [{ ...district, title: district.title + '雪' }, /title/],
    [{ ...district, author_note: district.author_note + '🚉' }, /author_note/],
    [{ ...district, stations: [...district.stations, district.stations[0]] }, /hard max 24/],
    [{ ...district, segments: [...district.segments, district.segments[0]] }, /hard max 48/],
  ];
  for (const [bad, reason] of variants) assert.match(checker(bad, spec).errors.join(' '), reason);
});

test('the CLI verifies all file and geometry ceilings with 119 merged districts within 20 seconds', (t) => {
  const path = scratch(t);
  const specs = join(path, 'items');
  const districts = join(path, 'districts');
  mkdirSync(specs);
  mkdirSync(districts);
  const pad = (district) => JSON.stringify(district).padEnd(8192);
  const incoming = denseLadder();
  const prior = denseLadder(4);
  for (let n = 1; n <= 120; n++) {
    const id = 'd' + String(n).padStart(3, '0');
    const suffix = id + '.json';
    const entry = id === 'd004' ? incoming : prior;
    const district = structuredClone(entry.district);
    district.id = id;
    district.stations.forEach((s, i) => { s.name = 'Stop ' + id + ' ' + i; });
    writeFileSync(join(specs, suffix), JSON.stringify({ item_id: id, spec: entry.spec }));
    writeFileSync(join(id === 'd004' ? path : districts, suffix), pad(district));
  }
  const start = performance.now();
  const result = spawnSync(process.execPath, [cli, join(path, 'd004.json'), '--existing', districts, '--specs', specs],
    { encoding: 'utf8', timeout: 20_000 });
  t.diagnostic(`${(performance.now() - start).toFixed(1)} ms with 119 merged files\n${result.stdout.trim()}`);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ACCEPTED: d004 \(24 stations, 48 segments, 6 lines, \d+ transfers, 8 portals\)$/m);
});

test('a high-conflict max-size submission gets a bounded rejection and final verdict', (t) => {
  const path = scratch(t);
  const file = join(path, 'd004.json');
  const dir = join(path, 'specs');
  mkdirSync(dir);
  const { district, spec } = denseLadder();
  for (const station of district.stations) Object.assign(station, { x: 2, y: 2 });
  district.segments.fill({ from: 's1', to: 's2', line: 'red' });
  writeFileSync(join(dir, 'd004.json'), JSON.stringify({ item_id: 'd004', spec }));
  writeFileSync(file, JSON.stringify(district).padEnd(8192));
  const start = performance.now();
  const result = spawnSync(process.execPath, [cli, file, '--specs', dir, '--out', path], { encoding: 'utf8', timeout: 20_000 });
  t.diagnostic(`${(performance.now() - start).toFixed(1)} ms for high-conflict file`);
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.match(result.stdout.trim().split('\n').at(-1), /^REJECTED:.*same position/);
  assert.ok(result.stdout.trim().split('\n').length <= 21);
  assert.equal(JSON.parse(readFileSync(join(path, 'verdict.json'), 'utf8')).accepted, false);
});

test('CLI rejects invalid encodings and accepts the byte ceiling', (t) => {
  const path = scratch(t);
  const file = join(path, 'd004.json');
  const specs = join(path, 'specs');
  const existing = join(path, 'existing');
  mkdirSync(specs);
  mkdirSync(existing);
  writeFileSync(join(specs, 'd004.json'), JSON.stringify({ item_id: 'd004', spec: witnessSpec }));
  const args = [cli, file, '--specs', specs, '--existing', existing];
  const raw = Buffer.from(JSON.stringify(witness));
  const bad = [
    [Buffer.from([0xef, 0xbb, 0xbf]), /byte order mark/],
    [Buffer.from([0xc0, 0xaf]), /UTF-8/],
    [Buffer.from([0xed, 0xa0, 0x80]), /UTF-8/],
    [Buffer.from([0x80]), /UTF-8/],
    [Buffer.from([0x00]), /NUL/],
  ];
  for (const [prefix, reason] of bad) {
    writeFileSync(file, Buffer.concat([prefix, raw]));
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 20_000 });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, reason);
  }
  writeFileSync(file, Buffer.concat([raw, Buffer.from([0xf0, 0x9f])]));
  const truncated = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 20_000 });
  assert.equal(truncated.status, 1);
  assert.match(truncated.stdout, /UTF-8/);
  writeFileSync(file, Buffer.concat([raw, Buffer.alloc(8192 - raw.length, 0x20)]));
  const exact = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 20_000 });
  assert.equal(exact.status, 0);
  assert.match(exact.stdout, /^ACCEPTED: d004/m);
});

test('JSON grammar and the depth ceiling reject malformed input predictably', () => {
  for (const raw of [
    '', 'null', '[]', '{}', '// comment', '{"id":"d004",}', '{"title":"bad\\u12xz"}', '{"title":"bad\\q"}',
    '{"x":01}', '{"x":12.}', '{"x":1e}', '{"x":1e999999}', '{"x":NaN}', '{"id":"d004","\\u0069d":"d004"}',
    '{"__proto__":{}}', '{"constructor":{}}', '{"prototype":{}}', JSON.stringify(witness) + '{}',
  ]) assert.equal(checker(raw).ok, false, raw);
  assert.doesNotMatch(checker('{"unknown":[[[[]]]]}').errors.join(' '), /nesting/);
  for (const depth of [6, 4000]) {
    assert.match(checker('['.repeat(depth) + ']'.repeat(depth)).errors.join(' '), /nesting deeper than 5/);
  }
});

test('schema minimums, endpoint IDs, exact keys and station-name syntax', () => {
  for (const change of [
    (d) => { d.id = 'd000'; }, (d) => { d.id = 'd121'; }, (d) => { d.id = 'd005'; },
    (d) => { d.title = ''; }, (d) => { delete d.title; }, (d) => { d.title = '  '; },
    (d) => { d.author_note = null; }, (d) => { d.stations = []; }, (d) => { d.segments = []; },
    (d) => { d.stations[0].id = 's0'; }, (d) => { d.stations[0].id = 's01'; }, (d) => { d.stations[0].id = 's1000'; },
    (d) => { d.stations[0].id = d.stations[1].id; }, (d) => { d.stations[0].id = 's1\n'; },
    (d) => { d.stations[0].name = 'I'; }, (d) => { d.stations[0].name = 'X'.repeat(33); },
    (d) => { d.stations[0].name = ' Wrong'; }, (d) => { d.stations[0].name = 'Wrong '; },
    (d) => { d.stations[0].name = 'Two  Spaces'; }, (d) => { d.stations[0].name = 'Wrong-'; },
    (d) => { d.stations[0].name = "Wrong'"; }, (d) => { d.stations[0].name = '1 Wrong'; },
    (d) => { d.stations[0].name = 'München'; }, (d) => { d.stations[0].name = '\u202eab'; },
    (d) => { d.stations[0].name = d.stations[1].name.toUpperCase(); },
    (d) => { d.stations[0].x = 1; }, (d) => { d.stations[0].x = 23; }, (d) => { d.stations[0].y = 1.5; },
    (d) => { d.stations[0].y = '18'; }, (d) => { d.stations[0].spec = witnessSpec; },
    (d) => { delete d.stations[0].x; }, (d) => { d.segments[0].line = 'Red'; },
    (d) => { d.segments[0].from = 'p0'; }, (d) => { d.segments[0].to = 'p99'; },
    (d) => { d.segments[0].line = 'orange'; }, (d) => { d.segments[0].to = d.segments[0].from; },
    (d) => { delete d.segments[0].to; }, (d) => { d.segments[0].target = 0; },
    (d) => { d.spec = witnessSpec; },
  ]) {
    const district = structuredClone(witness);
    change(district);
    assert.equal(checker(district).ok, false, change.toString());
  }
  for (const name of ['Ab', "O'Neil", 'Cross-Town', 'St. West', 'West2', 'West.']) {
    const district = structuredClone(witness);
    district.stations[0].name = name;
    district.title = 'X';
    district.author_note = '';
    assert.equal(checker(district).ok, true, name);
  }
});

test('trusted item floors and ceilings decide acceptance at equality and one beyond', () => {
  const good = { ...witnessSpec, min_stations: 5, max_stations: 5, max_segments: 6, min_lines: 2, min_transfers: 1 };
  assert.equal(checker(witness, good).ok, true);
  const cases = [
    [{ min_stations: 6, max_stations: 6 }, /requires 6 to 6/],
    [{ min_stations: 4, max_stations: 4 }, /requires 4 to 4/],
    [{ max_segments: 5 }, /at most 5/],
    [{ min_lines: 3 }, /requires at least 3/],
    [{ min_transfers: 2 }, /requires at least 2/],
  ];
  for (const [limits, reason] of cases) assert.match(checker(witness, { ...good, ...limits }).errors.join(' '), reason);
  for (const id of ['d001', 'd120']) {
    assert.equal(checker({ ...witness, id }, good, { expectedId: id }).ok, true);
  }
});
