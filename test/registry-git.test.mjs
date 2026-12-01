// The district index credits the commit that added each file as it exists now.
// A district can be removed by the desk and later added again by someone else;
// the credit must follow the most recent addition, not the first one ever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addedBy, authorFrom, buildDistrictsIndex } from '../tools/registry/build-districts-index.mjs';

const hasGit = spawnSync('git', ['--version']).status === 0;

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'registry-git-'));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'districts'), { recursive: true });
  const git = (email, name, date, ...args) =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
  git('t@example.invalid', 't', '2026-01-01T00:00:00Z', 'init', '-q', '-b', 'main', '--template=');
  return { root, repo, git };
}

const ALICE = '11+alice@users.noreply.github.com';
const BOB = '22+bob@users.noreply.github.com';
const DESK = '363262555+loopfunder-desk[bot]@users.noreply.github.com';

const SPEC = {
  grid_x: 0,
  grid_y: 0,
  grid_size: 24,
  portals: [
    { id: 'p1', side: 'W', pos: 12, line: 'red' },
    { id: 'p2', side: 'E', pos: 12, line: 'red' },
  ],
  min_stations: 4,
  max_stations: 10,
  max_segments: 16,
  min_lines: 2,
  min_transfers: 1,
};

test('buildDistrictsIndex populates every required field and skips broken or invalid districts without crashing', () => {
  const good = {
    id: 'd001',
    title: 'West Wharf',
    author_note: 'Beside the pier.',
    stations: [
      { id: 's1', name: 'Pier West', x: 6, y: 12 },
      { id: 's2', name: 'Pier Cross', x: 12, y: 12 },
      { id: 's3', name: 'Pier East', x: 18, y: 12 },
      { id: 's4', name: 'North Berth', x: 12, y: 6 },
      { id: 's5', name: 'South Berth', x: 12, y: 18 },
    ],
    segments: [
      { from: 'p1', to: 's1', line: 'red' },
      { from: 's1', to: 's2', line: 'red' },
      { from: 's2', to: 's3', line: 'red' },
      { from: 's3', to: 'p2', line: 'red' },
      { from: 's4', to: 's2', line: 'blue' },
      { from: 's2', to: 's5', line: 'blue' },
    ],
  };
  const noNote = {
    ...good,
    id: 'd002',
    title: 'East Wharf',
    author_note: undefined,
  };
  delete noNote.author_note;

  const invalid = {
    id: 'd003',
    title: 'Broken',
    stations: [{ id: 's1', name: 'Alone', x: 12, y: 12 }],
    segments: [{ from: 'p1', to: 's1', line: 'red' }],
  };

  const { index, skipped } = buildDistrictsIndex([
    { file: 'd002.json', text: JSON.stringify(noNote), spec: { ...SPEC, grid_x: 1 }, email: BOB, name: 'Bob', message: 'd002 (#2)' },
    { file: 'd001.json', text: JSON.stringify(good), spec: SPEC, email: ALICE, name: 'Alice', message: 'd001 (#1)' },
    { file: 'd003.json', text: JSON.stringify(invalid), spec: SPEC, email: ALICE, name: 'Alice', message: 'd003 (#3)' },
    { file: 'd004.json', text: '{not json', spec: SPEC, email: ALICE, name: 'Alice', message: 'd004 (#4)' },
  ]);

  assert.equal(index.version, 1);
  assert.equal(index.generated_by, 'tools/registry/build-districts-index.mjs');
  assert.equal(index.districts.length, 2);
  assert.equal(index.districts[0].id, 'd001');
  assert.equal(index.districts[0].author, 'alice');
  assert.equal(index.districts[0].author_note, 'Beside the pier.');
  assert.deepEqual(index.districts[0].stats, { stations: 5, segments: 6, lines: 2, transfers: 1, portals: 2 });
  assert.equal(index.districts[1].id, 'd002');
  assert.equal(index.districts[1].author, 'bob');
  assert.equal(index.districts[1].author_note, '');
  assert.equal(skipped.length, 2);
  assert.deepEqual(skipped.map((s) => s.file).sort(), ['d003.json', 'd004.json']);
});

test('authorFrom honours Builder: ~name only from the desk App', () => {
  assert.equal(authorFrom({ email: DESK, name: 'loopfunder-desk[bot]', message: 'd004 (#1)\n\nBuilder: ~carol' }), '~carol');
  assert.equal(authorFrom({ email: ALICE, name: 'Alice', message: 'd004 (#1)\n\nBuilder: ~carol' }), 'alice');
});

test('real git: a district removed by the desk and added again is credited to the newest adder', { skip: !hasGit && 'git not installed' }, () => {
  const { root, repo, git } = makeRepo();
  try {
    const commit = (email, name, date, msg) => (git(email, name, date, 'add', '-A'), git(email, name, date, 'commit', '-q', '-m', msg));
    writeFileSync(join(repo, 'districts', 'd004.json'), '{"id":"d004","v":1}');
    commit(ALICE, 'Alice', '2026-02-01T00:00:00Z', 'd004 (#1)');
    assert.equal(authorFrom(addedBy('d004.json', repo)), 'alice');

    rmSync(join(repo, 'districts', 'd004.json'));
    commit(DESK, 'loopfunder-desk[bot]', '2026-03-01T00:00:00Z', 'Remove d004 (#2)');
    writeFileSync(join(repo, 'districts', 'd004.json'), '{"id":"d004","v":2}');
    commit(BOB, 'Bob', '2026-01-15T00:00:00Z', 'd004 (#3)');
    assert.equal(authorFrom(addedBy('d004.json', repo)), 'bob');

    rmSync(join(repo, 'districts', 'd004.json'));
    commit(DESK, 'loopfunder-desk[bot]', '2026-04-01T00:00:00Z', 'Remove d004 (#4)');
    writeFileSync(join(repo, 'districts', 'd004.json'), '{"id":"d004","v":3}');
    commit(DESK, 'loopfunder-desk[bot]', '2026-05-01T00:00:00Z', 'd004 (#5)\n\nBuilder: ~carol');
    assert.equal(authorFrom(addedBy('d004.json', repo)), '~carol');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real git: a district never removed keeps its only adder, and a missing file gives no author', { skip: !hasGit && 'git not installed' }, () => {
  const { root, repo, git } = makeRepo();
  try {
    writeFileSync(join(repo, 'districts', 'd004.json'), '{}');
    git(ALICE, 'Alice', '2026-02-01T00:00:00Z', 'add', '-A');
    git(ALICE, 'Alice', '2026-02-01T00:00:00Z', 'commit', '-q', '-m', 'd004 (#1)');
    writeFileSync(join(repo, 'districts', 'd004.json'), '{"edited":true}');
    git(BOB, 'Bob', '2026-03-01T00:00:00Z', 'commit', '-q', '-am', 'edit d004');
    assert.equal(authorFrom(addedBy('d004.json', repo)), 'alice', 'an edit is not an addition');
    assert.deepEqual(addedBy('d099.json', repo), {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
