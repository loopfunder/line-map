// Independent cross-check of the core geometry, planarity, connectivity, and
// symmetry checker.
//
// The production checker (tools/desk-check/lib/geometry.mjs) uses exact integer
// cross-product orientation tests and ray dot-products. This test implements a
// completely separate, brute-force oracle built directly from docs/FORMAT.md:
//
// Because every valid octilinear segment has integer endpoints on [0, 24]^2 and
// slope in {0, inf, +1, -1}, every possible crossing of two octilinear segments
// lies on the doubled half-integer lattice [0, 48]^2 (coordinates 2x, 2y).
// Stepping along every segment on that 48 x 48 lattice independently proves
// planarity (including half-integer X-crossings, T-junctions, collinear overlaps,
// duplicate edges, and stations lying on segment interiors) without sharing a
// single geometric helper with geometry.mjs.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { verifyNetwork, canonicalKey, GRID_SIZE, LINE_COLORS } from '../tools/desk-check/lib/geometry.mjs';
import { checkDistrict, loadSpec } from '../tools/desk-check/district.mjs';

// --- Independent brute-force oracle (zero code shared with geometry.mjs) ---

function oraclePortalXY(p) {
  if (p.side === 'N') return [p.pos, 0];
  if (p.side === 'S') return [p.pos, 24];
  if (p.side === 'W') return [0, p.pos];
  return [24, p.pos];
}

