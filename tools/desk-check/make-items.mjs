#!/usr/bin/env node
// Generates the 33 work item files in desk/items/ (d001.json to d033.json):
// three seed documentation items (d001 to d003, central Midtown core) and
// thirty open work items in three tiers of ten (d004 to d033).
//
// All 33 districts tile a 7 x 5 city grid (minus harbor corners (0,4) and (6,0)).
// Six city-wide transit lines define matching border portals on every shared seam.
//   node tools/desk-check/make-items.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commissions } from './district-briefs.mjs';
import { GRID_SIZE } from './lib/geometry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ITEMS_DIR = join(ROOT, 'desk', 'items');

// 7 x 5 city grid minus harbor corners (0,4) and (6,0) = 33 districts.
export const CITY_WIDTH = 7;
export const CITY_HEIGHT = 5;

const EXCLUDED = new Set(['0,4', '6,0']);

// Six city-wide transit corridors. Each route is a simple path or simple cycle
// on the city grid with a fixed seam coordinate (`pos` in {6, 12, 18}) so two
// lines crossing the same border are always at least 6 units apart.
const ROUTES = [
  // Crimson Line (red): East-West main trunk + west/east outer hooks
  { line: 'red', pos: 12, closed: false, path: [[0,0],[0,1],[0,2],[1,2],[2,2],[3,2],[4,2],[5,2],[6,2],[6,3],[6,4]] },
  // Harbor Line (blue): North-South main trunk + north/south hooks
  { line: 'blue', pos: 12, closed: false, path: [[1,0],[2,0],[3,0],[3,1],[3,2],[3,3],[3,4],[4,4],[5,4]] },
  // Gold Line (amber): Central ring loop around the downtown core
  { line: 'amber', pos: 18, closed: true, path: [[1,1],[2,1],[3,1],[4,1],[5,1],[5,2],[5,3],[4,3],[3,3],[2,3],[1,3],[1,2]] },
  // Park Line (green): North-West & South-West corridor
  { line: 'green', pos: 6, closed: false, path: [[0,0],[1,0],[1,1],[2,1],[2,2],[2,3],[2,4],[1,4],[1,3],[0,3],[0,2],[0,1]] },
  // Civic Line (purple): South-West to North-East crosstown corridor
  { line: 'purple', pos: 6, closed: false, path: [[2,4],[3,4],[3,3],[3,2],[4,2],[4,1],[4,0],[5,0],[5,1],[6,1],[6,2]] },
  // Canal Line (teal): North-Midtown to South-East harbor corridor
  { line: 'teal', pos: 18, closed: false, path: [[2,0],[2,1],[2,2],[3,2],[4,2],[4,3],[4,4],[5,4],[6,4]] },
];

const SIDE_ORDER = { N: 0, E: 1, S: 2, W: 3 };

function computeCityPortals() {
  const cells = new Map();
  for (let y = 0; y < CITY_HEIGHT; y++) {
    for (let x = 0; x < CITY_WIDTH; x++) {
      const k = `${x},${y}`;
      if (!EXCLUDED.has(k)) cells.set(k, { x, y, portals: [] });
    }
  }
  const seamUsed = new Set();
  for (const r of ROUTES) {
    const pts = r.closed ? [...r.path, r.path[0]] : r.path;
    const visited = new Set(r.path.map(([x, y]) => `${x},${y}`));
    if (visited.size !== r.path.length) throw new Error(`route ${r.line} repeats a cell`);
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      const c1 = cells.get(`${x1},${y1}`);
      const c2 = cells.get(`${x2},${y2}`);
      if (!c1 || !c2) throw new Error(`route ${r.line} leaves city grid`);
      if (Math.abs(x1 - x2) + Math.abs(y1 - y2) !== 1) throw new Error(`route ${r.line} jumps non-adjacent cells`);
      let s1, s2;
      if (x2 === x1 + 1) { s1 = 'E'; s2 = 'W'; }
      else if (x2 === x1 - 1) { s1 = 'W'; s2 = 'E'; }
      else if (y2 === y1 + 1) { s1 = 'S'; s2 = 'N'; }
      else { s1 = 'N'; s2 = 'S'; }
      const k1 = `${x1},${y1}:${s1}:${r.pos}`;
      const k2 = `${x2},${y2}:${s2}:${r.pos}`;
      if (seamUsed.has(k1) || seamUsed.has(k2)) throw new Error(`portal collision at ${k1}`);
      seamUsed.add(k1);
      seamUsed.add(k2);
      c1.portals.push({ side: s1, pos: r.pos, line: r.line });
      c2.portals.push({ side: s2, pos: r.pos, line: r.line });
    }
  }

  for (const cell of cells.values()) {
    cell.portals.sort((a, b) => (SIDE_ORDER[a.side] - SIDE_ORDER[b.side]) || (a.pos - b.pos) || a.line.localeCompare(b.line));
    cell.portals = cell.portals.map((p, idx) => ({ id: `p${idx + 1}`, ...p }));
  }
  return cells;
}

