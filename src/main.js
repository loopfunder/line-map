import {
  LINE_META,
  LINE_ORDER,
  portalCoords,
  stationKey,
  buildCityGraph,
  findRoute,
  describeCity,
  describeDistrict,
} from './network.js';
import { sampleCity, sampleDistricts } from './samples.js';

import { LiveMap, desk, readDesk, claimUrl, stateLabel, handle, relative, poll } from './live.js';
import { playback } from './replay.js';
import { presence } from './presence.js';
import { countLine, countParts, readBoard } from './count-line.js';
import { placeStationLabels, districtTag, LABEL_SIZE, LABEL_WEIGHT } from './labels.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Real font metrics from a canvas in the map's own font, measured at the very
// size the map draws (system fonts change their spacing with size), in map
// units. Results are cached per name, so a redraw does no new measuring.
let metricsContext = null;
const measured = new Map();
function measureLabel(text, size, weight) {
  const key = weight + '|' + size + '|' + text;
  let metrics = measured.get(key);
  if (!metrics) {
    metricsContext ??= document.createElement('canvas').getContext('2d');
    metricsContext.font = weight + ' ' + size + 'px system-ui, sans-serif';
    const m = metricsContext.measureText(text);
    // The font's own line box, as the drawn text's box reports it.
    metrics = {width:m.width, ascent:m.fontBoundingBoxAscent || size * 0.97, descent:m.fontBoundingBoxDescent || size * 0.24};
    if (!(m.width > 0)) {
      // A browser that will not measure tiny canvas text: scale a large
      // measurement and allow the wider spacing small system text uses.
      metricsContext.font = weight + ' 100px system-ui, sans-serif';
      metrics.width = metricsContext.measureText(text).width * size / 100 * 1.25;
    }
    measured.set(key, metrics);
  }
  return metrics;
}
// One layout per district object: the same data always gives the same names.
const labelLayouts = new WeakMap();
function cityLabels(district) {
  let layout = labelLayouts.get(district);
  if (!layout) {
    layout = placeStationLabels(district, measureLabel);
    labelLayouts.set(district, layout);
  }
  return layout;
}

function isDistrictId(id) {
  return typeof id === 'string' && /^d[0-9]{3}$/.test(id)
    && Number(id.slice(1)) >= 1 && Number(id.slice(1)) <= 120;
}

function validText(value, limit) {
  return typeof value === 'string' && [...value].length <= limit;
}

function validateDistrictEntry(entry) {
  if (!entry || !isDistrictId(entry.id) || !validText(entry.title, 60) || !entry.title.trim()) return false;
  if (entry.author !== undefined && typeof entry.author !== 'string') return false;
  if (entry.author_note !== undefined && !validText(entry.author_note, 200)) return false;
  if (!Number.isInteger(entry.grid_x) || !Number.isInteger(entry.grid_y)) return false;
  if (!Array.isArray(entry.stations) || !Array.isArray(entry.segments) || !Array.isArray(entry.portals)) return false;
  if (entry.stations.length === 0 || entry.segments.length === 0) return false;
  return true;
}