function oracleVerify(stations, segments, portals) {
  const stMap = new Map(stations.map((s) => [s.id, [s.x, s.y]]));
  const pMap = new Map(portals.map((p) => [p.id, oraclePortalXY(p)]));
  const pMeta = new Map(portals.map((p) => [p.id, p]));

  // 1. Station spacing (Chebyshev >= 2).
  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      const dx = Math.abs(stations[i].x - stations[j].x);
      const dy = Math.abs(stations[i].y - stations[j].y);
      if (Math.max(dx, dy) < 2) return { ok: false, why: 'spacing' };
    }
  }

  // 2. Endpoint existence, octilinearity, portal degree=1, color, perpendicularity.
  const portalDeg = new Map(portals.map((p) => [p.id, 0]));
  const doubledOwner = new Map(); // "2x,2y" -> { kind: 'interior', segIdx } | { kind: 'endpoint', nodeId }
  const stationDoubled = new Map(stations.map((s) => [`${s.x * 2},${s.y * 2}`, s.id]));
  const portalDoubled = new Map(portals.map((p) => {
    const [x, y] = oraclePortalXY(p);
    return [`${x * 2},${y * 2}`, p.id];
  }));
  const seenUndirected = new Set();

  const adj = new Map([...stations.map((s) => [s.id, []]), ...portals.map((p) => [p.id, []])]);
  const byLine = new Map(); // line -> { nodes: Set, adj: Map, segs: number, portals: number, stations: Set }
  const stLines = new Map(stations.map((s) => [s.id, new Set()]));

  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx];
    const a = stMap.get(seg.from) ?? pMap.get(seg.from);
    const b = stMap.get(seg.to) ?? pMap.get(seg.to);
    if (!a || !b) return { ok: false, why: 'unknown-endpoint' };
    if (seg.from === seg.to) return { ok: false, why: 'self-loop' };
    if (pMeta.has(seg.from) && pMeta.has(seg.to)) return { ok: false, why: 'portal-to-portal' };

    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return { ok: false, why: 'zero-len' };
    if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) return { ok: false, why: 'not-octilinear' };

    // Portal checks
    for (const [endId, otherId] of [[seg.from, seg.to], [seg.to, seg.from]]) {
      const pm = pMeta.get(endId);
      if (!pm) continue;
      portalDeg.set(endId, portalDeg.get(endId) + 1);
      if (seg.line !== pm.line) return { ok: false, why: 'portal-line' };
      const [sx, sy] = stMap.get(otherId);
      if ((pm.side === 'N' || pm.side === 'S') && sx !== pm.pos) return { ok: false, why: 'portal-angle' };
      if ((pm.side === 'E' || pm.side === 'W') && sy !== pm.pos) return { ok: false, why: 'portal-angle' };
    }

    // Duplicate undirected edge check
    const ek = seg.from < seg.to ? `${seg.from}|${seg.to}` : `${seg.to}|${seg.from}`;
    if (seenUndirected.has(ek)) return { ok: false, why: 'duplicate-edge' };
    seenUndirected.add(ek);

    // Brute-force doubled-lattice rasterization: step from 2*a to 2*b in unit steps of (sgn(dx), sgn(dy)).
    // Every interior lattice point (k = 1 .. steps-1) MUST be completely unoccupied (neither another
    // segment's interior nor any station/portal)!
    const stepX = Math.sign(dx);
    const stepY = Math.sign(dy);
    const halfSteps = 2 * Math.max(Math.abs(dx), Math.abs(dy));
    for (let k = 1; k < halfSteps; k++) {
      const hx = a[0] * 2 + stepX * k;
      const hy = a[1] * 2 + stepY * k;
      const cell = `${hx},${hy}`;
      if (stationDoubled.has(cell) || portalDoubled.has(cell)) {
        return { ok: false, why: 'node-on-interior' };
      }
      if (doubledOwner.has(cell)) {
        return { ok: false, why: 'crossing-or-overlap' };
      }
      doubledOwner.set(cell, idx);
    }

    adj.get(seg.from).push(seg.to);
    adj.get(seg.to).push(seg.from);

    if (!byLine.has(seg.line)) {
      byLine.set(seg.line, { nodes: new Set(), adj: new Map(), segs: 0, portals: 0, stations: new Set() });
    }
    const L = byLine.get(seg.line);
    L.segs++;
    L.nodes.add(seg.from);
    L.nodes.add(seg.to);
    if (!L.adj.has(seg.from)) L.adj.set(seg.from, []);
    if (!L.adj.has(seg.to)) L.adj.set(seg.to, []);
    L.adj.get(seg.from).push(seg.to);
    L.adj.get(seg.to).push(seg.from);
    if (pMeta.has(seg.from) || pMeta.has(seg.to)) L.portals++;
    if (stMap.has(seg.from)) { L.stations.add(seg.from); stLines.get(seg.from).add(seg.line); }
    if (stMap.has(seg.to)) { L.stations.add(seg.to); stLines.get(seg.to).add(seg.line); }
  }

  for (const p of portals) {
    if (portalDeg.get(p.id) !== 1) return { ok: false, why: 'portal-degree' };
  }

  // Whole-graph BFS from portals[0]
  if (portals.length > 0) {
    const start = portals[0].id;
    const vis = new Set([start]);
    const stack = [start];
    while (stack.length) {
      const u = stack.pop();
      for (const v of adj.get(u) ?? []) {
        if (!vis.has(v)) { vis.add(v); stack.push(v); }
      }
    }
    if (vis.size !== stations.length + portals.length) return { ok: false, why: 'disconnected' };
  }

  // Per-line connectivity and length
  for (const L of byLine.values()) {
    const first = [...L.nodes][0];
    const vis = new Set([first]);
    const stack = [first];
    while (stack.length) {
      const u = stack.pop();
      for (const v of L.adj.get(u) ?? []) {
        if (!vis.has(v)) { vis.add(v); stack.push(v); }
      }
    }
    if (vis.size !== L.nodes.size) return { ok: false, why: 'split-line' };
    if (L.segs < 2) return { ok: false, why: 'short-line' };
    if (L.portals === 0 && L.stations.size < 3) return { ok: false, why: 'short-local-line' };
    if (L.stations.size < 2) return { ok: false, why: 'few-line-stations' };
  }

  let transfers = 0;
  for (const set of stLines.values()) if (set.size >= 2) transfers++;

  return {
    ok: true,
    stats: {
      stations: stations.length,
      segments: segments.length,
      lines: byLine.size,
      transfers,
      portals: portals.length,
    },
  };
}