const TIER_CONFIG = {
  1: {
    tier: 'starter', points: 1, min_stations: 7, max_stations: 10, max_segments: 16, min_lines: 2, min_transfers: 1,
    min_span: 10, min_loops: 0,
    effort: { minutes: 10, model: 'light', why: 'Plot two portal approaches and fit a second line around one interchange, then check the bends and clearance.' },
  },
  2: {
    tier: 'standard', points: 3, min_stations: 8, max_stations: 14, max_segments: 22, min_lines: 2, min_transfers: 2,
    min_span: 12, min_loops: 1,
    effort: { minutes: 20, model: 'standard', why: 'Plan an alternate path between interchanges, then revise its angles to keep the circuit clear of through traffic.' },
  },
  3: {
    tier: 'showcase', points: 6, min_stations: 9, max_stations: 18, max_segments: 28, min_lines: 3, min_transfers: 3,
    min_span: 12, min_loops: 1,
    effort: { minutes: 35, model: 'heavy', why: 'Fit three or more routes around a circuit and check each angled approach for crossings at several transfer platforms.' },
  },
};

// Fixed assignment of the 33 cells to d001..d033:
// - Seeds: d001 (2,2), d002 (3,2), d003 (4,2) — Midtown Central Core
// - Tier 1 (10 items, d004..d013): all 10 two-portal outer districts
// - Tier 2 (10 items, d014..d023): 6 three-portal districts + 4 four-portal outer-ring districts
// - Tier 3 (10 items, d024..d033): 8 four-portal inner-ring districts + 2 six-portal major hubs
const ASSIGNMENTS = [
  // Seeds (d001..d003)
  { id: 'd001', cell: '2,2', tier: 3 },
  { id: 'd002', cell: '3,2', tier: 3 },
  { id: 'd003', cell: '4,2', tier: 3 },
  // Tier 1: Starter (1 point, 2 portals each)
  { id: 'd004', cell: '0,0', tier: 1 },
  { id: 'd005', cell: '3,0', tier: 1 },
  { id: 'd006', cell: '4,0', tier: 1 },
  { id: 'd007', cell: '5,0', tier: 1 },
  { id: 'd008', cell: '6,1', tier: 1 },
  { id: 'd009', cell: '0,3', tier: 1 },
  { id: 'd010', cell: '5,3', tier: 1 },
  { id: 'd011', cell: '6,3', tier: 1 },
  { id: 'd012', cell: '1,4', tier: 1 },
  { id: 'd013', cell: '6,4', tier: 1 },
  // Tier 2: Standard (3 points, 3 to 4 portals)
  { id: 'd014', cell: '1,0', tier: 2 },
  { id: 'd015', cell: '2,0', tier: 2 },
  { id: 'd016', cell: '0,1', tier: 2 },
  { id: 'd017', cell: '2,4', tier: 2 },
  { id: 'd018', cell: '5,4', tier: 2 },
  { id: 'd019', cell: '6,2', tier: 2 },
  { id: 'd020', cell: '0,2', tier: 2 },
  { id: 'd021', cell: '3,4', tier: 2 },
  { id: 'd022', cell: '4,4', tier: 2 },
  { id: 'd023', cell: '1,1', tier: 2 },
  // Tier 3: Showcase (6 points, 4 to 6 portals)
  { id: 'd024', cell: '1,2', tier: 3 },
  { id: 'd025', cell: '1,3', tier: 3 },
  { id: 'd026', cell: '2,3', tier: 3 },
  { id: 'd027', cell: '3,1', tier: 3 },
  { id: 'd028', cell: '4,1', tier: 3 },
  { id: 'd029', cell: '4,3', tier: 3 },
  { id: 'd030', cell: '5,1', tier: 3 },
  { id: 'd031', cell: '5,2', tier: 3 },
  { id: 'd032', cell: '2,1', tier: 3 },
  { id: 'd033', cell: '3,3', tier: 3 },
];

