// Exact integer geometry, graph verification, and symmetry canonicalization
// for Line Map districts. Node 22 standard library only, zero floating-point
// geometry, deterministic, and explicitly work-budgeted.

export const GRID_SIZE = 24;
export const BORDER_MARGIN = 2;
export const MIN_STATION_SPACING = 2;
export const MAX_STATIONS_HARD = 24;
export const MAX_SEGMENTS_HARD = 48;
export const DEFAULT_MAX_STEPS = 50_000;
export const budgetError = (maxSteps) =>
  `district is too large to verify: exceeded the verification work budget (${maxSteps} steps)`;

export const LINE_COLORS = Object.freeze(['red', 'blue', 'green', 'amber', 'purple', 'teal']);
export const LINE_SET = new Set(LINE_COLORS);
export const SIDES = Object.freeze(['N', 'S', 'E', 'W']);
export const SIDE_SET = new Set(SIDES);

export function portalPoint(portal, gridSize = GRID_SIZE) {
  switch (portal.side) {
    case 'N': return { x: portal.pos, y: 0 };
    case 'S': return { x: portal.pos, y: gridSize };
    case 'W': return { x: 0, y: portal.pos };
    case 'E': return { x: gridSize, y: portal.pos };
    default: throw new Error(`unknown portal side "${portal.side}"`);
  }
}

export function isOctilinear(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return false;
  return dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy);
}

// Signed 2x triangle area (exact integer arithmetic; coordinates <= 24 so |result| <= 1152).
export function orient(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function samePoint(a, b) {
  return a.x === b.x && a.y === b.y;
}

export function onSegmentClosed(a, b, p) {
  if (orient(a, b, p) !== 0) return false;
  return (
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  );
}

export function onSegmentInterior(a, b, p) {
  return onSegmentClosed(a, b, p) && !samePoint(a, p) && !samePoint(b, p);
}

// Returns null if two distinct segments are planarly compatible (disjoint, or meet ONLY at a
// single shared endpoint without overlapping collinearly), otherwise a conflict kind:
// 'duplicate' | 'overlap' | 'crossing' | 'touching'.
export function segmentsConflict(a1, a2, b1, b2) {
  const a1b1 = samePoint(a1, b1);
  const a1b2 = samePoint(a1, b2);
  const a2b1 = samePoint(a2, b1);
  const a2b2 = samePoint(a2, b2);

  if ((a1b1 && a2b2) || (a1b2 && a2b1)) return 'duplicate';

  if (a1b1 || a1b2 || a2b1 || a2b2) {
    let s, u, v;
    if (a1b1) { s = a1; u = a2; v = b2; }
    else if (a1b2) { s = a1; u = a2; v = b1; }
    else if (a2b1) { s = a2; u = a1; v = b2; }
    else { s = a2; u = a1; v = b1; }

    // Rays s->u and s->v overlap iff collinear and pointing in the same direction (dot > 0).
    if (orient(s, u, v) === 0 && (u.x - s.x) * (v.x - s.x) + (u.y - s.y) * (v.y - s.y) > 0) {
      return 'overlap';
    }
    return null;
  }

  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);

  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return 'crossing';
  }
  if (
    onSegmentClosed(a1, a2, b1) ||
    onSegmentClosed(a1, a2, b2) ||
    onSegmentClosed(b1, b2, a1) ||
    onSegmentClosed(b1, b2, a2)
  ) {
    return 'touching';
  }
  return null;
}

export function normalizeName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// All 8 dihedral symmetries (D4: 4 rotations x 2 reflections) of the square [0, N] x [0, N].
function dihedralPoint(x, y, t, n) {
  switch (t) {
    case 0: return [x, y];
    case 1: return [n - y, x];
    case 2: return [n - x, n - y];
    case 3: return [y, n - x];
    case 4: return [n - x, y];
    case 5: return [x, n - y];
    case 6: return [y, x];
    case 7: return [n - y, n - x];
    default: throw new Error('invalid symmetry index');
  }
}

function cmpPoint(a, b) {
  return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
}