// Deterministic PRNG for reproducible fuzzing.
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Generates a valid random small district (using a 2-portal or 4-portal template),
// then optionally applies a random mutation (crossing, half-integer crossing,
// overlap, station-on-segment, angle tilt, color split, disconnect, spacing violation).
function generateCase(rand, mutate) {
  const portals = rand() < 0.5
    ? [{ id: 'p1', side: 'W', pos: 12, line: 'red' }, { id: 'p2', side: 'E', pos: 12, line: 'red' }]
    : [{ id: 'p1', side: 'N', pos: 12, line: 'blue' }, { id: 'p2', side: 'S', pos: 12, line: 'blue' }];
  const horiz = portals[0].side === 'W';
  const mainLine = portals[0].line;
  const altLine = horiz ? 'blue' : 'red';

  const pickInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const a = pickInt(3, 7);
  const b = pickInt(10, 14);
  const c = pickInt(17, 21);

  const pt = (along, perp) => (horiz ? { x: along, y: perp } : { x: perp, y: along });

  // Choose two branch points off the main trunk at either 90 deg or 45 deg
  const d1 = pickInt(3, 6);
  const d2 = pickInt(3, 6);
  const diag1 = rand() < 0.5 ? (rand() < 0.5 ? d1 : -d1) : 0;
  const diag2 = rand() < 0.5 ? (rand() < 0.5 ? d2 : -d2) : 0;

  const s1 = { id: 's1', name: 'One', ...pt(a, 12) };
  const s2 = { id: 's2', name: 'Two', ...pt(b, 12) };
  const s3 = { id: 's3', name: 'Three', ...pt(c, 12) };
  const s4 = { id: 's4', name: 'Four', ...pt(b + diag1, 12 - d1) };
  const s5 = { id: 's5', name: 'Five', ...pt(b + diag2, 12 + d2) };
  const stations = [s1, s2, s3, s4, s5];
  const segments = [
    { from: 'p1', to: 's1', line: mainLine },
    { from: 's1', to: 's2', line: mainLine },
    { from: 's2', to: 's3', line: mainLine },
    { from: 's3', to: 'p2', line: mainLine },
    { from: 's4', to: 's2', line: altLine },
    { from: 's2', to: 's5', line: altLine },
  ];

  // Optionally add an extra valid diagonal or orthogonal station
  if (rand() < 0.5) {
    const ext = pickInt(2, 4);
    const cand = pt(b + diag1, 12 - d1 - ext);
    if (cand.x >= 2 && cand.x <= 22 && cand.y >= 2 && cand.y <= 22) {
      stations.push({ id: 's6', name: 'Six', ...cand });
      segments.push({ from: 's4', to: 's6', line: altLine });
    }
  }

  if (mutate) {
    const kind = Math.floor(rand() * 11);
    if (kind === 0) {
      // Half-integer diagonal crossing: add 3x3 square diagonals
      const x0 = 6, y0 = 6;
      stations.push(
        { id: 's7', name: 'X1', x: x0, y: y0 },
        { id: 's8', name: 'X2', x: x0 + 3, y: y0 },
        { id: 's9', name: 'X3', x: x0, y: y0 + 3 },
        { id: 's10', name: 'X4', x: x0 + 3, y: y0 + 3 },
      );
      segments.push(
        { from: 's7', to: 's10', line: 'green' },
        { from: 's8', to: 's9', line: 'green' },
      );
    } else if (kind === 1) {
      // Integer crossing without station
      segments.push({ from: 's1', to: 's3', line: 'amber' });
    } else if (kind === 2) {
      // T-junction / station on segment interior
      const midAlong = Math.floor((a + b) / 2);
      if (midAlong - a >= 2 && b - midAlong >= 2) {
        stations.push({ id: 's7', name: 'Mid', ...pt(midAlong, 12) });
        segments.push({ from: 's7', to: 's4', line: 'purple' });
      } else {
        segments.push({ from: 's1', to: 's3', line: 'purple' });
      }
    } else if (kind === 3) {
      // Non-octilinear segment
      stations[4].x = Math.min(22, stations[4].x + 1);
      stations[4].y = Math.min(22, stations[4].y + 2);
    } else if (kind === 4) {
      // Duplicate segment on another line
      segments.push({ from: 's2', to: 's1', line: 'teal' });
    } else if (kind === 5) {
      // Split line color
      segments[1].line = 'purple';
    } else if (kind === 6) {
      // Wrong portal color
      segments[0].line = altLine;
    } else if (kind === 7) {
      // Extra disconnected station
      stations.push({ id: 's7', name: 'Island', x: 20, y: 20 });
    } else if (kind === 8) {
      // Portal angle tilt
      if (horiz) stations[0].y = 14;
      else stations[0].x = 14;
    } else if (kind === 9) {
      // Station spacing violation (1 unit apart)
      stations.push({ id: 's7', name: 'Near', x: s1.x + 1, y: s1.y });
      segments.push({ from: 's1', to: 's7', line: 'teal' });
    } else {
      // Direct portal-to-portal shortcut
      segments.push({ from: 'p1', to: 'p2', line: mainLine });
    }
  }

  return { stations, segments, portals };
}

