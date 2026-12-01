// Track density on a five-by-five grid fitted to the station envelope.
// Interior rail carries equal mass per lattice step, including diagonal steps.
// Sampling each unit interval makes the result independent of stop subdivision.
const LAST = 4;
const SIDE = LAST + 1;
const CELLS = SIDE * SIDE;
export const comparisonSteps = 8 * CELLS;

const orientations = Array.from({ length: 8 }, () => []);
for (let y = 0; y < SIDE; y++) {
  for (let x = 0; x < SIDE; x++) {
    const images = [[x,y],[LAST-y,x],[LAST-x,LAST-y],[y,LAST-x],
      [LAST-x,y],[x,LAST-y],[y,x],[LAST-y,LAST-x]];
    images.forEach(([u,v], i) => orientations[i].push(v * SIDE + u));
  }
}

export function trackProfile(stations, segments) {
  const byId = new Map(stations.map(station => [station.id, station]));
  const xs = stations.map(s => s.x);
  const ys = stations.map(s => s.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left;
  const height = Math.max(...ys) - top;
  const axes = new Set();
  const mass = new Float64Array(CELLS);
  let units = 0;
  for (const { from, to } of segments) {
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    axes.add(dx === 0 ? 'vertical' : dy === 0 ? 'horizontal' : dx * dy > 0 ? 'down' : 'up');
    const length = Math.max(Math.abs(dx), Math.abs(dy));
    units += length;
    for (let i = 0; i < length; i++) {
      const t = (i + 0.5) / length;
      const x = width ? (a.x - left + dx * t) * LAST / width : LAST / 2;
      const y = height ? (a.y - top + dy * t) * LAST / height : LAST / 2;
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const col = Math.min(LAST, ix + 1);
      const row = Math.min(LAST, iy + 1);
      mass[iy * SIDE + ix] += (1 - fx) * (1 - fy);
      mass[iy * SIDE + col] += fx * (1 - fy);
      mass[row * SIDE + ix] += (1 - fx) * fy;
      mass[row * SIDE + col] += fx * fy;
    }
  }
  if (units) for (let i = 0; i < CELLS; i++) mass[i] /= units;
  return { mass, width, height, axes: axes.size };
}

export function trackDistance(a, b) {
  let best = Infinity;
  for (const indices of orientations) {
    let difference = 0;
    for (let i = 0; i < CELLS; i++) difference += Math.abs(a.mass[i] - b.mass[indices[i]]);
    best = Math.min(best, difference * 50);
  }
  return best;
}