// Computes the canonical geometry key across all 8 turns and mirrors of [0, gridSize]^2.
// Ignores station names, station IDs, portal IDs, line colors, segment directions, and array order.
export function canonicalKey(stations, resolvedSegments, gridSize = GRID_SIZE) {
  let best = null;
  for (let t = 0; t < 8; t++) {
    const pts = stations
      .map((s) => dihedralPoint(s.x, s.y, t, gridSize))
      .sort(cmpPoint)
      .map(([x, y]) => `${x},${y}`)
      .join(';');

    const segs = resolvedSegments
      .map((seg) => {
        const p1 = dihedralPoint(seg.p1.x, seg.p1.y, t, gridSize);
        const p2 = dihedralPoint(seg.p2.x, seg.p2.y, t, gridSize);
        const [a, b] = cmpPoint(p1, p2) <= 0 ? [p1, p2] : [p2, p1];
        return [a[0], a[1], b[0], b[1]];
      })
      .sort((u, v) => (u[0] - v[0]) || (u[1] - v[1]) || (u[2] - v[2]) || (u[3] - v[3]))
      .map(([x1, y1, x2, y2]) => `${x1},${y1}-${x2},${y2}`)
      .join(';');

    const key = `S:${pts}|E:${segs}`;
    if (best === null || key < best) best = key;
  }
  return best;
}

// Compare the interior track drawing even if a different item attaches
// different portals or splits a straight stroke at different stops.
function interiorTrackKey(segments, stationById, gridSize) {
  const supports = new Map();
  const compare = (a, b) => a.x - b.x || a.y - b.y;
  for (const { from, to, p1, p2 } of segments) {
    if (!stationById.has(from) || !stationById.has(to)) continue;
    const [start, end] = compare(p1, p2) < 0 ? [p1, p2] : [p2, p1];
    let line;
    if (start.x === end.x) line = `x=${start.x}`;
    else if (start.y === end.y) line = `y=${start.y}`;
    else if (start.y < end.y) line = `x-y=${start.x - start.y}`;
    else line = `x+y=${start.x + start.y}`;
    if (!supports.has(line)) supports.set(line, []);
    supports.get(line).push({ p1: start, p2: end });
  }

  const strokes = [];
  for (const intervals of supports.values()) {
    let stroke = null;
    for (const interval of intervals.sort((a, b) => compare(a.p1, b.p1))) {
      if (stroke && samePoint(stroke.p2, interval.p1)) {
        stroke.p2 = interval.p2;
      } else {
        stroke = interval;
        strokes.push(stroke);
      }
    }
  }
  return canonicalKey([], strokes, gridSize);
}

