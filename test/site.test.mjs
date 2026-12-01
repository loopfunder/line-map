// Tests for the static transit map site, stitched city route planner,
// relative-URL requirement, accessibility, XSS safety, and hygiene.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { buildCityGraph, findRoute, describeCity, describeDistrict, stationKey } from '../src/network.js';
import { sampleDistricts } from '../src/samples.js';
import { loadNetwork } from '../src/main.js';

const root = new URL('../', import.meta.url);
const url = (path) => new URL(path, root);
const read = (path) => readFileSync(url(path), 'utf8');

test('stitched city graph links adjacent seed districts across matching seams and finds multi-district routes', () => {
  const graph = buildCityGraph(sampleDistricts);
  assert.equal(graph.stations.size, 29);

  // d001 East portals connect to d002 West portals; d002 East portals connect to d003 West portals.
  assert.equal(graph.portalConnections.get('d001:p3')?.neighborId, 'd002');
  assert.equal(graph.portalConnections.get('d001:p4')?.neighborId, 'd002');
  assert.equal(graph.portalConnections.get('d002:p2')?.neighborId, 'd003');
  assert.equal(graph.portalConnections.get('d002:p3')?.neighborId, 'd003');
  assert.equal(graph.portalConnections.get('d002:p4')?.neighborId, 'd003');

  // Direct same-line journey on Crimson Line from d001 Foundry Cross to d003 East Gate (0 transfers!)
  const direct = findRoute(graph, stationKey('d001', 's2'), stationKey('d003', 's5'));
  assert.ok(direct);
  assert.equal(direct.transfers, 0);
  assert.deepEqual(direct.districts, ['d001', 'd002', 'd003']);
  assert.equal(direct.legs.length, 1);
  assert.equal(direct.legs[0].line, 'red');

  // Multi-transfer journey from d001 Millpond (Green) to d003 Botanic Arch (Green via Red/Teal)
  const cross = findRoute(graph, stationKey('d001', 's1'), stationKey('d003', 's10'));
  assert.ok(cross);
  assert.ok(cross.stops >= 4);
  assert.ok(cross.transfers >= 1);
  assert.deepEqual(cross.districts, ['d001', 'd002', 'd003']);

  // Same station route
  const same = findRoute(graph, stationKey('d002', 's2'), stationKey('d002', 's2'));
  assert.equal(same.stops, 0);
  assert.equal(same.transfers, 0);

  // Unknown station returns null
  assert.equal(findRoute(graph, stationKey('d001', 's1'), 'd999:s1'), null);
});

test('screen-reader descriptions include district, station, and portal details', () => {
  const cityDesc = describeCity(sampleDistricts);
  assert.match(cityDesc, /3 connected districts/);
  assert.match(cityDesc, /29 stations/);
  assert.match(cityDesc, /Grand Central/);

  const distDesc = describeDistrict(sampleDistricts[0]);
  assert.match(distDesc, /Old Foundry/);
  assert.match(distDesc, /Foundry Cross/);
  assert.match(distDesc, /Border portals:/);
});

test('loadNetwork loads valid index data and falls back cleanly on missing or malformed responses', async () => {
  for (const fetchIndex of [
    async () => { throw new Error('offline'); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw new SyntaxError(); } }),
    async () => ({ ok: true, json: async () => ({ districts: [{ id: 'bad' }] }) }),
    async () => ({ ok: true, json: async () => ({ districts: [sampleDistricts[0], sampleDistricts[0]] }) }),
  ]) {
    const r = await loadNetwork(fetchIndex);
    assert.equal(r.fallback, true);
    assert.equal(r.districts.length, 3);
  }

  const ok = await loadNetwork(async (path) => {
    assert.equal(path, './districts/index.json');
    return { ok: true, json: async () => ({ districts: sampleDistricts }) };
  });
  assert.equal(ok.fallback, false);
  assert.equal(ok.districts.length, 3);
});

