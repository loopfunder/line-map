// Station name placement for the city map. Pure and deterministic: the same
// district and the same font metrics always give the same layout. The caller
// passes measure(text, size, weight) -> {width, ascent, descent} in map units,
// so the browser can use real canvas metrics and Node tests a fixed table.
import { portalCoords } from './network.js';

export const LABEL_SIZE = 1.22;
export const LABEL_WEIGHT = 700;
export const TAG_SIZE = 1.55;
// measure() reports the font's line box (ascent and descent above and below
// the baseline), which already leaves room above capitals for the halo.
const HALO = 0.19;          // half of the light stroke drawn behind each name
const SPACING = 0.14;       // clear paper kept between two names
const STROKE = 0.39;        // half the width of a drawn rail line
const EDGE = 0.35;          // names stay inside their own district square
const CROSS_OK = 1.6;       // one line passing through a name is tolerable; running along one is not

// Map-style short forms, used only when the full name cannot be placed.
const SHORT = new Map(Object.entries({
  Avenue: 'Ave', Bridge: 'Br', Court: 'Ct', Crescent: 'Cres', East: 'E', Gallery: 'Gal', Garden: 'Gdn',
  Gardens: 'Gdns', Junction: 'Jct', Landing: 'Ldg', Lane: 'Ln', Market: 'Mkt', North: 'N', Place: 'Pl',
  Road: 'Rd', South: 'S', Square: 'Sq', Station: 'Stn', Street: 'St', Terrace: 'Ter', West: 'W', Wharf: 'Whf',
}));

export function abbreviate(name) {
  return name.split(' ').map(word => SHORT.get(word) ?? word).join(' ');
}

export function districtTag(title) {
  return title.length > 18 ? `${title.slice(0, 17)}…` : title;
}

function nodeAt(district, id, gs) {
  const st = district.stations.find(s => s.id === id);
  if (st) return st;
  const p = district.portals?.find(q => q.id === id);
  return p ? portalCoords(p, gs) : null;
}

// Interchanges carry two or more lines; a terminus is where a line ends
// inside the district (exactly one segment of that line meets the station).
export function stationRoles(district) {
  const roles = new Map(district.stations.map(s => [s.id, {lines:new Map(), interchange:false, terminus:false}]));
  for (const seg of district.segments) {
    for (const end of [seg.from, seg.to]) {
      const lines = roles.get(end)?.lines;
      if (lines) lines.set(seg.line, (lines.get(seg.line) ?? 0) + 1);
    }
  }
  for (const role of roles.values()) {
    role.interchange = role.lines.size >= 2;
    role.terminus = [...role.lines.values()].some(n => n === 1) || role.lines.size === 0;
  }
  return roles;
}

const overlaps = (a, b, pad = 0) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;

function circleHits(box, c) {
  const dx = Math.max(box.x0 - c.x, 0, c.x - box.x1);
  const dy = Math.max(box.y0 - c.y, 0, c.y - box.y1);
  return dx * dx + dy * dy < c.r * c.r;
}

// Length of a rail segment inside the box grown by the line's half width.
function crossing(box, [a, b], grow = STROKE) {
  const x0 = box.x0 - grow, x1 = box.x1 + grow, y0 = box.y0 - grow, y1 = box.y1 + grow;
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; }
    else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return (t1 - t0) * Math.hypot(dx, dy);
}

function boxDistance(box, c) {
  return Math.hypot(Math.max(box.x0 - c.x, 0, c.x - box.x1), Math.max(box.y0 - c.y, 0, c.y - box.y1));
}

function segmentNear([a, b], c) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + t * dx - c.x, a.y + t * dy - c.y) < c.r;
}

// Right, left, above, below, then the four diagonals, then above and below
// shifted to start or end at the station.
function candidates(s, reach, w, h) {
  const d = reach, k = reach * 0.72, n = HALO + 0.2;
  return [
    {x0:s.x + d, y0:s.y - h / 2, anchor:'start'},
    {x0:s.x - d - w, y0:s.y - h / 2, anchor:'end'},
    {x0:s.x - w / 2, y0:s.y - d - h, anchor:'middle'},
    {x0:s.x - w / 2, y0:s.y + d, anchor:'middle'},
    {x0:s.x + k, y0:s.y - k - h, anchor:'start'},
    {x0:s.x - k - w, y0:s.y - k - h, anchor:'end'},
    {x0:s.x + k, y0:s.y + k, anchor:'start'},
    {x0:s.x - k - w, y0:s.y + k, anchor:'end'},
    {x0:s.x - n, y0:s.y - d - h, anchor:'start'},
    {x0:s.x + n - w, y0:s.y - d - h, anchor:'end'},
    {x0:s.x - n, y0:s.y + d, anchor:'start'},
    {x0:s.x + n - w, y0:s.y + d, anchor:'end'},
  ].map(c => ({...c, x1:c.x0 + w, y1:c.y0 + h}));
}

/**
 * Returns Map station id -> {text, x, y, anchor, shown, box} in district units
 * (0..grid_size). Shown names never overlap each other, station markers, the
 * district name or the square's edge. Interchanges and termini are placed
 * first; ordinary stops are dropped before them when a district is crowded.
 */