// Verifies geometry, portals, planarity, whole-graph connectivity, and per-line connectivity.
// Every loop charges an explicit work budget (`maxSteps`).
export function verifyNetwork(stations, segments, portals, { gridSize = GRID_SIZE, maxSteps = DEFAULT_MAX_STEPS } = {}) {
  const errors = [];
  let steps = 0;
  const tick = (n = 1) => {
    steps += n;
    if (steps > maxSteps) return false;
    return true;
  };
  const budgetFail = () => ({
    ok: false,
    reason: 'budget',
    errors: [budgetError(maxSteps)],
    stats: null,
    resolvedSegments: null,
    steps,
  });

  // Build node maps.
  const stationById = new Map();
  for (const s of stations) {
    if (!tick()) return budgetFail();
    stationById.set(s.id, s);
  }
  const portalById = new Map();
  for (const p of portals) {
    if (!tick()) return budgetFail();
    portalById.set(p.id, { ...p, ...portalPoint(p, gridSize) });
  }

  // 1. Station spacing (Chebyshev >= MIN_STATION_SPACING).
  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      if (!tick()) return budgetFail();
      const a = stations[i];
      const b = stations[j];
      const dist = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
      if (dist < MIN_STATION_SPACING) {
        if (dist === 0) {
          errors.push(`stations "${a.id}" and "${b.id}" are at the same position (${a.x}, ${a.y})`);
        } else {
          errors.push(`stations "${a.id}" (${a.x}, ${a.y}) and "${b.id}" (${b.x}, ${b.y}) are too close; keep at least ${MIN_STATION_SPACING} units apart in x or y`);
        }
      }
    }
  }

  // 2. Resolve segment endpoints and check octilinearity + portal attachment rules.
  if (!tick(2 * (stations.length + portals.length))) return budgetFail();
  const resolved = [];
  const portalCounts = new Map(portals.map((p) => [p.id, 0]));
  const adjAll = new Map();
  for (const s of stations) adjAll.set(s.id, []);
  for (const p of portals) adjAll.set(p.id, []);

  const lineAdj = new Map();
  const lineSegCounts = new Map();
  const lineStations = new Map();
  const linePortalCounts = new Map();
  const stationLines = new Map(stations.map((s) => [s.id, new Set()]));

  for (let i = 0; i < segments.length; i++) {
    if (!tick()) return budgetFail();
    const seg = segments[i];
    const fromSt = stationById.get(seg.from);
    const toSt = stationById.get(seg.to);
    const fromP = portalById.get(seg.from);
    const toP = portalById.get(seg.to);

    if (!fromSt && !fromP) {
      errors.push(`segment ${i + 1}: unknown endpoint "${seg.from}"`);
      continue;
    }
    if (!toSt && !toP) {
      errors.push(`segment ${i + 1}: unknown endpoint "${seg.to}"`);
      continue;
    }
    if (seg.from === seg.to) {
      errors.push(`segment ${i + 1}: endpoint "${seg.from}" cannot connect to itself`);
      continue;
    }
    if (fromP && toP) {
      errors.push(`segment ${i + 1}: portal "${seg.from}" cannot connect directly to portal "${seg.to}"; connect each portal to a station`);
      continue;
    }

    const p1 = fromSt ?? fromP;
    const p2 = toSt ?? toP;

    if (!isOctilinear(p1, p2)) {
      errors.push(`segment ${i + 1} (${seg.from} to ${seg.to}): must run horizontally, vertically or at 45 degrees (got dx=${p2.x - p1.x}, dy=${p2.y - p1.y})`);
    }

    // Portal rules: exact line match and perpendicular entry into the tile.
    if (fromP || toP) {
      const portal = fromP ?? toP;
      const station = fromSt ?? toSt;
      portalCounts.set(portal.id, (portalCounts.get(portal.id) ?? 0) + 1);
      if (seg.line !== portal.line) {
        errors.push(`segment ${i + 1}: portal "${portal.id}" requires line "${portal.line}", got "${seg.line}"`);
      }
      if ((portal.side === 'N' || portal.side === 'S') && station.x !== portal.pos) {
        errors.push(`segment ${i + 1}: portal "${portal.id}" (${portal.side} at ${portal.pos}) must enter vertically to a station at x=${portal.pos}, got station "${station.id}" at x=${station.x}`);
      }
      if ((portal.side === 'E' || portal.side === 'W') && station.y !== portal.pos) {
        errors.push(`segment ${i + 1}: portal "${portal.id}" (${portal.side} at ${portal.pos}) must enter horizontally to a station at y=${portal.pos}, got station "${station.id}" at y=${station.y}`);
      }
      linePortalCounts.set(seg.line, (linePortalCounts.get(seg.line) ?? 0) + 1);
    }

    resolved.push({ index: i, from: seg.from, to: seg.to, line: seg.line, p1, p2 });
    adjAll.get(seg.from).push(seg.to);
    adjAll.get(seg.to).push(seg.from);

    if (!lineAdj.has(seg.line)) {
      lineAdj.set(seg.line, new Map());
      lineSegCounts.set(seg.line, 0);
      lineStations.set(seg.line, new Set());
    }
    const la = lineAdj.get(seg.line);
    if (!la.has(seg.from)) la.set(seg.from, []);
    if (!la.has(seg.to)) la.set(seg.to, []);
    la.get(seg.from).push(seg.to);
    la.get(seg.to).push(seg.from);
    lineSegCounts.set(seg.line, lineSegCounts.get(seg.line) + 1);

    if (fromSt) {
      lineStations.get(seg.line).add(fromSt.id);
      stationLines.get(fromSt.id).add(seg.line);
    }
    if (toSt) {
      lineStations.get(seg.line).add(toSt.id);
      stationLines.get(toSt.id).add(seg.line);
    }
  }

  // 3. Every required portal has exact degree 1.
  for (const p of portals) {
    if (!tick()) return budgetFail();
    const c = portalCounts.get(p.id) ?? 0;
    if (c === 0) {
      errors.push(`portal "${p.id}" (${p.side} at ${p.pos}, ${p.line}) is not connected to any station`);
    } else if (c > 1) {
      errors.push(`portal "${p.id}" has ${c} segments attached; each portal must connect to exactly one station`);
    }
  }

  // 4. Planarity: pairwise segment conflict check.
  for (let i = 0; i < resolved.length; i++) {
    for (let j = i + 1; j < resolved.length; j++) {
      if (!tick()) return budgetFail();
      const a = resolved[i];
      const b = resolved[j];
      const conflict = segmentsConflict(a.p1, a.p2, b.p1, b.p2);
      if (conflict === 'duplicate') {
        errors.push(`segments ${a.index + 1} and ${b.index + 1} both connect ${a.from} and ${a.to}; duplicate segments are not allowed`);
      } else if (conflict === 'overlap') {
        errors.push(`segments ${a.index + 1} (${a.from}-${a.to}) and ${b.index + 1} (${b.from}-${b.to}) overlap along the same line`);
      } else if (conflict === 'crossing') {
        errors.push(`segments ${a.index + 1} (${a.from}-${a.to}) and ${b.index + 1} (${b.from}-${b.to}) cross without a station at the crossing`);
      } else if (conflict === 'touching') {
        errors.push(`segments ${a.index + 1} (${a.from}-${a.to}) and ${b.index + 1} (${b.from}-${b.to}) touch or overlap outside a shared station`);
      }
    }
  }

  // 5. Planarity: no station or portal may sit on the interior of any segment.
  const allNodes = [...stations, ...portalById.values()];
  for (const seg of resolved) {
    for (const node of allNodes) {
      if (!tick()) return budgetFail();
      if (node.id === seg.from || node.id === seg.to) continue;
      if (onSegmentInterior(seg.p1, seg.p2, node)) {
        errors.push(`segment ${seg.index + 1} (${seg.from}-${seg.to}) passes through "${node.id}" at (${node.x}, ${node.y}); split the segment at that station`);
      }
    }
  }

  // 6. Whole-district connectivity (BFS from the first portal).
  if (portals.length > 0 && errors.length === 0) {
    const startId = portals[0].id;
    const seen = new Set([startId]);
    const queue = [startId];
    for (let q = 0; q < queue.length; q++) {
      const neighbors = adjAll.get(queue[q]);
      if (!tick(1 + neighbors.length)) return budgetFail();
      for (const nxt of neighbors) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (!tick(stations.length + portals.length)) return budgetFail();
    for (const p of portals) {
      if (!seen.has(p.id)) {
        errors.push(`portal "${p.id}" is not reachable from portal "${startId}"`);
      }
    }
    for (const s of stations) {
      if (!seen.has(s.id)) {
        errors.push(`station "${s.id}" (${s.name}) is not connected to the rail network`);
      }
    }
  }

  // 7. Per-line connectivity and minimum length rules.
  for (const [line, la] of lineAdj.entries()) {
    if (!tick()) return budgetFail();
    const start = la.keys().next().value;
    const seen = new Set([start]);
    const queue = [start];
    for (let q = 0; q < queue.length; q++) {
      const neighbors = la.get(queue[q]);
      if (!tick(1 + neighbors.length)) return budgetFail();
      for (const nxt of neighbors) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (seen.size !== la.size) {
      errors.push(`line "${line}" is split into disconnected pieces; every line color must form one connected route`);
    }

    const segCount = lineSegCounts.get(line) ?? 0;
    const stCount = lineStations.get(line).size;
    const pCount = linePortalCounts.get(line) ?? 0;
    if (segCount < 2) {
      errors.push(`line "${line}" has only ${segCount} segment; every line must have at least 2 segments`);
    }
    if (pCount === 0 && stCount < 3) {
      errors.push(`local line "${line}" serves only ${stCount} stations; a line with no border portal must serve at least 3 stations`);
    } else if (stCount < 2) {
      errors.push(`line "${line}" serves only ${stCount} station; every line must serve at least 2 stations`);
    }
  }

  // Compute transfer stations (stations served by >= 2 distinct lines).
  if (!tick(stationLines.size)) return budgetFail();
  let transfers = 0;
  for (const lines of stationLines.values()) {
    if (lines.size >= 2) transfers++;
  }

  let key = null;
  let interiorKey = null;
  if (errors.length === 0) {
    // Reserve work for transforming, sorting and encoding each fixed-size list.
    const sortUnits = (n) => n * Math.ceil(Math.log2(Math.max(2, n)));
    const pointWork = 2 * stations.length + sortUnits(stations.length);
    const edgeWork = 2 * resolved.length + sortUnits(resolved.length);
    if (!tick(edgeWork + 8 * (2 + pointWork + 2 * edgeWork))) return budgetFail();
    key = canonicalKey(stations, resolved, gridSize);
    interiorKey = interiorTrackKey(resolved, stationById, gridSize);
  }

  return {
    ok: errors.length === 0,
    reason: errors.length === 0 ? 'ok' : 'invalid',
    errors,
    resolvedSegments: resolved,
    canonicalKey: key,
    interiorKey,
    steps,
    stats: {
      stations: stations.length,
      segments: segments.length,
      lines: lineAdj.size,
      transfers,
      portals: portals.length,
      steps,
    },
  };
}