export async function loadNetwork(fetchIndex = fetch, previous = null, signal = AbortSignal.timeout(8000)) {
  try {
    const response = await fetchIndex('./districts/index.json', {cache:'no-cache', signal});
    if (!response.ok) throw new Error('Index unavailable');
    const data = await response.json();
    if (!Array.isArray(data?.districts)) throw new Error('Invalid index');

    const ids = new Set();
    const districts = data.districts.map((entry) => {
      if (!validateDistrictEntry(entry) || ids.has(entry.id)) {
        throw new Error('Invalid district entry');
      }
      ids.add(entry.id);
      return entry;
    });

    const city = data.city && Number.isInteger(data.city.width) && Number.isInteger(data.city.height)
      ? data.city
      : sampleCity;

    return { districts, city, fallback: false };
  } catch {
    return previous ?? { districts: sampleDistricts, city: sampleCity, fallback: true };
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

export function districtPermalink(href, id) {
  const url = new URL(href);
  url.search = '';
  url.hash = id;
  return url.href;
}

function renderAuthor(byline, author) {
  byline.replaceChildren();
  const hasHandle = author && /^[a-z0-9-]+$/i.test(author) && author !== 'unknown';
  const name = author?.startsWith('~') ? author.slice(1) : author;
  byline.hidden = false;
  if (!name || name === 'unknown') {
    byline.textContent = 'Contributor not recorded';
    return;
  }

  const attribution = el(hasHandle ? 'a' : 'span', null, name);
  if (hasHandle) attribution.href = `https://github.com/${author}`;
  byline.append(el('span', null, 'By '), attribution);
}

function resolveNodeCoords(district, id) {
  const gs = district.grid_size ?? 24;
  const st = district.stations.find((s) => s.id === id);
  if (st) return { x: st.x, y: st.y };
  const p = district.portals.find((q) => q.id === id);
  if (p) return portalCoords(p, gs);
  return null;
}

function stationLinesMap(district) {
  const map = new Map(district.stations.map((s) => [s.id, new Set()]));
  for (const seg of district.segments) {
    map.get(seg.from)?.add(seg.line);
    map.get(seg.to)?.add(seg.line);
  }
  return map;
}

// Reuse the half-grid search rings across every station and district redraw.
// Build outer rings only if a crowded group exhausts the nearer positions.
const offsetRings = new Map();
function numberOffsets(radius) {
  if (offsetRings.has(radius)) return offsetRings.get(radius);
  const offsets = [];
  for (let delta = -radius; delta <= radius; delta += 0.5) {
    offsets.push({x:delta, y:-radius}, {x:delta, y:radius});
    if (Math.abs(delta) < radius) offsets.push({x:-radius, y:delta}, {x:radius, y:delta});
  }
  offsets.sort((a,b) => (a.x*a.x + a.y*a.y) - (b.x*b.x + b.y*b.y)
    || a.y-b.y || a.x-b.x);
  offsetRings.set(radius, offsets);
  return offsets;
}

// Number boxes are uniform because every detail-map label is two digits.
// Try nearby positions first, keeping room for the glyphs and their light halo.
function districtNumberPositions(district, linesByStation) {
  const size = district.grid_size ?? 24;
  const halfWidth = 0.94, halfHeight = 0.92;
  const markers = district.stations.map(s => ({
    x:s.x, y:s.y, radius:linesByStation.get(s.id).size >= 2 ? 1.06 : 0.79,
  }));
  for (const portal of district.portals) {
    markers.push({...portalCoords(portal, size), radius:0.86});
  }
  const placed = [];
  for (const station of district.stations) {
    let position;
    // Each published district is 24 units square. Bound work on malformed data.
    for (let radius = 1.5; !position && radius <= Math.min(size,24); radius += 0.5) {
      for (const delta of numberOffsets(radius)) {
        const x = station.x + delta.x, y = station.y + delta.y;
        if (x < halfWidth || y < halfHeight || x > size-halfWidth || y > size-halfHeight) continue;
        if (placed.some(p => p && Math.abs(p.x-x) < 2*halfWidth && Math.abs(p.y-y) < 2*halfHeight)) continue;
        const clear = markers.every(m => {
          const dx = Math.max(Math.abs(m.x-x)-halfWidth, 0);
          const dy = Math.max(Math.abs(m.y-y)-halfHeight, 0);
          return dx*dx + dy*dy > m.radius*m.radius;
        });
        if (clear) {
          position = {x,y};
          break;
        }
      }
    }
    placed.push(position);
  }
  return placed;
}

function drawDistrictInto(group, district, {
  ox = 0,
  oy = 0,
  showGrid = false,
  showLabels = true,
  showDistrictTag = false,
  routeSegSet = null,
  routeStationSet = null,
  onStationClick = null,
  portalLinks = null,
} = {}) {
  const gs = district.grid_size ?? 24;
  const linesByStation = stationLinesMap(district);

  // Tile background and crisp border.
  group.append(svgEl('rect', {
    x: ox, y: oy, width: gs, height: gs,
    fill: '#fdfbf6',
    stroke: '#141414',
    'stroke-width': showGrid ? 0.25 : 0.18,
    'stroke-opacity': showGrid ? 0.45 : 0.22,
  }));

  if (showGrid) {
    for (let g = 2; g <= gs - 2; g += 2) {
      group.append(svgEl('line', { x1: ox + g, y1: oy, x2: ox + g, y2: oy + gs, stroke: '#141414', 'stroke-opacity': 0.07, 'stroke-width': 0.1 }));
      group.append(svgEl('line', { x1: ox, y1: oy + g, x2: ox + gs, y2: oy + g, stroke: '#141414', 'stroke-opacity': 0.07, 'stroke-width': 0.1 }));
    }
  }

  // Draw rail segments.
  district.segments.forEach((seg, idx) => {
    const a = resolveNodeCoords(district, seg.from);
    const b = resolveNodeCoords(district, seg.to);
    if (!a || !b) return;
    const color = LINE_META[seg.line]?.color ?? '#141414';
    const isRoute = routeSegSet?.has(`${district.id}:${idx}`);
    const dimmed = routeSegSet && routeSegSet.size > 0 && !isRoute;

    if (isRoute) {
      group.append(svgEl('line', {
        x1: ox + a.x, y1: oy + a.y, x2: ox + b.x, y2: oy + b.y,
        stroke: '#141414',
        'stroke-width': 1.55,
        'stroke-linecap': 'round',
        'stroke-opacity': 0.9,
      }));
    }

    group.append(svgEl('line', {
      x1: ox + a.x, y1: oy + a.y, x2: ox + b.x, y2: oy + b.y,
      stroke: color,
      'stroke-width': isRoute ? 0.95 : (showGrid ? 0.85 : 0.78),
      'stroke-linecap': 'round',
      'stroke-opacity': dimmed ? 0.25 : 1,
    }));
  });

  // Draw border portal ticks in single-district view.
  if (showGrid) {
    for (const p of district.portals) {
      const pt = portalCoords(p, gs);
      const color = LINE_META[p.line]?.color ?? '#141414';
      const conn = portalLinks?.get(`${district.id}:${p.id}`);
      const pGroup = svgEl('g', conn ? { class: 'map-station-node', tabindex: '0', role: 'link', 'aria-label': `Jump to neighbor ${conn.neighborTitle} via ${p.id}` } : {});
      pGroup.append(svgEl('rect', {
        x: ox + pt.x - 0.55,
        y: oy + pt.y - 0.55,
        width: 1.1,
        height: 1.1,
        fill: color,
        stroke: '#fdfbf6',
        'stroke-width': 0.2,
      }));
      if (conn) {
        const go = () => { window.location.hash = conn.neighborId; };
        pGroup.addEventListener('click', go);
        pGroup.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); }
        });
      }
      group.append(pGroup);
    }
  }

  const numbers = showGrid && showLabels ? districtNumberPositions(district, linesByStation) : null;
  const names = !showGrid && showLabels ? cityLabels(district) : null;
  const leaderLayer = numbers ? svgEl('g', {'aria-hidden':'true', 'pointer-events':'none'}) : null;
  if (leaderLayer) group.append(leaderLayer);
  // Draw stations.
  for (const [index, s] of district.stations.entries()) {
    const sk = stationKey(district.id, s.id);
    const lines = linesByStation.get(s.id) ?? new Set();
    const isTransfer = lines.size >= 2;
    const isRoute = routeStationSet?.has(sk);
    const dimmed = routeStationSet && routeStationSet.size > 0 && !isRoute;
    const primaryLine = [...lines][0];
    const lineColor = LINE_META[primaryLine]?.color ?? '#141414';

    const node = svgEl('g', onStationClick
      ? { class: 'map-station-node', tabindex: '0', role: 'button', 'data-station-key': sk, 'aria-label': `${s.name} in ${district.title}` }
      : {class:showDistrictTag ? 'atlas-station' : undefined});

    const name = names?.get(s.id);
    if (onStationClick && name?.shown) node.classList.add('named-stop');
    if (name?.leader) {
      const [a, b] = name.leader;
      node.append(svgEl('line', {class:'label-leader', x1:ox + a.x, y1:oy + a.y, x2:ox + b.x, y2:oy + b.y,
        stroke:'#545047', 'stroke-width':0.11, 'pointer-events':'none'}));
    }

    const number = numbers?.[index];
    if (number && Math.hypot(number.x-s.x, number.y-s.y) > 2.4) {
      leaderLayer.append(svgEl('line', {x1:ox+s.x, y1:oy+s.y, x2:ox+number.x, y2:oy+number.y,
        stroke:'#545047', 'stroke-width':0.09, 'pointer-events':'none'}));
    }
    if (isTransfer) {
      node.append(svgEl('circle', {
        cx: ox + s.x,
        cy: oy + s.y,
        r: isRoute ? 1.05 : 0.88,
        fill: '#fdfbf6',
        stroke: '#141414',
        'stroke-width': isRoute ? 0.45 : 0.36,
        opacity: dimmed ? 0.35 : 1,
      }));
    } else {
      node.append(svgEl('circle', {
        cx: ox + s.x,
        cy: oy + s.y,
        r: isRoute ? 0.8 : 0.62,
        fill: '#fdfbf6',
        stroke: lineColor,
        'stroke-width': 0.34,
        opacity: dimmed ? 0.35 : 1,
      }));
    }

    if (showLabels) {
      node.append(svgEl('title', {}, s.name));
      const labelY = s.y <= 4 ? oy + s.y + 2.05 : oy + s.y - 1.25;
      const anchor = s.x <= 4 ? 'start' : s.x >= gs - 4 ? 'end' : 'middle';
      const labelX = anchor === 'start' ? ox + s.x - 0.3 : anchor === 'end' ? ox + s.x + 0.3 : ox + s.x;
      node.append(svgEl('text', {
        x: number ? ox+number.x : name ? ox + name.x : labelX,
        y: number ? oy+number.y+0.4 : name ? oy + name.y : labelY,
        'text-anchor': number ? 'middle' : name ? name.anchor : anchor,
        textLength: number ? 1.42 : undefined,
        lengthAdjust: number ? 'spacingAndGlyphs' : undefined,
        fill: '#141414',
        stroke: '#fdfbf6',
        'stroke-width': 0.38,
        'paint-order': 'stroke',
        'font-size': showGrid ? 1.15 : name ? LABEL_SIZE : 1.02,
        'font-weight': isTransfer || isRoute || name ? LABEL_WEIGHT : 550,
        'font-family': 'system-ui, sans-serif',
        opacity: dimmed ? 0.35 : 1,
      }, showGrid ? String(index + 1).padStart(2, '0') : name ? name.text : s.name));
    }

    if (onStationClick) {
      const handle = () => onStationClick(sk);
      node.addEventListener('click', (ev) => { ev.stopPropagation(); handle(); });
      node.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); handle(); }
      });
    }
    group.append(node);
  }
  if (showDistrictTag) {
    group.append(svgEl('text', {
      x: ox + 0.8, y: oy + 2.1, fill: '#545047',
      'font-size': 1.55, 'font-weight': 700, 'font-family': 'system-ui, sans-serif',
      stroke: '#fdfbf6', 'stroke-width': 0.65, 'stroke-linejoin': 'round',
      'paint-order': 'stroke', 'pointer-events': 'none',
    }, districtTag(district.title)));
  }
}

