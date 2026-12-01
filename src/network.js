// Pure transit network stitcher, shortest-route planner, and screen-reader
// describer for Line Map. Runs in the browser and in Node tests with zero
// dependencies.

export const LINE_META = Object.freeze({
  red: { label: 'Crimson Line', color: '#c82829' },
  blue: { label: 'Harbor Line', color: '#1b5fa8' },
  green: { label: 'Park Line', color: '#1e7e46' },
  amber: { label: 'Gold Line', color: '#c77708' },
  purple: { label: 'Civic Line', color: '#75389c' },
  teal: { label: 'Canal Line', color: '#0e7c7e' },
});

export const LINE_ORDER = Object.freeze(['red', 'blue', 'green', 'amber', 'purple', 'teal']);

const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };
const DELTA = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };

export function portalCoords(portal, gridSize = 24) {
  if (portal.side === 'N') return { x: portal.pos, y: 0 };
  if (portal.side === 'S') return { x: portal.pos, y: gridSize };
  if (portal.side === 'W') return { x: 0, y: portal.pos };
  return { x: gridSize, y: portal.pos };
}

export function stationKey(districtId, stationId) {
  return `${districtId}:${stationId}`;
}

// Stitches all merged districts into one city-wide transit graph.
// Adjacent districts whose border portals match (opposite side, same pos, same line)
// are joined seamlessly across the seam into one direct cross-district hop.
export function buildCityGraph(districts) {
  const byCell = new Map();
  const byId = new Map();
  for (const d of districts) {
    byCell.set(`${d.grid_x},${d.grid_y}`, d);
    byId.set(d.id, d);
  }

  const stations = new Map(); // stationKey -> { key, districtId, districtTitle, id, name, x, y, worldX, worldY, lines: Set }
  const adj = new Map(); // stationKey -> [{ to, line, segments: [{ districtId, segIndex }] }]
  const portalConnections = new Map(); // `${districtId}:${portalId}` -> { neighborId, neighborPortalId }

  // Index stations and map each portal to its attached station + segment index.
  const portalToStation = new Map(); // `${districtId}:${portalId}` -> { stationKey, line, segIndex }
  for (const d of districts) {
    const gs = d.grid_size ?? 24;
    const portalIds = new Set(d.portals.map((p) => p.id));
    for (const s of d.stations) {
      const key = stationKey(d.id, s.id);
      stations.set(key, {
        key,
        districtId: d.id,
        districtTitle: d.title,
        id: s.id,
        name: s.name,
        x: s.x,
        y: s.y,
        worldX: d.grid_x * gs + s.x,
        worldY: d.grid_y * gs + s.y,
        lines: new Set(),
      });
      adj.set(key, []);
    }

    d.segments.forEach((seg, segIndex) => {
      const fromIsPortal = portalIds.has(seg.from);
      const toIsPortal = portalIds.has(seg.to);
      if (fromIsPortal && !toIsPortal) {
        const sk = stationKey(d.id, seg.to);
        stations.get(sk)?.lines.add(seg.line);
        portalToStation.set(`${d.id}:${seg.from}`, { stationKey: sk, line: seg.line, segIndex });
      } else if (toIsPortal && !fromIsPortal) {
        const sk = stationKey(d.id, seg.from);
        stations.get(sk)?.lines.add(seg.line);
        portalToStation.set(`${d.id}:${seg.to}`, { stationKey: sk, line: seg.line, segIndex });
      } else if (!fromIsPortal && !toIsPortal) {
        const a = stationKey(d.id, seg.from);
        const b = stationKey(d.id, seg.to);
        stations.get(a)?.lines.add(seg.line);
        stations.get(b)?.lines.add(seg.line);
        adj.get(a)?.push({ to: b, line: seg.line, segments: [{ districtId: d.id, segIndex }] });
        adj.get(b)?.push({ to: a, line: seg.line, segments: [{ districtId: d.id, segIndex }] });
      }
    });
  }

  // Stitch matching portals across adjacent built districts.
  for (const d of districts) {
    for (const p of d.portals) {
      const [dx, dy] = DELTA[p.side];
      const neighbor = byCell.get(`${d.grid_x + dx},${d.grid_y + dy}`);
      if (!neighbor) continue;
      const np = neighbor.portals.find((q) => q.side === OPPOSITE[p.side] && q.pos === p.pos && q.line === p.line);
      if (!np) continue;
      portalConnections.set(`${d.id}:${p.id}`, { neighborId: neighbor.id, neighborTitle: neighbor.title, neighborPortalId: np.id });
      const here = portalToStation.get(`${d.id}:${p.id}`);
      const there = portalToStation.get(`${neighbor.id}:${np.id}`);
      if (here && there) {
        adj.get(here.stationKey)?.push({
          to: there.stationKey,
          line: p.line,
          segments: [
            { districtId: d.id, segIndex: here.segIndex },
            { districtId: neighbor.id, segIndex: there.segIndex },
          ],
        });
      }
    }
  }

  return { stations, adj, portalConnections, byId, byCell };
}