test('index.html uses only relative asset URLs, has required accessibility landmarks, and links to help-build', () => {
  const html = read('index.html');
  assert.equal([...html.matchAll(/<h1(?:\s|>)/gi)].length, 1);
  assert.match(html, /<html lang="en">/i);
  assert.match(html, /<title>Line Map<\/title>/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /<link rel="stylesheet" href="\.\/src\/style\.css">/);
  assert.match(html, /<script type="module" src="\.\/src\/main\.js"><\/script>/);
  assert.match(html, /href="https:\/\/loopfunder\.com\/help-build\/line-map"/);
  assert.match(html, /aria-describedby="city-map-description"/);
  assert.match(html, /aria-describedby="district-description"/);
  assert.match(html, /role="status" aria-live="polite"/);
  // No root-absolute asset URLs (must work under https://loopfunder.github.io/line-map/)
  assert.ok(!/(?:href|src)="\/(?!\/)/.test(html), 'index.html must not use root-absolute URLs');
});

test('site code uses no forbidden DOM insertion methods and preserves accessibility styles', () => {
  const forbiddenDom = [
    ['inner', 'HTML'],
    ['outer', 'HTML'],
    ['insert', 'Adjacent', 'HTML'],
    ['document', '.', 'write'],
  ].map((p) => p.join('').toLowerCase());

  const siteFiles = [
    'index.html',
    ...readdirSync(url('src/'), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => `src/${f.name}`),
  ];
  for (const file of siteFiles) {
    const content = read(file).toLowerCase();
    for (const term of forbiddenDom) {
      assert.equal(content.includes(term), false, `${file} contains forbidden DOM method ${term}`);
    }
  }

  const css = read('src/style.css');
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /:focus-visible\b/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test('repository docs and code contain no leftover kit terms or forbidden names', () => {
  const forbidden = [
    ['soko', 'ban'].join(''),
    'crate-yard',
    'crate yard',
    'city-of-towers',
    'city of towers',
    'license-puzzles',
    'puzzles/index.json',
  ];
  const checkFiles = [
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'NOTICE',
    'package.json',
    'index.html',
    'docs/FORMAT.md',
    'desk/project.json',
    'desk/words.json',
    '.github/CODEOWNERS',
    '.github/workflows/desk-check.yml',
    '.github/workflows/main.yml',
    ...readdirSync(url('src/')).map((f) => `src/${f}`),
  ];
  for (const file of checkFiles) {
    if (!existsSync(url(file))) continue;
    const lower = read(file).toLowerCase();
    for (const word of forbidden) {
      assert.equal(lower.includes(word), false, `${file} contains leftover term "${word}"`);
    }
  }
});

test('the route planner prefers a transfer-free journey even over 100 stops', () => {
  const stations = new Map(Array.from({ length: 104 }, (_, i) => ['s' + i, { districtId: 'd001' }]));
  const edge = (to, line) => ({ to: 's' + to, line, segments: [] });
  const adj = new Map(Array.from({ length: 103 }, (_, i) => ['s' + i, [edge(i + 1, 'red')]]));
  adj.get('s0').push(edge(102, 'blue'));
  const route = findRoute({ stations, adj }, 's0', 's103');
  assert.equal(route.transfers, 0);
  assert.equal(route.stops, 103);
});

test('the district index fetch is relative to a nested app page and retains the deep link', async () => {
  const page = new URL('https://example.invalid/line-map/index.html#d003');
  const loaded = await loadNetwork(async (path) => {
    assert.equal(new URL(path, page).pathname, '/line-map/districts/index.json');
    return { ok: true, json: async () => ({ districts: sampleDistricts }) };
  });
  assert.equal(loaded.fallback, false);
  assert.equal(loaded.districts.find((district) => '#' + district.id === page.hash)?.title, 'East Exchange');
});

test('touch panning follows SVG letterboxing at phone width', async () => {
  const { panViewBox } = await import('../src/main.js');
  const bounds = { x: 44, y: 44, w: 80, h: 32 };
  for (const viewport of [{ width: 343, height: 256 }, { width: 343, height: 90 }]) {
    const scale = Math.min(viewport.width / bounds.w, viewport.height / bounds.h);
    const next = panViewBox(bounds, viewport, 30, 50);
    assert.ok(Math.abs((bounds.x - next.x) * scale - 30) < 0.001);
    assert.ok(Math.abs((bounds.y - next.y) * scale - 50) < 0.001);
    assert.deepEqual([next.w, next.h], [80, 32]);
  }
  assert.deepEqual(panViewBox(bounds, { width: 0, height: 0 }, 30, 50), bounds);
});

test('phone layouts allow long valid district and station text to wrap', () => {
  const css = read('src/style.css');
  for (const selector of ['.district-note', '.route-result', '.detail-list']) {
    const rules = css.match(new RegExp('(?:^|\\n)' + selector.replace('.', '\\.') + '\\s*\\{([^}]+)\\}'))?.[1];
    assert.match(rules ?? '', /overflow-wrap:\s*anywhere/, selector);
  }
  assert.match(css, /select\s*\{[^}]*font-size:\s*1rem/);
});

test('interactive map containers expose children to assistive technology', () => {
  const html = read('index.html');
  for (const id of ['city-map', 'district-map']) {
    assert.match(html, new RegExp('id="' + id + '" role="group"[^>]+aria-label='));
  }
});

test('the atlas credits district builders and provides a discoverable slot register', () => {
  const html = read('index.html');
  assert.match(html, /Your name beside a district’s subway map/);
  assert.match(html, /id="slot-tier"/);
  assert.match(html, /id="open-slots"/);
});

test('service notes describe the actual lines and the interchange they share', async () => {
  const { describeServices } = await import('../src/main.js');
  assert.equal(typeof describeServices, 'function');
  const [sheet] = sampleDistricts;
  const services = describeServices(sheet, new Map());
  const red = services.find(service => service.line === 'red');
  assert.ok(red.stops >= 2);
  assert.match(red.connections, /Foundry Cross/);
  assert.match(red.borders, /[WE]/);
});
