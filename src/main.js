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

const SVG_NS = 'http://www.w3.org/2000/svg';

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

export async function loadNetwork(fetchIndex = fetch) {
  try {
    const response = await fetchIndex('./districts/index.json');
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
    return { districts: sampleDistricts, city: sampleCity, fallback: true };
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
      : {});

    if (onStationClick && index % 3 === 0) node.classList.add('named-stop');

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
        x: labelX,
        y: labelY,
        'text-anchor': anchor,
        fill: '#141414',
        stroke: '#fdfbf6',
        'stroke-width': 0.38,
        'paint-order': 'stroke',
        'font-size': showGrid ? 1.15 : 1.02,
        'font-weight': isTransfer || isRoute ? 700 : 550,
        'font-family': 'system-ui, sans-serif',
        opacity: dimmed ? 0.35 : 1,
      }, showGrid ? String(index + 1).padStart(2, '0') : s.name));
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
    }, district.title.length > 18 ? `${district.title.slice(0, 17)}…` : district.title));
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

function slotCard(slot) {
  const { detail } = slot;
  const card = el('li', 'slot-card');
  card.id = `slot-${slot.id}`;
  const preview = el('div', 'slot-preview');
  preview.append(thumbnail(detail.preview));
  const copy = el('div', 'slot-copy');
  const effort = detail.effort;
  copy.append(
    el('p', 'card-kicker', `${slot.id} · cell (${slot.grid_x}, ${slot.grid_y})`),
    el('h3', 'card-title', slot.title),
    el('p', 'slot-effort', `${detail.tier} · ${effort.minutes} min · ${effort.model} model`),
    el('p', 'slot-summary', detail.summary),
  );
  const requirements = el('details', 'slot-brief');
  const list = el('ul');
  list.append(...detail.needs.map(need => el('li', null, need)));
  requirements.append(el('summary', null, 'Read the requirements'), list, el('p', null, effort.why));
  const join = el('a', 'slot-join', 'Add this piece with your own agent');
  join.href = `https://loopfunder.com/help-build/line-map?claim=${slot.id}`;
  copy.append(requirements, join);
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

  const { districts, city, fallback } = await loadNetwork();
  const graph = buildCityGraph(districts);

  const inspect = get('inspect');
  const tiers = new Map((city.slots ?? []).map(slot => [slot.id, slot.detail?.tier]));
  const featured = districts.find(d => tiers.get(d.id) === 'showcase') ?? districts[0];
  get('atlas-chart').hidden = !featured;
  get('sheet-controls').hidden = !featured;
  get('loading').hidden = true;
  get('empty').hidden = Boolean(featured);
  get('collection').hidden = !featured;
  get('network-message').hidden = !fallback;
  const totalStations = districts.reduce((sum, d) => sum + d.stations.length, 0);
  const totalSegments = districts.reduce((sum, d) => sum + d.segments.length, 0);
  const slotTotal = city.slots?.length ?? districts.length;
  get('network-count').textContent =
    `${districts.length} of ${slotTotal} districts built · ${totalStations} stations · ${totalSegments} segments`;

  const occupied = new Set(districts.map(d => d.id));
  const openSlots = (city.slots ?? []).filter(slot => slot.detail && !occupied.has(slot.id));
  const tierSelect = get('slot-tier');
  get('open-slots').hidden = fallback || !(city.slots ?? []).some(slot => slot.detail);
  get('open-shortcut').hidden = get('open-slots').hidden;
  function renderSlots() {
    const visible = openSlots.filter(slot => !tierSelect.value || slot.detail.tier === tierSelect.value);
    get('slot-count').textContent = `${visible.length} open ${visible.length === 1 ? 'district' : 'districts'}`;
    get('slot-list').replaceChildren(...visible.map(slotCard));
  }
  tierSelect.addEventListener('change', renderSlots);
  renderSlots();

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
  const sortedStations = [...graph.stations.values()].sort((a, b) =>
    a.name.localeCompare(b.name) || a.districtId.localeCompare(b.districtId),
  );
  function fillSelect(select, placeholder) {
    select.replaceChildren();
    const empty = el('option', null, placeholder);
    empty.value = '';
    select.append(empty);
    for (const st of sortedStations) {
      const opt = el('option', null, `${st.name} (${st.districtTitle})`);
      opt.value = st.key;
      select.append(opt);
    }
  }
  fillSelect(fromSelect, 'Choose origin station…');
  fillSelect(toSelect, 'Choose destination station…');

  const lotSelect = get('lot-select');
  for (const [label, lots] of [['Built districts', districts], ['Open districts', openSlots]]) {
    if (!lots.length) continue;
    const group = el('optgroup');
    group.label = label;
    for (const lot of lots) {
      const option = el('option', null, `${lot.id.toUpperCase()} · ${lot.title ?? lot.id}`);
      option.value = lot.id;
      group.append(option);
    }
    lotSelect.append(group);
  }

  let selectedLot = featured;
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

  function selectLot(lot) {
    selectedLot = lot;
    lotSelect.value = lot.id;
    viewBox = lotBounds(lot);
    const built = occupied.has(lot.id);
    inspect.hidden = false;
    inspect.href = built ? `#${lot.id}` : `#slot-${lot.id}`;
    inspect.textContent = built ? `Inspect ${lot.title}` : 'Read district brief';
    get('featured-meta').textContent = `${fallback ? 'Sample ' : ''}${lot.id.toUpperCase()} · cell (${lot.grid_x}, ${lot.grid_y})${built ? ` · ${lot.stations.length} stations` : ' · open'}`;

    const locator = get('locator');
    locator.setAttribute('viewBox', `0 0 ${city.width} ${city.height}`);
    locator.replaceChildren(...(city.slots?.length ? city.slots : districts).map(cell =>
      svgEl('rect', { x: cell.grid_x + .06, y: cell.grid_y + .06, width: .88, height: .88,
        class: cell.id === lot.id ? 'located' : occupied.has(cell.id) ? 'occupied' : 'vacant' })));
    renderCityMap();
  }
  lotSelect.addEventListener('change', () => {
    const lot = graph.byId.get(lotSelect.value) ?? openSlots.find(slot => slot.id === lotSelect.value);
    if (lot) selectLot(lot);
  });

  function renderCityMap() {
    const focusedStation = document.activeElement?.getAttribute('data-station-key');
    const gs = city.grid_size ?? 24;
    const builtCells = new Set(districts.map((d) => `${d.grid_x},${d.grid_y}`));
    const routeSegSet = activeRoute
      ? new Set(activeRoute.segments.map((s) => `${s.districtId}:${s.segIndex}`))
      : null;
    const routeStationSet = activeRoute ? new Set(activeRoute.stationKeys) : null;

    citySvg = svgEl('svg', { viewBox: `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}` });

    // Faint dashed frames for open city slots so visitors see the full city shape.
    for (const slot of city.slots ?? []) {
      if (builtCells.has(`${slot.grid_x},${slot.grid_y}`)) continue;
      const ox = slot.grid_x * gs;
      const oy = slot.grid_y * gs;
      citySvg.append(svgEl('rect', {
        x: ox + 0.4, y: oy + 0.4, width: gs - 0.8, height: gs - 0.8,
        fill: selectedLot?.id === slot.id ? '#f7e5be' : 'none',
        stroke: '#141414',
        'stroke-opacity': 0.14,
        'stroke-width': 0.22,
        'stroke-dasharray': '1.2 1.2',
      }));
      citySvg.append(svgEl('text', {
        x: ox + gs / 2,
        y: oy + gs / 2 + 0.6,
        'text-anchor': 'middle',
        fill: '#545047',
        'fill-opacity': 0.55,
        'font-size': 2.1,
        'font-weight': 600,
        'font-family': 'system-ui, sans-serif',
      }, slot.id));
    }

    // Draw every built district stitched onto its grid cell.
    for (const d of districts) {
      const g = svgEl('g', { class: d.id === selectedLot?.id ? 'located-sheet' : '' });
      drawDistrictInto(g, d, {
        ox: d.grid_x * gs,
        oy: d.grid_y * gs,
        showGrid: false,
        showLabels: true,
        showDistrictTag: true,
        routeSegSet,
        routeStationSet,
        onStationClick: (sk) => {
          if (!fromSelect.value || (fromSelect.value && toSelect.value)) {
            fromSelect.value = sk;
            toSelect.value = '';
          } else {
            toSelect.value = sk;
          }
          updateRoute();
        },
      });
      citySvg.append(g);
    }

    cityMapStage.replaceChildren(citySvg);
    applyViewBox();
    if (focusedStation) {
      citySvg.querySelector(`[data-station-key="${focusedStation}"]`)?.focus({ preventScroll: true });
    }
    cityMapDesc.textContent = `${describeCity(districts)} Use arrow keys to pan and plus or minus to zoom. Select two stations here or use the journey desk.`;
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
    if (ev.target instanceof Element && ev.target.closest('.map-station-node')) return;
    if (!ev.isPrimary) return;
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, start: { ...viewBox } };
    cityMapStage.setPointerCapture(ev.pointerId);
  });

  cityMapStage.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    viewBox = panViewBox(drag.start, citySvg.getBoundingClientRect(), ev.clientX - drag.x, ev.clientY - drag.y);
    applyViewBox();
  });

  const endDrag = (ev) => { if (drag && ev.pointerId === drag.id) drag = null; };
  cityMapStage.addEventListener('pointerup', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) {
      const point = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(citySvg.getScreenCTM().inverse());
      const gs = city.grid_size ?? 24;
      const lot = [...districts, ...openSlots].find(cell =>
        cell.grid_x === Math.floor(point.x / gs) && cell.grid_y === Math.floor(point.y / gs));
      if (lot) selectLot(lot);
    }
    endDrag(ev);
  });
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
  let fromCover = false;
  inspect.addEventListener('click', () => {
    fromCover = occupied.has(selectedLot?.id);
    if (!fromCover && tierSelect.value) {
      tierSelect.value = '';
      renderSlots();
    }
  });
  function route() {
    const previous = activeDistrict;
    activeDistrict = districts.find(({ id }) => window.location.hash === `#${id}`) ?? null;
    networkView.hidden = Boolean(activeDistrict);
    districtView.hidden = !activeDistrict;
    copyStatus.replaceChildren();
    document.title = activeDistrict ? `${activeDistrict.title} · Line Map` : 'Line Map';

    if (!activeDistrict) {
      const cards = districts.map((d) => districtCard(d, fallback));
      districtList.replaceChildren(...cards.map(({ card }) => card));
      updateRoute();
      if (previous) {
        const prevLink = cards[districts.indexOf(previous)]?.link;
        (fromCover ? inspect : prevLink ?? get('site-title')).focus();
        fromCover = false;
      }
      return;
    }

    renderDistrictDetails(activeDistrict);
    statusMessage.textContent = `Viewing district ${activeDistrict.title}.`;
    districtTitle.focus();
  }

  function backToMap() {
    window.location.hash = '';
  }

  window.addEventListener('hashchange', route);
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

  if (featured) selectLot(featured);
  route();
}

if (typeof document !== 'undefined') void mount();
