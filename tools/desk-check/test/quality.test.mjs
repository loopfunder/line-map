import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDistrict, publicationSpec } from '../district.mjs';
import { trackProfile, trackDistance } from '../lib/track-profile.mjs';

const root = new URL('../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const readSpec = id => JSON.parse(read('desk/items/' + id + '.json')).spec;
const fixed = ['d001', 'd002', 'd003'].map(id => {
  const { stations, segments } = JSON.parse(read('districts/' + id + '.json'));
  return { name: id + '.json', profile: trackProfile(stations, segments), names: new Set(stations.map(s => s.name.toLowerCase())) };
});

for (const [id, tier, deficit] of [['d007', 'starter', /6 stations/], ['d014', 'standard', /0 independent loops/], ['d024', 'showcase', /2 transfer stations/]]) {
  test(tier + ' route study passes, reduced service fails', () => {
    const spec = readSpec(id);
    for (const prefix of ['', 'lazy-']) {
      const text = read('test/fixtures/lines/' + prefix + id + '.json');
      const result = checkDistrict(text, { expectedId: id, spec, existing: fixed });
      assert.equal(result.ok, !prefix, result.errors.join('\n'));
      if (prefix) assert.match(result.errors.join('\n'), deficit);
    }
  });
}

test('moved platform and rotated footprint remain near copies', () => {
  const piece = JSON.parse(read('test/fixtures/lines/d007.json'));
  const reference = trackProfile(piece.stations, piece.segments);
  piece.stations.at(-1).x += 1;
  piece.stations = piece.stations.map(({ x, y, ...s }) => ({ ...s, x: 24-y, y: x }));
  const distance = trackDistance(reference, trackProfile(piece.stations, piece.segments));
  assert.ok(distance > 0 && distance < 15, String(distance));
});

test('only exact archived bytes qualify for publication limits', () => {
  const id = 'd001';
  const text = read('districts/d001.json');
  const spec = readSpec(id);
  assert.equal(publicationSpec(spec, text, id, root.pathname).min_stations, 8);
  assert.deepEqual(publicationSpec(spec, text + ' ', id, root.pathname), spec);
});

test('a valid change to the end of a local route fails distance at admission', () => {
  const id = 'd007';
  const piece = JSON.parse(read('test/fixtures/lines/d007.json'));
  const reference = { name: 'neighbor.json', profile: trackProfile(piece.stations, piece.segments) };
  piece.stations.at(-1).x--;
  piece.stations.at(-1).y--;
  const result = checkDistrict(JSON.stringify(piece), { expectedId: id, spec: readSpec(id), existing: [reference] });
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /track distance.*neighbor.*requires at least 15%/);
});

test('subdividing the worked example cannot fill a starter slot', () => {
  const text = read('docs/FORMAT.md').match(/```json\n([\s\S]*?)```/)[1];
  const piece = JSON.parse(text);
  for (const [i, x, y, name] of [[1,12,15,'Upper Pool'],[2,9,9,'Lower Pool']]) {
    const segment = piece.segments[i];
    const stop = { id: 's' + (i + 5), name, x, y };
    piece.stations.push(stop);
    piece.segments.push({ ...segment, from: stop.id });
    segment.to = stop.id;
  }
  const result = checkDistrict(JSON.stringify(piece), { expectedId: 'd004', spec: readSpec('d004') });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /Harbor Point format example is 0.00%/);
});

test('the checker applies each trusted craft limit and rejects partial quality specs', () => {
  const text = read('test/fixtures/lines/d007.json');
  const spec = readSpec('d007');
  const run = altered => checkDistrict(text, { expectedId: 'd007', spec: altered });
  const result = run({ ...spec, min_span: 17, min_loops: 1 });
  assert.match(result.errors.join(' '), /16 units of station width.*at least 17/);
  assert.match(result.errors.join(' '), /14 units of station height.*at least 17/);
  assert.match(result.errors.join(' '), /0 independent loops.*at least 1/);
  const seed = read('districts/d001.json');
  assert.match(checkDistrict(seed, { spec: { ...readSpec('d001'), min_axes: 4 } }).errors.join(' '), /3 interior track axes.*at least 4/);
  const incomplete = { ...spec };
  delete incomplete.min_distance;
  assert.match(run(incomplete).errors.join(' '), /exact keys/);
  for (const [key, value] of [['min_axes', 1.5], ['min_span', 21], ['min_distance', 0], ['min_loops', -1]]) {
    assert.match(run({ ...spec, [key]: value }).errors.join(' '), new RegExp(key));
  }
});

test('distance work fits the budget exactly and fails one step below', () => {
  const id = 'd024';
  const text = read('test/fixtures/lines/d024.json');
  const options = { expectedId: id, spec: readSpec(id), existing: fixed };
  const full = checkDistrict(text, options);
  assert.equal(full.ok, true);
  assert.equal(checkDistrict(text, { ...options, maxSteps: full.stats.steps }).ok, true);
  assert.match(checkDistrict(text, { ...options, maxSteps: full.stats.steps - 1 }).errors.join(' '), /work budget/);
});