// Finds the best route between two station keys using Dijkstra over (stationKey, currentLine).
// Minimizes transfers first, then the number of station hops.
export function findRoute(graph, startKey, endKey) {
  if (!graph.stations.has(startKey) || !graph.stations.has(endKey)) return null;
  if (startKey === endKey) {
    return {
      stationKeys: [startKey],
      legs: [],
      stops: 0,
      transfers: 0,
      segments: [],
      districts: [graph.stations.get(startKey).districtId],
    };
  }

  // State key: `${stationKey}|${line}` where line is '' at the origin.
  const dist = new Map();
  const prev = new Map();
  const queue = [];
  const compareCost = (a, b) => a.transfers - b.transfers || a.stops - b.stops;

  const startState = `${startKey}|`;
  const start = { state: startState, station: startKey, line: '', transfers: 0, stops: 0 };
  dist.set(startState, start);
  queue.push(start);

  let bestEndState = null;

  while (queue.length > 0) {
    let minIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (compareCost(queue[i], queue[minIdx]) < 0) minIdx = i;
    }
    const cur = queue.splice(minIdx, 1)[0];
    if (cur !== dist.get(cur.state)) continue;
    if (cur.station === endKey) {
      bestEndState = cur.state;
      break;
    }

    for (const edge of graph.adj.get(cur.station) ?? []) {
      const nextState = `${edge.to}|${edge.line}`;
      const next = {
        state: nextState,
        station: edge.to,
        line: edge.line,
        transfers: cur.transfers + Number(cur.line !== '' && cur.line !== edge.line),
        stops: cur.stops + 1,
      };
      const best = dist.get(nextState);
      if (!best || compareCost(next, best) < 0) {
        dist.set(nextState, next);
        prev.set(nextState, { fromState: cur.state, fromStation: cur.station, toStation: edge.to, line: edge.line, segments: edge.segments });
        queue.push(next);
      }
    }
  }

  if (!bestEndState) return null;

  const hops = [];
  let cursor = bestEndState;
  while (prev.has(cursor)) {
    const step = prev.get(cursor);
    hops.push(step);
    cursor = step.fromState;
  }
  hops.reverse();

  const stationKeys = [startKey, ...hops.map((h) => h.toStation)];
  const segments = hops.flatMap((h) => h.segments);

  // Group consecutive hops on the same line into readable legs.
  const legs = [];
  for (const h of hops) {
    const last = legs.at(-1);
    if (last && last.line === h.line) {
      last.to = h.toStation;
      last.stops += 1;
      last.stationKeys.push(h.toStation);
    } else {
      legs.push({ line: h.line, from: h.fromStation, to: h.toStation, stops: 1, stationKeys: [h.fromStation, h.toStation] });
    }
  }

  const districtIds = [];
  for (const sk of stationKeys) {
    const did = graph.stations.get(sk).districtId;
    if (districtIds.at(-1) !== did) districtIds.push(did);
  }

  return {
    stationKeys,
    legs,
    stops: hops.length,
    transfers: Math.max(0, legs.length - 1),
    segments,
    districts: districtIds,
  };
}

export function describeCity(districts) {
  if (districts.length === 0) return 'No districts have been built yet.';
  const totalStations = districts.reduce((sum, d) => sum + d.stations.length, 0);
  const totalSegments = districts.reduce((sum, d) => sum + d.segments.length, 0);
  const names = districts.map((d) => `${d.title} (${d.id}) at column ${d.grid_x + 1}, row ${d.grid_y + 1} with ${d.stations.length} stations`);
  return `City rail map with ${districts.length} connected ${districts.length === 1 ? 'district' : 'districts'}, ${totalStations} stations, and ${totalSegments} track segments. Districts: ${names.join('; ')}.`;
}

export function describeDistrict(district) {
  const lineNames = [...new Set(district.segments.map((s) => LINE_META[s.line]?.label ?? s.line))];
  const stDesc = district.stations.map((s) => `${s.name} at (${s.x}, ${s.y})`).join(', ');
  const pDesc = district.portals.map((p) => `${p.side} border at ${p.pos} on ${LINE_META[p.line]?.label ?? p.line}`).join(', ');
  return `District ${district.title} (${district.id}) at city cell (${district.grid_x}, ${district.grid_y}). ${district.stations.length} stations, ${district.segments.length} segments, lines: ${lineNames.join(', ')}. Border portals: ${pDesc}. Stations: ${stDesc}.`;
}