test('every seed district in districts/ agrees between verifyNetwork and the independent doubled-lattice oracle', () => {
  const dir = new URL('../districts/', import.meta.url);
  const specsDir = new URL('../desk/items/', import.meta.url).pathname;
  const names = readdirSync(dir).filter((n) => /^d[0-9]{3}\.json$/.test(n)).sort();
  assert.ok(names.length >= 3);
  for (const name of names) {
    const id = name.slice(0, 4);
    const data = JSON.parse(readFileSync(new URL(`../districts/${name}`, import.meta.url), 'utf8'));
    const spec = loadSpec(specsDir, id);
    const got = verifyNetwork(data.stations, data.segments, spec.portals);
    const exp = oracleVerify(data.stations, data.segments, spec.portals);
    assert.equal(got.ok, true, `${name}: checker failed`);
    assert.equal(exp.ok, true, `${name}: oracle failed (${exp.why})`);
    assert.deepEqual(
      { stations: got.stats.stations, segments: got.stats.segments, lines: got.stats.lines, transfers: got.stats.transfers, portals: got.stats.portals },
      exp.stats,
      name,
    );
  }
});

test('on 600 generated small districts (both valid and mutated invalid), verifyNetwork agrees 100% with the independent rasterization oracle', () => {
  const rand = makeRng(20261201);
  let validCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < 600; i++) {
    const mutate = i >= 250;
    const c = generateCase(rand, mutate);
    const got = verifyNetwork(c.stations, c.segments, c.portals);
    const exp = oracleVerify(c.stations, c.segments, c.portals);

    assert.equal(
      got.ok,
      exp.ok,
      `case ${i} (mutate=${mutate}): checker=${got.ok} (${got.errors.join('; ')}) vs oracle=${exp.ok} (${exp.why})\n${JSON.stringify(c)}`,
    );

    if (exp.ok) {
      validCount++;
      assert.deepEqual(
        { stations: got.stats.stations, segments: got.stats.segments, lines: got.stats.lines, transfers: got.stats.transfers, portals: got.stats.portals },
        exp.stats,
        `case ${i}: stats mismatch`,
      );
    } else {
      invalidCount++;
    }
  }

  // Must exercise plenty of both accepted and rejected cases.
  assert.ok(validCount >= 200, `expected >= 200 valid cases, got ${validCount}`);
  assert.ok(invalidCount >= 300, `expected >= 300 invalid cases, got ${invalidCount}`);
});