export function placeStationLabels(district, measure, {size = LABEL_SIZE, weight = LABEL_WEIGHT, tag = true} = {}) {
  const gs = district.grid_size ?? 24;
  const roles = stationRoles(district);
  const segments = district.segments.map(seg => [nodeAt(district, seg.from, gs), nodeAt(district, seg.to, gs)])
    .filter(([a, b]) => a && b);
  // Markers grow a little when a route is traced; keep clear of the larger size.
  const markers = district.stations.map(s => ({id:s.id, x:s.x, y:s.y, r:roles.get(s.id).interchange ? 1.32 : 1.0}));
  const blocks = [];
  if (tag) {
    const m = measure(districtTag(district.title), TAG_SIZE, 700);
    blocks.push({x0:0.8 - 0.33, y0:2.1 - m.ascent - 0.33, x1:0.8 + m.width + 0.33, y1:2.1 + m.descent + 0.33});
  }
  const inside = box => box.x0 >= EDGE && box.y0 >= EDGE && box.x1 <= gs - EDGE && box.y1 <= gs - EDGE;
  const placed = [], leaders = [];
  const fits = c => inside(c) && !blocks.some(b => overlaps(c, b))
    && !placed.some(p => overlaps(c, p, SPACING)) && !markers.some(m => circleHits(c, m))
    && !leaders.some(seg => crossing(c, seg, 0.12) > 0)
    && (!c.leader || (!placed.some(p => crossing(p, c.leader, 0.12) > 0)
      && !markers.some(m => m.id !== c.station && segmentNear(c.leader, m))));
  const lineCost = box => segments.reduce((sum, seg) => sum + crossing(box, seg), 0);

  function options(s, text, farther = 0) {
    const m = measure(text, size, weight);
    const w = m.width + 2 * HALO, h = m.ascent + m.descent;
    const own = roles.get(s.id).interchange ? 1.32 : 1.0;
    return candidates(s, own + 0.08 + farther, w, h).map(c => {
      const option = {...c, text, ascent:m.ascent, station:s.id};
      // A name set further out gets a fine leader line back to its station.
      if (farther) {
        const tx = Math.min(Math.max(s.x, c.x0), c.x1), ty = Math.min(Math.max(s.y, c.y0), c.y1);
        const len = Math.hypot(tx - s.x, ty - s.y);
        option.leader = [{x:s.x + (tx - s.x) * (own - 0.3) / len, y:s.y + (ty - s.y) * (own - 0.3) / len}, {x:tx, y:ty}];
      }
      return option;
    });
  }
  const rank = s => {
    const r = roles.get(s.id);
    return r.interchange ? 3 + r.lines.size : r.terminus ? 1 : 0;
  };
  // Keep the space right beside each station still waiting for its name;
  // costs a name less to cross a line than to crowd out an interchange.
  const lineBox = measure('H', size, weight);
  const rowHeight = lineBox.ascent + lineBox.descent;
  const waiting = new Map(district.stations.map(s => {
    const reach = (roles.get(s.id).interchange ? 1.32 : 1.0) + 0.3;
    return [s.id, {x0:s.x - reach, x1:s.x + reach, y0:s.y - reach - rowHeight, y1:s.y + reach + rowHeight,
      weight:rank(s) > 0 ? 3 : 0.5}];
  }));
  // A name that sits nearer another station than its own reads as that
  // station's, unless a leader line says otherwise.
  const ambiguous = c => {
    if (c.leader) return false;
    const station = markers.find(m => m.id === c.station);
    const own = boxDistance(c, station), cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
    const middle = m => Math.hypot(m.x - cx, m.y - cy);
    return markers.some(m => m.id !== c.station && boxDistance(c, m) < own + 0.2 && middle(m) < middle(station));
  };
  function choose(list, limit, loose = false) {
    let best = null, bestScore = Infinity;
    for (const c of list) {
      if (!fits(c) || (!loose && ambiguous(c))) continue;
      const cost = lineCost(c);
      if (cost > limit) continue;
      let score = cost;
      for (const zone of waiting.values()) if (overlaps(c, zone)) score += zone.weight;
      if (score === 0) return c;
      if (score < bestScore) { best = c; bestScore = score; }
    }
    return best;
  }

  const order = district.stations.map((s, i) => ({s, i})).sort((a, b) => rank(b.s) - rank(a.s) || a.i - b.i);
  const result = new Map();
  for (const {s} of order) {
    waiting.delete(s.id);
    const important = rank(s) > 0;
    const short = abbreviate(s.name);
    const texts = short !== s.name ? [s.name, short] : [s.name];
    const full = options(s, s.name);
    // Full name, then the short form; an interchange or terminus may then sit
    // further out on a leader line, and only then across a line.
    const tiers = [[0, CROSS_OK]];
    if (important) {
      tiers.push([0.9, CROSS_OK], [1.8, CROSS_OK], [0, Infinity], [0.9, Infinity], [1.8, Infinity], [0, Infinity, true]);
    }
    let pick = null;
    for (const [farther, limit, loose] of tiers) {
      for (const text of texts) {
        pick = choose(farther || text !== s.name ? options(s, text, farther) : full, limit, loose);
        if (pick) break;
      }
      if (pick) break;
    }
    if (pick) {
      placed.push(pick);
      if (pick.leader) leaders.push(pick.leader);
    }
    // A dropped name still gets a spot for hover and keyboard focus.
    const spot = pick ?? full.find(c => inside(c) && !markers.some(m => circleHits(c, m))) ?? full[2];
    result.set(s.id, toLabel(spot, Boolean(pick)));
  }
  return result;
}

function toLabel(c, shown) {
  const x = c.anchor === 'start' ? c.x0 + HALO : c.anchor === 'end' ? c.x1 - HALO : (c.x0 + c.x1) / 2;
  return {text:c.text, x, y:c.y0 + c.ascent, anchor:c.anchor, shown, leader:shown ? c.leader ?? null : null,
    box:{x0:c.x0, y0:c.y0, x1:c.x1, y1:c.y1}};
}