function portalSummary(portals) {
  return portals.map((p) => `${p.id} (${p.side} at ${p.pos}, ${p.line})`).join(', ');
}

function makeItem(id, cell, tierNum) {
  const cfg = TIER_CONFIG[tierNum];
  const slotPath = `districts/${id}.json`;
  const distinctPortalLines = new Set(cell.portals.map((p) => p.line)).size;
  const spec = {
    grid_x: cell.x,
    grid_y: cell.y,
    grid_size: GRID_SIZE,
    portals: cell.portals.map((p) => ({ ...p })),
    min_stations: cfg.min_stations,
    max_stations: cfg.max_stations,
    max_segments: cfg.max_segments,
    min_lines: Math.max(cfg.min_lines, distinctPortalLines),
    min_transfers: cfg.min_transfers,
    min_axes: 3,
    min_span: cfg.min_span,
    min_loops: cfg.min_loops,
    min_distance: 15,
  };
  const [title, summary] = commissions[id];
  const needs = [
    `Connect all ${spec.portals.length} marked portals perpendicularly on their assigned lines.`,
    `Place ${spec.min_stations} to ${spec.max_stations} named stations and draw at most ${spec.max_segments} segments.`,
    `Connect at least ${spec.min_lines} lines through at least ${spec.min_transfers} transfer ${spec.min_transfers === 1 ? 'station' : 'stations'}.`,
    `Use at least ${spec.min_axes} track axes between stations and span at least ${spec.min_span} units in both width and height.`,
    ...(spec.min_loops ? [`Build at least ${spec.min_loops} independent circuit in the district network.`] : []),
    'Keep the network planar and connected. Give every stop a name unique across the city.',
    `Keep at least ${spec.min_distance}% drawing distance from every accepted district and Harbor Point, including turns and mirrors.`,
  ];
  const detail = { summary, tier: cfg.tier, effort: { ...cfg.effort }, preview: `thumbs/slot-${id}.svg`, needs };
  const brief = [
    `${title} is a ${cfg.tier} commission at city cell (${cell.x}, ${cell.y}). ${summary}`,
    `Mark these entries on your 24 × 24 grid before drawing the routes. ${portalSummary(spec.portals)}.`,
    needs.join(' '),
    'Use whole-number station coordinates from 2 to 22. Keep stations at least two units apart in x or y. Connect each line with horizontal, vertical or 45-degree track.',
    `Follow docs/FORMAT.md and docs/QUALITY.md. Check your design with node tools/desk-check/local.mjs ${slotPath}`,
    `Submit one file at ${slotPath} and title the pull request exactly ${id}.`,
  ].join('\n\n');
  const acceptance = [
    `The ${cfg.tier} district at ${slotPath} must fit within 8,192 bytes and pass the format check.`,
    ...needs,
    `Run node tools/desk-check/local.mjs ${slotPath} and look for ACCEPTED on the final line.`,
  ].join(' ');

  return {
    item_id: id,
    title,
    detail,
    brief,
    acceptance,
    slot_path: slotPath,
    check_kind: 'auto',
    points: cfg.points,
    depends_on: [],
    spec,
  };
}

export function buildAllItems() {
  const cells = computeCityPortals();
  if (ASSIGNMENTS.length !== cells.size) {
    throw new Error(`expected ${cells.size} assignments, got ${ASSIGNMENTS.length}`);
  }
  const seenCells = new Set();
  const items = [];
  for (const a of ASSIGNMENTS) {
    const cell = cells.get(a.cell);
    if (!cell) throw new Error(`unknown cell ${a.cell}`);
    if (seenCells.has(a.cell)) throw new Error(`duplicate cell ${a.cell}`);
    seenCells.add(a.cell);
    items.push(makeItem(a.id, cell, a.tier));
  }
  return items;
}

function main() {
  mkdirSync(ITEMS_DIR, { recursive: true });
  const items = buildAllItems();
  for (const item of items) {
    writeFileSync(join(ITEMS_DIR, `${item.item_id}.json`), `${JSON.stringify(item, null, 2)}\n`);
  }
  console.log(`wrote ${items.length} item files to desk/items/`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