test('canonicalKey is strictly invariant under all 8 dihedral symmetries (D4) and permutations across 100 random valid layouts', () => {
  const rand = makeRng(9912345);
  // Independent D4 transforms written explicitly by matrix multiplication around center (12, 12)
  const d4 = [
    (x, y) => [x, y],
    (x, y) => [24 - y, x],
    (x, y) => [24 - x, 24 - y],
    (x, y) => [y, 24 - x],
    (x, y) => [24 - x, y],
    (x, y) => [x, 24 - y],
    (x, y) => [y, x],
    (x, y) => [24 - y, 24 - x],
  ];

  let checked = 0;
  while (checked < 100) {
    const c = generateCase(rand, false);
    const r = verifyNetwork(c.stations, c.segments, c.portals);
    if (!r.ok) continue;
    const baseKey = r.canonicalKey;

    for (const fn of d4) {
      const tStations = [...c.stations]
        .reverse()
        .map((s) => {
          const [tx, ty] = fn(s.x, s.y);
          return { ...s, x: tx, y: ty };
        });
      const tResolved = [...r.resolvedSegments]
        .reverse()
        .map((seg) => {
          const [x1, y1] = fn(seg.p1.x, seg.p1.y);
          const [x2, y2] = fn(seg.p2.x, seg.p2.y);
          // Swap p1/p2 to verify orientation invariance too
          return { p1: { x: x2, y: y2 }, p2: { x: x1, y: y1 } };
        });
      const tKey = canonicalKey(tStations, tResolved, GRID_SIZE);
      assert.equal(tKey, baseKey, `symmetry mismatch on case ${checked}`);
    }
    checked++;
  }
  assert.equal(checked, 100);
});

