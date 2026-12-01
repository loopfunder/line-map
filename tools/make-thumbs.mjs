// A printed route diagram beside its locator in the 7 by 5 city atlas.
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINE_META, portalCoords } from '../src/network.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const escapeText = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const coordinates = ({ x, y }) => `${x} ${y}`;

function trackPlan(district) {
  const points = new Map(district.portals.map(p => [p.id, portalCoords(p)]));
  const service = new Map();
  for (const station of district.stations) {
    points.set(station.id, station);
    service.set(station.id, new Set());
  }
  const routes = district.segments.map(({ from, to, line }) => {
    service.get(from)?.add(line);
    service.get(to)?.add(line);
    return `<path data-route="${line}" stroke="${LINE_META[line].color}" d="M${coordinates(points.get(from))}L${coordinates(points.get(to))}"/>`;
  });
  const stations = district.stations.map(({ id, x, y }) => {
    const hub = service.get(id).size > 1;
    return `<circle data-station="${id}" cx="${x}" cy="${y}" r="${hub ? .83 : .51}" fill="#fffcf3" stroke="#293536" stroke-width="${hub ? .35 : .22}"/>`;
  });
  return [...routes, ...stations].join('');
}

function planningSketch(slot) {
  // Offset the meeting point by cell and turn from each actual seam on a 45-degree elbow.
  const cx = 10 + (slot.grid_x % 3) * 2;
  const cy = 10 + (slot.grid_y % 3) * 2;
  const radius = { starter: 0, standard: 2.5, showcase: 4 }[slot.detail.tier];
  const direction = { N: [0,-1], E: [1,0], S: [0,1], W: [-1,0] };
  const routes = slot.portals.map(p => {
    const [ux, uy] = direction[p.side];
    const tx = cx + ux * radius;
    const ty = cy + uy * radius;
    const { x, y } = portalCoords(p);
    const vertical = p.side === 'N' || p.side === 'S';
    const offset = Math.min(Math.abs(tx - x), Math.abs(ty - y));
    const ex = vertical ? x : tx - Math.sign(tx - x) * offset;
    const ey = vertical ? ty - Math.sign(ty - y) * offset : y;
    const dx = ex + Math.sign(tx - x) * offset;
    const dy = ey + Math.sign(ty - y) * offset;
    return `<path stroke="${LINE_META[p.line].color}" stroke-dasharray="1.2 .7" d="M${x} ${y}L${ex} ${ey}L${dx} ${dy}L${tx} ${ty}"/><circle cx="${x}" cy="${y}" r=".65" fill="${LINE_META[p.line].color}"/>`;
  });
  const seamColors = new Set(slot.portals.map(p => p.line));
  const local = Object.keys(LINE_META).find(color => !seamColors.has(color)) ?? 'teal';
  const localPath = radius
    ? `M${cx} ${cy-radius}l${radius} ${radius}l${-radius} ${radius}l${-radius} ${-radius}Z`
    : `M${cx-5} ${cy+3}h2l3 -3l4 -4h3`;
  const hubs = radius ? Object.values(direction).filter(([dx, dy]) =>
    slot.portals.some(p => direction[p.side][0] === dx && direction[p.side][1] === dy)) : [[0,0]];
  routes.push(`<path stroke="${LINE_META[local].color}" stroke-dasharray="1.2 .7" d="${localPath}"/>`);
  return routes.join('') + hubs.map(([dx, dy]) => `<circle cx="${cx + dx * radius}" cy="${cy + dy * radius}" r=".85" fill="#fff" stroke="#455552" stroke-width=".3"/>`).join('');
}

function locator(slot) {
  let cells = '';
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 7; x++) {
      if ((x === 6 && y === 0) || (x === 0 && y === 4)) continue;
      const selected = x === slot.grid_x && y === slot.grid_y;
      cells += `<rect x="${x * 5}" y="${y * 5}" width="4" height="4" fill="${selected ? '#ab322d' : '#c8cec1'}"/>`;
    }
  }
  return `<g transform="translate(117 42)">${cells}</g>`;
}

function plate(slot, district) {
  const caption = district ? 'In service' : slot.detail.tier;
  const name = escapeText(district?.title ?? slot.title);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="112" viewBox="0 0 160 112" role="img"><title>${name} · ${slot.id}</title>
<rect width="160" height="112" fill="#f4f3e8"/><rect x="6" y="6" width="100" height="100" fill="#fffdf5" stroke="#bac2b5"/>
<path d="M31 6v100m25-100v100m25-100v100M6 31h100M6 56h100M6 81h100" fill="none" stroke="#e7e8dd"/>
<g transform="translate(8 8) scale(4)" fill="none" stroke-width=".82" stroke-linejoin="round" stroke-linecap="round">${district ? trackPlan(district) : planningSketch(slot)}</g>
${locator(slot)}<g font-family="system-ui,sans-serif" fill="#233b38"><text x="115" y="23" font-size="12" font-weight="700">${slot.id.toUpperCase()}</text><text x="115" y="83" font-size="8.6">${caption}</text><text x="115" y="99" font-size="8">Cell ${slot.grid_x}, ${slot.grid_y}</text></g></svg>\n`;
}

export function writeThumbs(index, dir) {
  mkdirSync(dir, { recursive: true });
  const districts = new Map(index.districts.map(d => [d.id, d]));
  const current = new Set();
  function write(name, svg) {
    if (Buffer.byteLength(svg) >= 20_000) throw new Error(`${name} exceeds 20 KB`);
    writeFileSync(join(dir, name), svg);
    current.add(name);
  }
  for (const slot of index.city.slots) {
    if (!/^d\d{3}$/.test(slot.id)) throw new Error('invalid slot id');
    const district = districts.get(slot.id);
    const svg = plate(slot, district);
    write(`slot-${slot.id}.svg`, svg);
    if (district) write(`${slot.id}.svg`, svg);
  }
  for (const name of readdirSync(dir)) {
    if (/^(?:slot-)?d\d{3}\.svg$/.test(name) && !current.has(name)) unlinkSync(join(dir, name));
  }
}

if (import.meta.main) {
  const read = path => JSON.parse(readFileSync(join(root, path), 'utf8'));
  const files = dir => readdirSync(join(root, dir)).filter(name => /^d\d{3}\.json$/.test(name)).sort();
  const slots = files('desk/items').map(name => {
    const item = read('desk/items/' + name);
    return { id: item.item_id, title: item.title, detail: item.detail, ...item.spec };
  });
  const districts = files('districts').map(name => {
    const district = read('districts/' + name);
    return { ...district, portals: slots.find(slot => slot.id === district.id).portals };
  });
  writeThumbs({ city: { slots }, districts }, join(root, 'thumbs'));
}
