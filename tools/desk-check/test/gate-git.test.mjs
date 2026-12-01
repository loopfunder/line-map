// End-to-end gate runs against real git repositories built in a temp folder,
// the way CI uses it: a merge commit whose first parent is base, a name-status
// listing written to a file, and the gate CLI reading the repository as data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'gate.mjs');
const DISTRICT = join(dirname(fileURLToPath(import.meta.url)), '..', 'district.mjs');
const FINAL = join(dirname(fileURLToPath(import.meta.url)), '..', 'final.mjs');

const hasGit = spawnSync('git', ['--version']).status === 0;

const project = {
  slug: 'test-project',
  check_name: 'desk-check',
  slots: [{ pattern: '^districts/(?<item>d[0-9]{3})\\.json$', item_id: '{item}', max_bytes: 8192 }],
  protected: ['tools/**', '.github/**', 'desk/**', 'package.json'],
};

const D001_SPEC = {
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

const D002_SPEC = {
  grid_x: 1,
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

const BASE_DISTRICT = {
  id: 'd001',
  title: 'Base district',
  stations: [
    { id: 's1', name: 'Alpha West', x: 6, y: 12 },
    { id: 's2', name: 'Alpha Hub', x: 12, y: 12 },
    { id: 's3', name: 'Alpha East', x: 18, y: 12 },
    { id: 's4', name: 'Alpha North', x: 12, y: 6 },
    { id: 's5', name: 'Alpha South', x: 12, y: 18 },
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

const GOOD_DISTRICT = {
  id: 'd002',
  title: 'Test district',
  stations: [
    { id: 's1', name: 'Beta West', x: 6, y: 12 },
    { id: 's2', name: 'Beta Hub', x: 14, y: 12 },
    { id: 's3', name: 'Beta East', x: 20, y: 12 },
    { id: 's4', name: 'Beta Crest', x: 14, y: 6 },
    { id: 's5', name: 'Beta Cove', x: 18, y: 16 },
  ],
  segments: [
    { from: 'p1', to: 's1', line: 'red' },
    { from: 's1', to: 's2', line: 'red' },
    { from: 's2', to: 's3', line: 'red' },
    { from: 's3', to: 'p2', line: 'red' },
    { from: 's4', to: 's2', line: 'green' },
    { from: 's2', to: 's5', line: 'green' },
  ],
};

function makeRepo(prChange, proj = project) {
  const root = mkdtempSync(join(tmpdir(), 'desk-gate-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const env = {
    ...process.env,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git('init', '-q', '-b', 'main', '--template=');
  mkdirSync(join(repo, 'districts'));
  writeFileSync(join(repo, 'districts', 'd001.json'), JSON.stringify(BASE_DISTRICT));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'pr');
  prChange(repo, git);
  git('add', '-A');
  git('commit', '-q', '-m', 'pr');
  git('checkout', '-q', '--detach', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge', 'pr');
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  writeFileSync(join(scratch, 'name-status.z'), execFileSync('git', ['diff', '--name-status', '-z', '--no-renames', 'HEAD^1', 'HEAD'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] }));
  writeFileSync(join(root, 'project.json'), JSON.stringify(proj));
  return { root, repo, scratch };
}

function runGate({ root, repo, scratch }, title, facts = {}) {
  return spawnSync(process.execPath, [GATE, '--repo', join(repo, '.git'), '--name-status', join(scratch, 'name-status.z'), '--project', join(root, 'project.json'), '--out', scratch], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: root, ...(title === undefined ? {} : { PR_TITLE: title }), ...facts },
    encoding: 'utf8',
  });
}

function runRest({ root, scratch }, gateStatus, { existing, specs } = {}) {
  const opts = { env: { PATH: process.env.PATH }, encoding: 'utf8' };
  const baseDistricts = join(root, 'base-districts');
  const baseSpecs = join(root, 'base-specs');
  mkdirSync(baseDistricts, { recursive: true });
  mkdirSync(baseSpecs, { recursive: true });
  for (const [name, text] of Object.entries(existing ?? { 'd001.json': JSON.stringify(BASE_DISTRICT) })) {
    writeFileSync(join(baseDistricts, name), text);
  }
  const defaultSpecs = {
    'd001.json': JSON.stringify({ item_id: 'd001', spec: D001_SPEC }),
    'd002.json': JSON.stringify({ item_id: 'd002', spec: D002_SPEC }),
  };
  for (const [name, text] of Object.entries(specs ?? defaultSpecs)) {
    writeFileSync(join(baseSpecs, name), text);
  }
  const district =
    gateStatus === 0
      ? spawnSync(process.execPath, [DISTRICT, '--gate', join(scratch, 'gate.json'), '--existing', baseDistricts, '--specs', baseSpecs, '--out', scratch], opts)
      : null;
  const final = spawnSync(process.execPath, [FINAL, '--out', scratch, '--stage', 'district'], opts);
  return { district, final };
}

test('real git: a single added district passes gate and is extracted as data', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo((repo) => writeFileSync(join(repo, 'districts', 'd002.json'), '{"id":"d002"}'));
  try {
    const r = runGate(ctx, 'd002');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^GATE OK: districts\/d002\.json -> d002/m);
    assert.equal(readFileSync(join(ctx.scratch, 'submission.json'), 'utf8'), '{"id":"d002"}');
    const gate = JSON.parse(readFileSync(join(ctx.scratch, 'gate.json'), 'utf8'));
    assert.equal(gate.item_id, 'd002');
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('real git: a symlink in the slot is rejected', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo((repo) => symlinkSync('/etc/passwd', join(repo, 'districts', 'd002.json')));
  try {
    const r = runGate(ctx, 'd002');
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /^REJECTED: .*regular file/m);
    assert.equal(existsSync(join(ctx.scratch, 'submission.json')), false);
    const v = JSON.parse(readFileSync(join(ctx.scratch, 'verdict.json'), 'utf8'));
    assert.equal(v.accepted, false);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('real git: modifying an existing district is rejected', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo((repo) => writeFileSync(join(repo, 'districts', 'd001.json'), '{"id":"d001","x":1}'));
  try {
    const r = runGate(ctx, 'd001');
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /^REJECTED: .*must be added/m);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('real git: a file name with a command substitution is rejected and nothing runs', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo((repo) => writeFileSync(join(repo, 'districts', '$(touch PWNED).json'), '{}'));
  try {
    const r = runGate(ctx, 'd002');
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /^REJECTED: .*path/m);
    assert.equal(existsSync(join(ctx.root, 'PWNED')), false);
    assert.equal(existsSync(join(ctx.scratch, 'PWNED')), false);
    assert.equal(r.stdout.trim().split('\n').filter((l) => l.startsWith('REJECTED')).length, 1);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('real git: two files are rejected', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo((repo) => {
    writeFileSync(join(repo, 'districts', 'd002.json'), '{}');
    writeFileSync(join(repo, 'package.json'), '{}');
  });
  try {
    const r = runGate(ctx, 'd002');
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /^REJECTED: .*exactly one file/m);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('gate CLI fails closed when the title is missing', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo((repo) => writeFileSync(join(repo, 'districts', 'd002.json'), '{}'));
  try {
    const r = runGate(ctx, undefined);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /^REJECTED: /m);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

const DESK_BOT_ID = '363262555';
const withBot = { ...project, desk_bot_id: Number(DESK_BOT_ID) };
const deskEnv = () => ({ PR_AUTHOR_ID: DESK_BOT_ID, PR_HEAD_REPO: 'loopfunder/line-map', PR_BASE_REPO: 'loopfunder/line-map', PR_HEAD_REF: 'desk/remove-d001-0a1b2c3d' });
const removeD001 = (repo) => rmSync(join(repo, 'districts', 'd001.json'));

test('real git: a removal by the desk is accepted end to end (gate, district step, verdict)', { skip: !hasGit && 'git not installed' }, () => {
  const ctx = makeRepo(removeD001, withBot);
  try {
    const r = runGate(ctx, 'remove d001', deskEnv());
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^GATE OK: removal of districts\/d001\.json -> d001$/m);
    const gate = JSON.parse(readFileSync(join(ctx.scratch, 'gate.json'), 'utf8'));
    assert.equal(gate.kind, 'remove');
    assert.equal(gate.path, 'districts/d001.json');
    assert.equal(gate.item_id, 'd001');
    assert.equal(gate.file, undefined, 'nothing is extracted for a removal');
    assert.equal(existsSync(join(ctx.scratch, 'submission.json')), false);
    const { district, final } = runRest(ctx, r.status);
    assert.equal(district.status, 0, district.stdout + district.stderr);
    assert.match(district.stdout, /^ACCEPTED: removal of districts\/d001\.json by the desk$/m);
    const v = JSON.parse(readFileSync(join(ctx.scratch, 'verdict.json'), 'utf8'));
    assert.deepEqual([v.stage, v.accepted, v.kind], ['district', true, 'remove']);
    assert.equal(final.status, 0, final.stdout + final.stderr);
    assert.match(final.stdout, /^ACCEPTED: d001$/m);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('real git: a removal fails the check when any one condition fails', { skip: !hasGit && 'git not installed' }, () => {
  const cases = [
    ['wrong author id', withBot, { PR_AUTHOR_ID: '1' }, /author/],
    ['missing desk_bot_id', project, {}, /desk_bot_id/],
    ['a fork as head', withBot, { PR_HEAD_REPO: 'mallory/line-map' }, /head repository/],
    ['a branch not starting with desk/remove-', withBot, { PR_HEAD_REF: 'remove-d001' }, /branch/],
    ['facts missing from env', withBot, { PR_AUTHOR_ID: undefined, PR_HEAD_REPO: undefined, PR_BASE_REPO: undefined, PR_HEAD_REF: undefined }, /author/],
    ['a malformed author id', withBot, { PR_AUTHOR_ID: `${DESK_BOT_ID}\n::error::forged` }, /author/],
    ['a malformed branch', withBot, { PR_HEAD_REF: 'desk/remove-$(touch PWNED)' }, /branch/],
  ];
  for (const [name, proj, override, reason] of cases) {
    const ctx = makeRepo(removeD001, proj);
    try {
      const env = { ...deskEnv(), ...override };
      for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
      const r = runGate(ctx, 'd001', env);
      assert.notEqual(r.status, 0, name);
      assert.match(r.stdout, reason, name);
      assert.equal(r.stdout.trim().split('\n').filter((l) => l.startsWith('REJECTED')).length, 1, name);
      assert.ok(!/^::/m.test(r.stdout), `${name}: no workflow command can be started from the output`);
      assert.equal(existsSync(join(ctx.scratch, 'gate.json')), false, name);
      assert.equal(existsSync(join(ctx.root, 'PWNED')), false);
      const { final } = runRest(ctx, r.status);
      assert.notEqual(final.status, 0, name);
      assert.match(final.stdout, /^REJECTED: /m);
    } finally {
      rmSync(ctx.root, { recursive: true, force: true });
    }
  }
});

test('real git: two deleted files, a deleted non-slot file, and a delete plus an add are rejected', { skip: !hasGit && 'git not installed' }, () => {
  const cases = [
    ['two deleted files', (repo) => (writeFileSync(join(repo, 'districts', 'd002.json'), '{}'), null), (repo) => (rmSync(join(repo, 'districts', 'd001.json')), rmSync(join(repo, 'districts', 'd002.json'))), /exactly one file/],
    ['a deleted file outside a slot', (repo) => writeFileSync(join(repo, 'NOTES.md'), 'x'), (repo) => rmSync(join(repo, 'NOTES.md')), /not a slot/],
    ['a delete plus an add', null, (repo) => (rmSync(join(repo, 'districts', 'd001.json')), writeFileSync(join(repo, 'districts', 'd002.json'), '{}')), /exactly one file/],
  ];
  for (const [name, extraBase, change, reason] of cases) {
    const ctx = makeRepo((repo, git) => {
      if (extraBase) {
        extraBase(repo);
        git('add', '-A');
        git('commit', '-q', '-m', 'more base');
        git('checkout', '-q', 'main');
        git('merge', '-q', '--ff-only', 'pr');
        git('checkout', '-q', 'pr');
      }
      change(repo);
    }, withBot);
    try {
      const r = runGate(ctx, 'd001', deskEnv());
      assert.notEqual(r.status, 0, name);
      assert.match(r.stdout, reason, name);
      const { final } = runRest(ctx, r.status);
      assert.notEqual(final.status, 0, name);
    } finally {
      rmSync(ctx.root, { recursive: true, force: true });
    }
  }
});

test('real git: an ordinary added district passes end to end (gate, district check, final)', { skip: !hasGit && 'git not installed' }, () => {
  const text = JSON.stringify(GOOD_DISTRICT);
  for (const facts of [{}, deskEnv(), { PR_AUTHOR_ID: 'junk', PR_HEAD_REPO: 'mallory/fork', PR_BASE_REPO: '', PR_HEAD_REF: 'main' }]) {
    const ctx = makeRepo((repo) => writeFileSync(join(repo, 'districts', 'd002.json'), text), withBot);
    try {
      const r = runGate(ctx, 'd002', facts);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /^GATE OK: districts\/d002\.json -> d002/m);
      assert.equal(JSON.parse(readFileSync(join(ctx.scratch, 'gate.json'), 'utf8')).kind, 'add');
      const rest = runRest(ctx, r.status);
      assert.equal(rest.district.status, 0, rest.district.stdout + rest.district.stderr);
      assert.match(rest.district.stdout, /^ACCEPTED: d002 \(5 stations, 6 segments, 2 lines, 1 transfer, 2 portals\)$/m);
      assert.equal(rest.final.status, 0, rest.final.stdout + rest.final.stderr);
      assert.match(rest.final.stdout, /^ACCEPTED: d002$/m);
      const bad = runGate(ctx, 'd003', facts);
      assert.notEqual(bad.status, 0);
      assert.match(bad.stdout, /title/);
    } finally {
      rmSync(ctx.root, { recursive: true, force: true });
    }
  }
});

test('real git: a mirrored copy of a merged district passes the gate but fails the check', { skip: !hasGit && 'git not installed' }, () => {
  const mirroredCopy = {
    id: 'd002',
    title: 'My totally new district',
    stations: GOOD_DISTRICT.stations.map((s, i) => ({
      id: s.id,
      name: `Fresh Stop ${i + 1}`,
      x: 24 - s.x,
      y: s.y,
    })),
    // Swap p1/p2 because x -> 24 - x swaps W and E borders!
    segments: GOOD_DISTRICT.segments.map((seg) => ({
      from: seg.from === 'p1' ? 'p2' : seg.from === 'p2' ? 'p1' : seg.from,
      to: seg.to === 'p1' ? 'p2' : seg.to === 'p2' ? 'p1' : seg.to,
      line: seg.line === 'green' ? 'teal' : seg.line,
    })),
  };
  const ctx = makeRepo((repo) => writeFileSync(join(repo, 'districts', 'd002.json'), JSON.stringify(mirroredCopy)));
  try {
    const r = runGate(ctx, 'd002');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const { district, final } = runRest(ctx, r.status, {
      existing: { 'd001.json': JSON.stringify({ ...GOOD_DISTRICT, id: 'd001' }) },
    });
    assert.notEqual(district.status, 0, district.stdout);
    assert.match(district.stdout, /^REJECTED: .*districts\/d001\.json/m);
    assert.notEqual(final.status, 0);
    assert.match(final.stdout, /^REJECTED: .*districts\/d001\.json/m);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('the district step refuses a gate.json of an unknown kind', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-district-'));
  try {
    for (const gate of [{ kind: 'weird', item_id: 'd001' }, { kind: 'remove', item_id: 'd001' }, { kind: 'remove', path: 'districts/d001.json' }]) {
      writeFileSync(join(root, 'gate.json'), JSON.stringify(gate));
      const r = spawnSync(process.execPath, [DISTRICT, '--gate', join(root, 'gate.json'), '--out', root], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
      assert.notEqual(r.status, 0, JSON.stringify(gate));
      assert.match(r.stdout, /^REJECTED: /m);
      assert.equal(JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8')).accepted, false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