test('hand-made adversarial cases for every rejection rule agree between checkDistrict and oracle', () => {
  const spec = {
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

  const adversarial = [
    // 1. Half-integer diagonal X-crossing at (13.5, 13.5)
    {
      name: 'half-integer X-crossing',
      stations: [
        { id: 's1', name: 'Alpha One', x: 6, y: 12 },
        { id: 's2', name: 'Alpha Two', x: 12, y: 12 },
        { id: 's3', name: 'Alpha Three', x: 15, y: 12 },
        { id: 's4', name: 'Alpha Four', x: 18, y: 12 },
        { id: 's5', name: 'Alpha Five', x: 15, y: 15 },
        { id: 's6', name: 'Alpha Six', x: 12, y: 15 },
      ],
      segments: [
        { from: 'p1', to: 's1', line: 'red' },
        { from: 's1', to: 's2', line: 'red' },
        { from: 's2', to: 's3', line: 'red' },
        { from: 's3', to: 's4', line: 'red' },
        { from: 's4', to: 'p2', line: 'red' },
        { from: 's2', to: 's5', line: 'blue' },
        { from: 's5', to: 's6', line: 'blue' },
        { from: 's6', to: 's3', line: 'blue' },
      ],
    },
    // 2. Collinear nested overlap sharing s1 in same East direction
    {
      name: 'collinear nested overlap',
      stations: [
        { id: 's1', name: 'Beta One', x: 6, y: 12 },
        { id: 's2', name: 'Beta Two', x: 12, y: 12 },
        { id: 's3', name: 'Beta Three', x: 18, y: 12 },
        { id: 's4', name: 'Beta Four', x: 12, y: 6 },
      ],
      segments: [
        { from: 'p1', to: 's1', line: 'red' },
        { from: 's1', to: 's2', line: 'red' },
        { from: 's1', to: 's3', line: 'blue' },
        { from: 's3', to: 'p2', line: 'red' },
        { from: 's4', to: 's2', line: 'blue' },
      ],
    },
    // 3. T-junction touching at an interior point without a station
    {
      name: 'T-junction without station',
      stations: [
        { id: 's1', name: 'Gamma One', x: 6, y: 12 },
        { id: 's2', name: 'Gamma Two', x: 18, y: 12 },
        { id: 's3', name: 'Gamma Three', x: 12, y: 12 },
        { id: 's4', name: 'Gamma Four', x: 12, y: 6 },
        { id: 's5', name: 'Gamma Five', x: 12, y: 18 },
      ],
      segments: [
        { from: 'p1', to: 's1', line: 'red' },
        { from: 's1', to: 's2', line: 'red' },
        { from: 's2', to: 'p2', line: 'red' },
        { from: 's4', to: 's3', line: 'blue' },
        { from: 's3', to: 's5', line: 'blue' },
      ],
    },
    // 4. Split color trick to fabricate fake transfer stations
    {
      name: 'split line color trick',
      stations: [
        { id: 's1', name: 'Delta One', x: 4, y: 12 },
        { id: 's2', name: 'Delta Two', x: 10, y: 12 },
        { id: 's3', name: 'Delta Three', x: 16, y: 12 },
        { id: 's4', name: 'Delta Four', x: 20, y: 12 },
      ],
      segments: [
        { from: 'p1', to: 's1', line: 'red' },
        { from: 's1', to: 's2', line: 'blue' },
        { from: 's2', to: 's3', line: 'blue' },
        { from: 's3', to: 's4', line: 'red' },
        { from: 's4', to: 'p2', line: 'red' },
      ],
    },
    // 5. 1-segment local spur to fabricate a fake transfer
    {
      name: '1-segment local spur',
      stations: [
        { id: 's1', name: 'Echo One', x: 6, y: 12 },
        { id: 's2', name: 'Echo Two', x: 12, y: 12 },
        { id: 's3', name: 'Echo Three', x: 18, y: 12 },
        { id: 's4', name: 'Echo Four', x: 12, y: 6 },
      ],
      segments: [
        { from: 'p1', to: 's1', line: 'red' },
        { from: 's1', to: 's2', line: 'red' },
        { from: 's2', to: 's3', line: 'red' },
        { from: 's3', to: 'p2', line: 'red' },
        { from: 's2', to: 's4', line: 'green' },
      ],
    },
    // 6. Disconnected local loop
    {
      name: 'disconnected local loop',
      stations: [
        { id: 's1', name: 'Fox One', x: 6, y: 12 },
        { id: 's2', name: 'Fox Two', x: 18, y: 12 },
        { id: 's3', name: 'Fox Three', x: 6, y: 6 },
        { id: 's4', name: 'Fox Four', x: 12, y: 6 },
        { id: 's5', name: 'Fox Five', x: 18, y: 6 },
      ],
      segments: [
        { from: 'p1', to: 's1', line: 'red' },
        { from: 's1', to: 's2', line: 'red' },
        { from: 's2', to: 'p2', line: 'red' },
        { from: 's3', to: 's4', line: 'blue' },
        { from: 's4', to: 's5', line: 'blue' },
      ],
    },
  ];

  for (const c of adversarial) {
    const doc = JSON.stringify({ id: 'd004', title: c.name, stations: c.stations, segments: c.segments });
    const r = checkDistrict(doc, { expectedId: 'd004', spec });
    const o = oracleVerify(c.stations, c.segments, spec.portals);
    assert.equal(r.ok, false, `checker should reject ${c.name}`);
    assert.equal(o.ok, false, `oracle should reject ${c.name}`);
  }
});

test('all 6 LINE_COLORS are accepted by verifyNetwork', () => {
  for (const color of LINE_COLORS) {
    const alt = LINE_COLORS.find((c) => c !== color);
    const portals = [
      { id: 'p1', side: 'W', pos: 12, line: color },
      { id: 'p2', side: 'E', pos: 12, line: color },
    ];
    const stations = [
      { id: 's1', name: 'A', x: 6, y: 12 },
      { id: 's2', name: 'B', x: 12, y: 12 },
      { id: 's3', name: 'C', x: 18, y: 12 },
      { id: 's4', name: 'D', x: 12, y: 6 },
      { id: 's5', name: 'E', x: 12, y: 18 },
    ];
    const segments = [
      { from: 'p1', to: 's1', line: color },
      { from: 's1', to: 's2', line: color },
      { from: 's2', to: 's3', line: color },
      { from: 's3', to: 'p2', line: color },
      { from: 's4', to: 's2', line: alt },
      { from: 's2', to: 's5', line: alt },
    ];
    assert.equal(verifyNetwork(stations, segments, portals).ok, true, color);
    assert.equal(oracleVerify(stations, segments, portals).ok, true, color);
  }
});