function renderPreviewSvg(district) {
  const gs = district.grid_size ?? 24;
  const svg = svgEl('svg', { viewBox: `-1 -1 ${gs + 2} ${gs + 2}`, 'aria-hidden': 'true' });
  drawDistrictInto(svg, district, { showGrid: false, showLabels: false });
  return svg;
}

function renderDistrictSvg(district, portalLinks) {
  const gs = district.grid_size ?? 24;
  const svg = svgEl('svg', { viewBox: `-1.5 -1.5 ${gs + 3} ${gs + 3}` });
  drawDistrictInto(svg, district, { showGrid: true, showLabels: true, portalLinks });
  return svg;
}

function builtBounds(districts, city) {
  const gs = city.grid_size ?? 24;
  if (districts.length === 0) return { x: 0, y: 0, w: city.width * gs, h: city.height * gs };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const d of districts) {
    minX = Math.min(minX, d.grid_x * gs);
    minY = Math.min(minY, d.grid_y * gs);
    maxX = Math.max(maxX, (d.grid_x + 1) * gs);
    maxY = Math.max(maxY, (d.grid_y + 1) * gs);
  }
  const pad = 4;
  return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
}

function cityBounds(city) {
  const gs = city.grid_size ?? 24;
  const pad = 4;
  return { x: -pad, y: -pad, w: city.width * gs + pad * 2, h: city.height * gs + pad * 2 };
}

export function panViewBox(start, viewport, dx, dy) {
  // SVG's default xMidYMid meet fits both axes with one uniform scale.
  const scale = Math.min(viewport.width / start.w, viewport.height / start.h);
  if (scale === 0) return start;
  return { ...start, x: start.x - dx / scale, y: start.y - dy / scale };
}

function thumbnail(path) {
  const img = el('img');
  img.src = `./${path}`;
  img.alt = '';
  img.loading = 'lazy';
  return img;
}

function slotCard(slot, row = null, selected = false) {
  const { detail } = slot;
  const card = el(selected ? 'article' : 'li', 'slot-card');
  card.dataset.card = slot.id;
  if (!selected) card.id = `slot-${slot.id}`;
  const preview = el('div', 'slot-preview');
  preview.append(thumbnail(detail.preview));
  const copy = el('div', 'slot-copy');
  const effort = detail.effort;
  copy.append(
    el('p', 'card-kicker', `${slot.id} · cell (${slot.grid_x}, ${slot.grid_y})`),
    el('h3', 'card-title', slot.title),
    el('p', 'slot-effort', `${detail.tier} · ${effort.minutes} min · ${effort.model} effort`),
    el('p', 'slot-summary', detail.summary),
  );
  const requirements = el('details', 'slot-brief');
  const list = el('ul');
  list.append(...detail.needs.map(need => el('li', null, need)));
  requirements.append(el('summary', null, 'Read the requirements'), list, el('p', null, effort.why));
  if (selected) copy.querySelector('h3').id = 'slot-title';
  const status = el('p', 'slot-effort', stateLabel(row));
  const join = el('a', 'slot-join', 'Claim this spot');
  join.href = claimUrl(slot.id);
  copy.append(requirements);
  if (row) copy.append(status);
  else copy.append(el('h4', 'slot-how', 'How it works'),
    el('p', null, 'Reserve this district on the board and give the instructions to your agent.'), join);
  card.append(preview, copy);
  return card;
}

export function describeServices(district, portalConnections) {
  const lines = stationLinesMap(district);
  const services = [];
  for (const line of LINE_ORDER) {
    const served = district.stations.filter(s => lines.get(s.id).has(line));
    if (!served.length) continue;
    const transfers = served.filter(s => lines.get(s.id).size > 1).map(s => s.name);
    const exits = district.portals.filter(p => p.line === line).map(p => {
      const neighbor = portalConnections.get(`${district.id}:${p.id}`)?.neighborTitle;
      return neighbor ? `${p.side} to ${neighbor}` : `${p.side} border`;
    });
    services.push({
      line, stops: served.length,
      borders: exits.length ? exits.join(' · ') : 'District local',
      connections: transfers.length ? `Change at ${transfers.join(', ')}.` : 'Single-line stops throughout.',
    });
  }
  return services;
}

function districtCard(district, fallback) {
  const card = el('li', 'district-card');
  const link = el('a', 'district-link');
  link.href = `#${district.id}`;

  const preview = el('div', 'preview');
  preview.setAttribute('aria-hidden', 'true');
  if (fallback) preview.append(renderPreviewSvg(district));
  else preview.append(thumbnail(`thumbs/${district.id}.svg`));

  const summary = el('div', 'card-summary');
  const stCount = district.stats?.stations ?? district.stations.length;
  const lineCount = district.stats?.lines ?? new Set(district.segments.map((s) => s.line)).size;
  const trCount = district.stats?.transfers ?? 0;

  summary.append(
    el('p', 'card-kicker', `${district.id} · cell (${district.grid_x}, ${district.grid_y})`),
    el('h3', 'card-title', district.title),
    el('p', 'card-stats', `${stCount} stations · ${lineCount} lines · ${trCount} ${trCount === 1 ? 'transfer' : 'transfers'}`),
  );

  const author = el('p', 'byline card-author');
  renderAuthor(author, district.author);
  link.append(preview, summary);
  card.append(link, author);
  return { card, link };
}

function needsKeystrokes(target) {
  return target instanceof HTMLElement
    && (target.isContentEditable || target.matches('input, select, textarea'));
}

async function mount() {
  const get = (id) => document.getElementById(id);
  const networkView = get('network-view');
  const districtView = get('district-view');
  const cityMapStage = get('city-map');
  const cityMapDesc = get('city-map-description');
  const legend = get('line-legend');
  const districtList = get('district-list');
  const districtRegister = get('district-register');
  const openRegister = get('open-register');
  const fromSelect = get('route-from');
  const toSelect = get('route-to');
  const routeResult = get('route-result');

  const districtKicker = get('district-kicker');
  const districtTitle = get('district-title');
  const districtAuthor = get('district-author');
  const districtNote = get('district-note');
  const districtStats = get('district-stats');
  const districtMapStage = get('district-map');
  const districtDesc = get('district-description');
  const stationList = get('station-list');
  const portalList = get('portal-list');
  const statusMessage = get('status-message');

  const world = new LiveMap();
  world.publish(await loadNetwork());
  let {city, fallback} = world.index;
  let districts = world.districts(), graph = buildCityGraph(districts);
  const inspect = get('inspect'), tierSelect = get('slot-tier');
  const dialog = get('slot-dialog');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let selectedSlot, replayFrame, slotSignature, worldSignature, markerSignature;
  let announcementStates = new Map(), deskOnline = false;
  let highlights = new Set(), visitors = [], visitorsWanted = !reduced.matches;
  let replaying = false, leaving = false;
  const marker = id => fallback ? null : world.marker(id);
  // One count line from the desk board read at page load (and again when a new
  // contributor's piece is published); without it, only the built part shows.
  const words = {built_one:'district', built_many:'districts', item_one:'district slot', item_many:'district slots'};
  const founders = new Set(['d001','d002','d003']);
  let board = null, boardAsked = 0;
  function askBoard() {
    boardAsked = Date.now();
    readBoard('line-map').then(next => {
      board = next;
      if (!replaying) renderHeader();
      slotSignature = null;
      renderSlots();
    }).catch(() => {});
  }
  function renderHeader() {
    const hasLots = districts.length > 0 || city.slots?.some(slot => slot.detail);
    get('atlas-chart').hidden = !hasLots && !replaying;
    get('sheet-controls').hidden = !hasLots || replaying;
    get('loading').hidden = true;
    get('empty').hidden = districts.length > 0 || replaying;
    get('collection').hidden = !districts.length || replaying;
    get('network-message').hidden = !fallback;
    get('open-slots').hidden = replaying || fallback || !city.slots?.some(slot => slot.detail);
    get('open-shortcut').hidden = get('open-slots').hidden;
    const stations = districts.reduce((n, d) => n + d.stations.length, 0);
    const segments = districts.reduce((n, d) => n + d.segments.length, 0);
    const ids = fallback ? [] : districts.map(d => d.id);
    const line = fallback ? districts.length + ' sample districts' : countLine(countParts(ids, board, founders), words);
    get('network-count').textContent = line + ' · ' + stations + ' stations · ' + segments + ' segments';
    if (board && Date.now() - boardAsked > 60000 && ids.some(id => board.tickets.has(id) && !board.merged.has(id))) askBoard();
  }
  function renderSlots() {
    if (!openRegister.open) return;
    const visible = (city.slots ?? []).filter(slot => slot.detail && !graph.byId.has(slot.id) && !marker(slot.id)
      && (!tierSelect.value || slot.detail.tier === tierSelect.value));
    const signature = JSON.stringify(visible);
    if (signature === slotSignature) return;
    slotSignature = signature;
    // Unfiltered, the open number is the board's, so it agrees with the count line.
    const open = !tierSelect.value && board ? board.open : visible.length;
    get('slot-count').textContent = open + (open === 1 ? ' open district' : ' open districts');
    get('slot-list').replaceChildren(...visible.map(slot => slotCard(slot)));
  }
  function cardFor(id) {
    const slot = city.slots?.find(s => s.id === id);
    if (!slot?.detail || replaying) return;
    if (lotSelect.value !== id) centerLot(slot);
    selectedSlot = id;
    get('slot-body').replaceChildren(slotCard(slot, marker(id), true));
    if (!dialog.open) dialog.showModal();
    pointAt(id);
  }
  dialog.addEventListener('close', () => {
    if (selectedSlot && location.hash === '#' + selectedSlot && !graph.byId.has(selectedSlot)) {
      const url = new URL(location.href);
      url.hash = '';
      history.replaceState(null, '', url);
    }
    if (!activeDistrict && fromCover) inspect.focus({preventScroll:true});
    else if (!activeDistrict) citySvg?.querySelector('[data-slot="' + selectedSlot + '"][role=button], [data-built="' + selectedSlot + '"] a')?.focus({preventScroll:true});
    if (!activeDistrict) fromCover = false;
    selectedSlot = null;
  });
  tierSelect.addEventListener('change', renderSlots);
  openRegister.addEventListener('toggle', renderSlots);
  get('open-shortcut').addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openRegister.open = true;
    renderSlots();
    location.hash = 'open-slots';
    openRegister.querySelector('summary').focus();
  });

  // Populate line legend.
  legend.replaceChildren(...LINE_ORDER.map((key) => {
    const li = el('li', 'legend-item');
    const swatch = el('span', 'legend-swatch');
    swatch.style.background = LINE_META[key].color;
    swatch.setAttribute('aria-hidden', 'true');
    li.append(swatch, el('span', null, LINE_META[key].label));
    return li;
  }));

  // Populate route planner dropdowns.

  function fillSelect(select, placeholder) {
    select.replaceChildren();
    const empty = el('option', null, placeholder);
    empty.value = '';
    select.append(empty);
    for (const st of [...graph.stations.values()].sort((a,b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))) {
      const opt = el('option', null, `${st.name} (${st.districtTitle})`);
      opt.value = st.key;
      select.append(opt);
    }
  }
  function lotBounds(lot) {
    const gs = city.grid_size ?? 24;
    return { x: (lot.grid_x - 0.16) * gs, y: (lot.grid_y - 0.16) * gs, w: gs * 1.32, h: gs * 1.32 };
  }
  let viewBox = cityBounds(city);
  let activeRoute = null;
  let activeDistrict = null;
  let drag = null;
  let citySvg = null;

  function applyViewBox() {
    if (citySvg) {
      citySvg.classList.toggle('close-view', viewBox.w <= (city.grid_size ?? 24) * 1.5);
      citySvg.setAttribute('viewBox', `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`);
    }
  }

  const lotSelect = get('lot-select');
  let selectedLot;
  function lookupLot(id) {
    return graph.byId.get(id) ?? city.slots?.find(slot => slot.id === id && slot.detail);
  }

  function updateChooser() {
    const available = (city.slots ?? []).filter(slot => slot.detail && !graph.byId.has(slot.id));
    // Lead with the largest showcase district; on a tie the newer sheet wins.
    const featured = districts.filter(d => city.slots?.some(slot => slot.id === d.id && slot.detail?.tier === 'showcase'))
      .reduce((best, d) => !best || (d.stations?.length ?? 0) >= (best.stations?.length ?? 0) ? d : best, undefined);
    const previousId = selectedLot?.id;
    selectedLot = lookupLot(previousId) ?? featured ?? districts[0] ?? available[0];
    lotSelect.replaceChildren();
    for (const [label, lots] of [['Built districts', districts], ['Open districts', available.filter(s => !marker(s.id))],
      ['In progress', available.filter(s => marker(s.id))]]) {
      if (!lots.length) continue;
      const group = el('optgroup');
      group.label = label;
      for (const lot of lots) {
        const option = el('option', null, lot.id.toUpperCase() + ' · ' + lot.title);
        option.value = lot.id;
        group.append(option);
      }
      lotSelect.append(group);
    }
    if (selectedLot) {
      if (!previousId && !replaying) viewBox = lotBounds(selectedLot);
      describeLot(selectedLot);
    }
  }

  function describeLot(lot) {
    selectedLot = lot;
    lotSelect.value = lot.id;
    const built = graph.byId.has(lot.id);
    inspect.hidden = false;
    inspect.href = '#' + lot.id;
    inspect.textContent = built ? 'Inspect ' + lot.title : 'Read district brief';
    const status = built ? lot.stations.length + ' stations' : stateLabel(marker(lot.id));
    get('featured-meta').textContent = (fallback ? 'Sample ' : '') + lot.id.toUpperCase() +
      ' · cell (' + lot.grid_x + ', ' + lot.grid_y + ') · ' + status;
    const locator = get('locator');
    locator.setAttribute('viewBox', `0 0 ${city.width} ${city.height}`);
    locator.replaceChildren(...(city.slots?.length ? city.slots : districts).map(cell =>
      svgEl('rect', { x: cell.grid_x + .06, y: cell.grid_y + .06, width: .88, height: .88,
        class: cell.id === lot.id ? 'located' : graph.byId.has(cell.id) ? 'occupied' : 'vacant' })));
  }

  function centerLot(lot) {
    describeLot(lot);
    viewBox = lotBounds(lot);
    renderCityMap();
    pointAt(lot.id);
  }
  lotSelect.addEventListener('change', () => {
    const lot = lookupLot(lotSelect.value);
    if (lot) centerLot(lot);
  });

  function renderCityMap() {
    const focusedStation = document.activeElement?.getAttribute('data-station-key');
    const focusedSlot = document.activeElement?.closest('[data-slot]')?.dataset.slot;
    const drawn = replayFrame?.districts ?? districts;
    const historical = new Set(replayFrame?.outlines);
    const gs = city.grid_size ?? 24;
    const builtCells = new Set(drawn.map((d) => `${d.grid_x},${d.grid_y}`));
    const routeSegSet = activeRoute && (!replaying || replayFrame?.end)
      ? new Set(activeRoute.segments.map((s) => `${s.districtId}:${s.segIndex}`))
      : null;
    const routeStationSet = activeRoute && (!replaying || replayFrame?.end) ? new Set(activeRoute.stationKeys) : null;

    citySvg = svgEl('svg', { viewBox: `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}` });

    // Faint dashed frames for open city slots so visitors see the full city shape.
    for (const slot of city.slots ?? []) {
      if (builtCells.has(`${slot.grid_x},${slot.grid_y}`)) continue;
      const ox = slot.grid_x * gs;
      const oy = slot.grid_y * gs;
      const row = (!replaying || replayFrame?.end) && marker(slot.id);
      const past = historical.has(slot.id);
      const status = past ? 'Historical district' : stateLabel(row);
      const interactive = !replaying && !fallback && Boolean(slot.detail);
      const label = [slot.title || slot.id, status, slot.detail?.tier, slot.detail && slot.detail.effort.minutes + ' min'].filter(Boolean).join(' · ');
      const tile = svgEl('g', {'data-slot':slot.id, 'data-state':past ? 'historical' : row?.state || 'open',
        class:(!replaying && selectedLot?.id === slot.id) ? 'map-slot located-sheet' : 'map-slot', role:interactive ? 'button' : undefined, tabindex:interactive ? 0 : undefined,
        'aria-label':label});
      tile.append(svgEl('title', {}, label), svgEl('rect', {x:ox+.4, y:oy+.4, width:gs-.8, height:gs-.8, rx:.3}));
      const stamp = row || past;
      tile.append(svgEl('text', {x:ox+gs/2, y:oy+gs/2, 'text-anchor':'middle'}, slot.id));
      if (stamp) {
        const line = past ? 'Former tracks' : row.state === 'claimed' ? '⚑ Building' : row.state === 'accepted' ? 'Awaiting tracks' : 'Being checked';
        tile.append(svgEl('text', {class:'slot-stamp', x:ox+gs/2, y:oy+gs/2+3.2, 'text-anchor':'middle'}, line));
        if (row?.handle) tile.append(svgEl('text', {class:'marker-handle', x:ox+gs/2, y:oy+gs/2+6, 'text-anchor':'middle'}, row.handle));
      }
      if (interactive) {
        tile.onclick = () => cardFor(slot.id);
        tile.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); cardFor(slot.id); } };
      }
      citySvg.append(tile);
    }

    for (const d of drawn) {
      const g = svgEl('g', {'data-built':d.id, 'data-slot':d.id, class:!replaying && selectedLot?.id === d.id ? 'located-sheet' : undefined});
      if (highlights.has(d.id)) g.classList.add('arriving');
      if (!replaying) g.onclick = () => { centerLot(d); location.hash = d.id; };
      drawDistrictInto(g, d, {
        ox: d.grid_x * gs,
        oy: d.grid_y * gs,
        showGrid: false,
        showLabels: true,
        showDistrictTag: true,
        routeSegSet,
        routeStationSet,
        onStationClick: replaying ? null : (sk) => {
          if (!fromSelect.value || (fromSelect.value && toSelect.value)) {
            fromSelect.value = sk;
            toSelect.value = '';
          } else {
            toSelect.value = sk;
          }
          updateRoute();
        },
      });
      if (!replaying) {
        const link = svgEl('a', {href:'#'+d.id, 'aria-label':'Inspect '+d.title});
        const title = g.lastElementChild;
        title.removeAttribute('pointer-events');
        link.append(title);
        g.append(link);
      }
      const credit = handle(d.author) || world.accepted.get(d.id)?.handle;
      if (credit) {
        const placed = 'Placed by ' + credit;
        g.prepend(svgEl('title', {}, d.title + ' · ' + placed));
        g.append(svgEl('text', {class:'map-credit', x:d.grid_x*gs+0.8, y:d.grid_y*gs+4.4}, placed));
      }
      citySvg.append(g);
    }
    citySvg.append(svgEl('g', {id:'visitors', 'pointer-events':'none', 'aria-hidden':'true'}));
    drawVisitors();
    cityMapStage.replaceChildren(citySvg);
    applyViewBox();
    highlights.clear();
    if (focusedStation) {
      citySvg.querySelector(`[data-station-key="${focusedStation}"]`)?.focus({ preventScroll: true });
    }
    if (!focusedStation && focusedSlot) citySvg.querySelector(`[data-slot="${focusedSlot}"][tabindex], [data-built="${focusedSlot}"] a`)?.focus({preventScroll:true});
    cityMapDesc.textContent = describeCity(drawn) + (replaying ? ' Use the history slider to explore placements.' :
      ' Use arrow keys to pan and plus or minus to zoom. Select two stations here or use the journey desk.');
  }

  function updateRoute() {
    const startKey = fromSelect.value;
    const endKey = toSelect.value;
    routeResult.replaceChildren();
    if (!startKey || !endKey) {
      activeRoute = null;
      if (startKey) {
        const st = graph.stations.get(startKey);
        routeResult.append(el('p', 'route-summary', `Origin set to ${st?.name}. Choose a destination station or click one on the map.`));
      } else {
        routeResult.append(el('p', 'route-summary', 'Pick any two stations (or click them on the map) to trace a route across the network.'));
      }
      renderCityMap();
      return;
    }

    const route = findRoute(graph, startKey, endKey);
    activeRoute = route;
    if (!route) {
      routeResult.append(el('p', 'route-summary', 'No rail path currently links those two stations.'));
      renderCityMap();
      return;
    }

    const startSt = graph.stations.get(startKey);
    const endSt = graph.stations.get(endKey);
    if (route.stops === 0) {
      routeResult.append(el('p', 'route-summary', `Already at ${startSt.name} in ${startSt.districtTitle}.`));
      renderCityMap();
      return;
    }

    const trLabel = route.transfers === 0 ? 'direct' : `${route.transfers} ${route.transfers === 1 ? 'transfer' : 'transfers'}`;
    const distNames = route.districts.map((id) => graph.byId.get(id)?.title ?? id).join(' → ');
    routeResult.append(el(
      'p',
      'route-summary',
      `${startSt.name} to ${endSt.name}: ${route.stops} ${route.stops === 1 ? 'stop' : 'stops'}, ${trLabel} (via ${distNames})`,
    ));

    const ol = el('ol', 'route-legs');
    for (const leg of route.legs) {
      const li = el('li');
      const pill = el('span', 'line-pill', LINE_META[leg.line]?.label ?? leg.line);
      pill.style.setProperty('--line-color', LINE_META[leg.line]?.color ?? '#141414');
      const fromName = graph.stations.get(leg.from)?.name ?? leg.from;
      const toName = graph.stations.get(leg.to)?.name ?? leg.to;
      li.append(pill, el('span', null, ` ${fromName} → ${toName} (${leg.stops} ${leg.stops === 1 ? 'stop' : 'stops'})`));
      ol.append(li);
    }
    routeResult.append(ol);
    renderCityMap();
  }

  function zoomBy(factor) {
    const cx = viewBox.x + viewBox.w / 2;
    const cy = viewBox.y + viewBox.h / 2;
    const full = cityBounds(city);
    const nextW = Math.min(full.w * 1.4, Math.max(18, viewBox.w * factor));
    const nextH = Math.min(full.h * 1.4, Math.max(18, viewBox.h * factor));
    viewBox = { x: cx - nextW / 2, y: cy - nextH / 2, w: nextW, h: nextH };
    applyViewBox();
  }

  get('zoom-in').addEventListener('click', () => zoomBy(0.75));
  get('zoom-out').addEventListener('click', () => zoomBy(1.33));
  get('zoom-built').addEventListener('click', () => { viewBox = builtBounds(districts, city); applyViewBox(); });
  get('zoom-city').addEventListener('click', () => { viewBox = cityBounds(city); applyViewBox(); });

  cityMapStage.addEventListener('pointerdown', (ev) => {
    suppressMapClick = false;
    if (ev.target instanceof Element && ev.target.closest('.map-station-node, [data-built] a')) return;
    if (!ev.isPrimary) return;
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, start: { ...viewBox } };
  });

  cityMapStage.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (Math.hypot(ev.clientX-drag.x, ev.clientY-drag.y) < 4) return;
    cityMapStage.setPointerCapture(ev.pointerId);
    drag.moved = true;
    viewBox = panViewBox(drag.start, citySvg.getBoundingClientRect(), ev.clientX - drag.x, ev.clientY - drag.y);
    applyViewBox();
  });

  let suppressMapClick = false;
  const endDrag = ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    suppressMapClick = Boolean(drag.moved);
    drag = null;
  };
  cityMapStage.addEventListener('click', ev => {
    if (suppressMapClick) { ev.stopPropagation(); ev.preventDefault(); }
    suppressMapClick = false;
  }, true);
  cityMapStage.addEventListener('pointerup', endDrag);
  cityMapStage.addEventListener('pointercancel', endDrag);
  cityMapStage.addEventListener('lostpointercapture', endDrag);

  cityMapStage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    zoomBy(ev.deltaY > 0 ? 1.15 : 0.87);
  }, { passive: false });

  fromSelect.addEventListener('change', updateRoute);
  toSelect.addEventListener('change', updateRoute);
  get('route-swap').addEventListener('click', () => {
    const tmp = fromSelect.value;
    fromSelect.value = toSelect.value;
    toSelect.value = tmp;
    updateRoute();
  });
  get('route-clear').addEventListener('click', () => {
    fromSelect.value = '';
    toSelect.value = '';
    updateRoute();
  });

  function renderDistrictDetails(district) {
    districtKicker.textContent = `${fallback ? 'Sample sheet · ' : ''}${district.id} · city cell (${district.grid_x}, ${district.grid_y})`;
    districtTitle.textContent = district.title;
    renderAuthor(districtAuthor, district.author);
    districtNote.hidden = !district.author_note;
    districtNote.textContent = district.author_note ?? '';

    const stCount = district.stats?.stations ?? district.stations.length;
    const segCount = district.stats?.segments ?? district.segments.length;
    const lineCount = district.stats?.lines ?? new Set(district.segments.map((s) => s.line)).size;
    const trCount = district.stats?.transfers ?? 0;
    districtStats.textContent =
      `${stCount} stations · ${segCount} segments · ${lineCount} lines · ${trCount} ${trCount === 1 ? 'transfer' : 'transfers'} · ${district.portals.length} portals`;

    get('service-list').replaceChildren(...describeServices(district, graph.portalConnections).map(service => {
      const row = el('li');
      const pill = el('span', 'line-pill', LINE_META[service.line].label);
      pill.style.setProperty('--line-color', LINE_META[service.line].color);
      row.append(pill, el('p', 'service-census', `${service.stops} stops · ${service.borders}`),
        el('p', 'service-connections', service.connections));
      return row;
    }));
    districtMapStage.replaceChildren(renderDistrictSvg(district, graph.portalConnections));
    districtDesc.textContent = describeDistrict(district);

    const linesBySt = stationLinesMap(district);
    stationList.replaceChildren(...district.stations.map((s, index) => {
      const li = el('li');
      const lines = [...(linesBySt.get(s.id) ?? [])];
      const left = el('span', null, s.name);
      left.prepend(el('span', 'station-number', String(index + 1).padStart(2, '0')));
      const right = el('span', 'detail-meta');
      right.append(el('span', null, `(${s.x}, ${s.y}) `));
      for (const l of lines) {
        const pill = el('span', 'line-pill', LINE_META[l]?.label ?? l);
        pill.style.setProperty('--line-color', LINE_META[l]?.color ?? '#141414');
        right.append(pill, el('span', null, ' '));
      }
      li.append(left, right);
      return li;
    }));

    portalList.replaceChildren(...district.portals.map((p) => {
      const li = el('li');
      const pill = el('span', 'line-pill', LINE_META[p.line]?.label ?? p.line);
      pill.style.setProperty('--line-color', LINE_META[p.line]?.color ?? '#141414');
      const left = el('span');
      left.append(el('span', null, `${p.id} · ${p.side} at ${p.pos} `), pill);
      const conn = graph.portalConnections.get(`${district.id}:${p.id}`);
      const right = el('span', 'detail-meta');
      if (conn) {
        const a = el('a', null, `→ ${conn.neighborTitle} (${conn.neighborId})`);
        a.href = `#${conn.neighborId}`;
        right.append(a);
      } else {
        right.textContent = 'Open border slot';
      }
      li.append(left, right);
      return li;
    }));
  }

  const copyStatus = get('copy-status');
  get('copy-link').addEventListener('click', async () => {
    if (!activeDistrict) return;
    const district = activeDistrict;
    const href = districtPermalink(window.location.href, district.id);
    try {
      await navigator.clipboard.writeText(href);
      if (activeDistrict === district) copyStatus.textContent = 'District link copied.';
    } catch {
      if (activeDistrict !== district) return;
      const input = el('input');
      input.readOnly = true;
      input.value = href;
      input.setAttribute('aria-label', 'District link to copy');
      copyStatus.replaceChildren('Copy this link: ', input);
      input.select();
    }
  });
  let fromCover = false, registerOrigin, registerVersion;
  districtList.addEventListener('click', event => {
    const entry = event.target.closest('a.district-link');
    if (entry) registerOrigin = entry.hash;
  });
  function renderDistrictRegister() {
    if (!districtRegister.open || registerVersion === worldSignature) return;
    registerVersion = worldSignature;
    districtList.replaceChildren(...districts.map(d => districtCard(d, fallback).card));
  }
  districtRegister.addEventListener('toggle', renderDistrictRegister);
  inspect.addEventListener('click', () => { fromCover = true; });
  function route(focus = true) {
    const previous = activeDistrict;
    activeDistrict = !replaying && districts.find(({ id }) => window.location.hash === `#${id}`) || null;
    networkView.hidden = Boolean(activeDistrict);
    districtView.hidden = !activeDistrict;
    copyStatus.replaceChildren();
    document.title = activeDistrict ? `${activeDistrict.title} · Line Map` : 'Line Map';

    if (!activeDistrict) {
      renderDistrictRegister();
      updateRoute();
      const targetSlot = location.hash.slice(1);
      if (targetSlot && !replaying && !dialog.open && !fallback) cardFor(targetSlot);
      if (previous && focus && !dialog.open) {
        const cardLink = registerOrigin && districtRegister.open
          ? districtList.querySelector('a[href="' + registerOrigin + '"]') : null;
        const mapLink = citySvg?.querySelector('[data-built="' + previous.id + '"] a');
        (fromCover ? inspect : cardLink || mapLink || get('site-title')).focus();
        fromCover = false;
        registerOrigin = null;
      }
      return;
    }

    renderDistrictDetails(activeDistrict);
    statusMessage.textContent = `Viewing district ${activeDistrict.title}.`;
    pointAt(activeDistrict.id);
    if (focus) districtTitle.focus();
  }

  function backToMap() {
    window.location.hash = '';
  }

  function revealLinkedRegister() {
    if (location.hash === '#open-slots' && !get('open-slots').hidden) openRegister.open = true;
  }
  window.addEventListener('hashchange', () => {
    route();
    revealLinkedRegister();
  });
  get('back').addEventListener('click', backToMap);
  get('prev-district').addEventListener('click', () => {
    if (!activeDistrict || districts.length <= 1) return backToMap();
    const idx = (districts.indexOf(activeDistrict) - 1 + districts.length) % districts.length;
    window.location.hash = districts[idx].id;
  });
  get('next-district').addEventListener('click', () => {
    if (!activeDistrict || districts.length <= 1) return backToMap();
    const idx = (districts.indexOf(activeDistrict) + 1) % districts.length;
    window.location.hash = districts[idx].id;
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.defaultPrevented || ev.isComposing || ev.altKey || ev.ctrlKey || ev.metaKey || needsKeystrokes(ev.target)) return;
    if (activeDistrict && ev.key === 'Escape') {
      ev.preventDefault();
      backToMap();
    } else if (!activeDistrict && document.activeElement === cityMapStage) {
      const panStep = viewBox.w * 0.1;
      if (ev.key === 'ArrowLeft') { viewBox.x -= panStep; applyViewBox(); ev.preventDefault(); }
      else if (ev.key === 'ArrowRight') { viewBox.x += panStep; applyViewBox(); ev.preventDefault(); }
      else if (ev.key === 'ArrowUp') { viewBox.y -= panStep; applyViewBox(); ev.preventDefault(); }
      else if (ev.key === 'ArrowDown') { viewBox.y += panStep; applyViewBox(); ev.preventDefault(); }
      else if (ev.key === '+' || ev.key === '=') { zoomBy(0.8); ev.preventDefault(); }
      else if (ev.key === '-') { zoomBy(1.25); ev.preventDefault(); }
    }
  });

  function drawVisitors() {
    const layer = citySvg?.querySelector('#visitors');
    if (!layer) return;
    layer.replaceChildren(...visitors.map(p => {
      const pin = svgEl('circle', {class:'visitor-pin', cx:p.x, cy:p.y, r:1});
      pin.append(svgEl('title', {}, p.label));
      return pin;
    }));
  }
  const peers = presence({
    unavailable() {
      visitorsWanted = false;
      syncLive();
    },
    bounds:() => ({width:city.width * city.grid_size, height:city.height * city.grid_size, slots:new Set(city.slots?.map(s => s.id))}),
    change(rows, count) {
      visitors = rows;
      get('people-count').textContent = count ? count + (count === 1 ? ' person here' : ' people here') : '';
      drawVisitors();
    },
  });
  peers.move({x:city.width*city.grid_size/2, y:city.height*city.grid_size/2});
  function pointAt(id) {
    const slot = city.slots?.find(s => s.id === id);
    if (slot) peers.move({x:(slot.grid_x + .5)*city.grid_size, y:(slot.grid_y + .5)*city.grid_size, slot:id});
  }
  cityMapStage.addEventListener('focusin', e => {
    const station = graph.stations.get(e.target.dataset.stationKey);
    if (station) peers.move({x:station.worldX, y:station.worldY, slot:station.districtId});
    else {
      const tile = e.target.closest('[data-slot]');
      if (tile) pointAt(tile.dataset.slot);
    }
  });
  cityMapStage.addEventListener('pointermove', e => {
    const transform = citySvg?.getScreenCTM();
    if (!transform || replaying || !visitorsWanted) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(transform.inverse());
    peers.move({x:p.x, y:p.y, slot:e.target.closest('[data-slot]')?.dataset.slot});
  });

  function strip() {
    const rows = [], arrivals = [];
    for (const slot of city.slots ?? []) {
      const d = graph.byId.get(slot.id), row = marker(slot.id);
      if (!d && row) rows.push({id:slot.id, title:slot.title, status:stateLabel(row), at:row.since ?? row.at});
      if (!d || fallback) continue;
      const event = world.accepted.get(d.id);
      const by = handle(d.author) || event?.handle;
      const eventDate = event?.handle === by ? event?.at : null;
      arrivals.push({id:d.id, title:d.title, status:by ? 'Placed by '+by : 'Placed · contributor unrecorded',
        at:eventDate ?? world.observed.get(d.id)});
    }
    arrivals.sort((a,b) => (new Date(b.at).getTime() || 0) - (new Date(a.at).getTime() || 0));
    rows.push(...arrivals.slice(0,5));
    const changes = [];
    for (const r of rows) if (announcementStates.get(r.id) !== r.status) changes.push(r.title+' · '+r.status);
    // Removals and reopened slots are not announced: a removed district simply leaves the map.
    announcementStates = new Map(rows.map(r => [r.id, r.status]));
    const lines = rows.map(r => r.title+' · '+r.status+' · '+relative(r.at));
    if (!lines.length) lines.push(fallback ? 'Showing sample districts.' : 'Waiting for the first district.');
    const list = get('activity-list');
    if (list.textContent !== lines.join('')) list.replaceChildren(...lines.map(line => el('li', null, line)));
    if (changes.length) get('activity-message').textContent = changes.join('. ');
  }

  function refresh() {
    ({city, fallback} = world.index);
    const next = world.districts();
    const signature = JSON.stringify([city, next, fallback]);
    const changed = signature !== worldSignature;
    const built = new Set(next.map(d => d.id));
    const markers = JSON.stringify(city.slots?.filter(slot => !built.has(slot.id)).map(slot => {
      const row = marker(slot.id);
      return [slot.id, row?.state, row?.handle];
    }));
    const markersChanged = markers !== markerSignature;
    markerSignature = markers;
    if (changed) {
      if (worldSignature && !fallback) highlights = new Set(next.filter(d => !graph.byId.has(d.id)).map(d => d.id));
      worldSignature = signature;
      districts = next;
      graph = buildCityGraph(districts);
      const from = fromSelect.value, to = toSelect.value;
      fillSelect(fromSelect, 'Choose origin station…'); fillSelect(toSelect, 'Choose destination station…');
      if (graph.stations.has(from)) fromSelect.value = from;
      if (graph.stations.has(to)) toSelect.value = to;
      updateChooser();
      if (!replaying) {
        renderHeader();
        route(false);
      }
    }
    if (!changed && markersChanged) updateChooser();
    if (selectedSlot && dialog.open) {
      if (graph.byId.has(selectedSlot) || !city.slots?.some(s => s.id === selectedSlot)) dialog.close();
      else {
        const nextCard = slotCard(city.slots.find(s => s.id === selectedSlot), marker(selectedSlot), true);
        if (get('slot-body').textContent !== nextCard.textContent) {
          const expanded = get('slot-body').querySelector('details')?.open;
          get('slot-body').replaceChildren(nextCard);
          nextCard.querySelector('details').open = expanded;
        }
      }
    }
    renderSlots();
    strip();
    if (replaying) player.updateEnd();
    else if (!changed && markersChanged) renderCityMap();
  }

  const indexPoll = poll(async (signal, cancelled) => {
    const next = await loadNetwork(fetch, world.index, signal);
    if (!cancelled.aborted && next !== world.index) {
      world.publish(next);
      refresh();
    }
  }, () => {});
  const activityPoll = poll(async (signal, cancelled) => {
    const url = desk('activity');
    if (world.cursor) url.searchParams.set('since', world.cursor);
    const page = await readDesk(url, signal);
    if (cancelled.aborted) return;
    world.activity(page);
    deskOnline = true;
    refresh();
  }, () => { deskOnline = false; world.live.clear(); refresh(); });

  function syncLive() {
    const live = !leaving && !document.hidden;
    indexPoll(live);
    activityPoll(live);
    peers.enable(live && !replaying && visitorsWanted);
    get('people-toggle').setAttribute('aria-pressed', String(visitorsWanted));
    get('people-toggle').textContent = visitorsWanted ? 'Hide visitors' : 'Show visitors';
  }
  get('people-toggle').onclick = () => { visitorsWanted = !visitorsWanted; syncLive(); };
  reduced.addEventListener('change', () => { visitorsWanted = !reduced.matches; syncLive(); });
  document.addEventListener('visibilitychange', syncLive);
  addEventListener('pagehide', () => { leaving = true; syncLive(); });
  addEventListener('pageshow', () => { leaving = false; syncLive(); });
  let liveView;
  const player = playback({reduced, world:() => ({districts, slots:city.slots ?? []}),
    draw(frame, animate) {
      replayFrame = frame;
      if (animate && frame?.step && !frame.step.present) highlights.add(frame.step.id);
      if (frame) {
        get('network-count').textContent = frame.count + (frame.count === 1 ? ' district' : ' districts') + ' on the map';
        renderCityMap();
      } else { renderHeader(); route(false); }
    },
    mode(enabled) {
      replaying = enabled;
      if (enabled) {
        liveView = viewBox;
        viewBox = cityBounds(city);
        networkView.hidden = false;
        districtView.hidden = true;
        if (dialog.open) dialog.close();
      } else {
        viewBox = liveView;
        indexPoll(false);
        activityPoll(false);
      }
      for (const id of ['people-toggle','people-count','happening','map-help']) get(id).hidden = enabled;
      document.querySelector('.route-planner').hidden = enabled;
      document.querySelector('.directory[aria-labelledby="directory-heading"]').hidden = enabled;
      renderHeader();
      syncLive();
    },
  });
  refresh();
  askBoard();
  revealLinkedRegister();
  if (activeDistrict) districtTitle.focus();
  void player.sync();
  syncLive();
}

if (typeof document !== 'undefined') void mount();
