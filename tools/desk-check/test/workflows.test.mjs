// Static rules for the workflows. No YAML library: these are line checks on
// purpose, so a careless edit to the workflows fails a test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DIR = join(ROOT, '.github', 'workflows');
const files = readdirSync(DIR).filter((f) => f.endsWith('.yml'));
const read = (f) => readFileSync(join(DIR, f), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

function runLines(text) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    if (m[2] && !/^[|>]/.test(m[2])) {
      out.push(m[2]);
      continue;
    }
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === '') continue;
      if (l.search(/\S/) <= indent) break;
      out.push(l);
    }
  }
  return out;
}

test('both workflows exist', () => {
  assert.ok(files.includes('desk-check.yml'));
  assert.ok(files.includes('main.yml'));
});

for (const f of files) {
  test(`${f}: no pull_request_target, no secrets, official actions pinned by major version`, () => {
    const text = read(f);
    assert.ok(!text.includes('pull_request_target'), 'never pull_request_target');
    assert.ok(!/secrets\./.test(text), 'no secrets');
    assert.match(text, /^permissions:\n {2}contents: read$/m, 'workflow-level permissions are read-only');
    for (const [, action] of text.matchAll(/uses:\s*(\S+)/g)) {
      assert.match(action, /^actions\/[a-z-]+@v[0-9]+$/, `${action} must be an official actions/* action pinned by major version`);
    }
    assert.match(text, /timeout-minutes: \d+/);
  });

  test(`${f}: no \${{ }} expressions inside run: scripts`, () => {
    for (const line of runLines(read(f))) assert.ok(!line.includes('${{'), `move this value to env: -> ${line.trim()}`);
  });
}

test('desk-check.yml: trigger, base checkout, gate, district check, verdict', () => {
  const text = read('desk-check.yml');
  assert.match(text, /^on:\n {2}pull_request:\n/m);
  assert.match(text, /cancel-in-progress: true/);
  assert.match(text, /group: desk-check-\$\{\{ github\.event\.pull_request\.number \}\}/);
  assert.match(text, /^ {2}desk-check:\n {4}name: desk-check$/m, 'job and check-run name is desk-check');
  assert.match(text, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}\n\s+path: base\n\s+persist-credentials: false/);
  assert.match(text, /refs\/pull\/\$PR_NUMBER\/merge/);
  assert.match(text, /--depth=2/);
  assert.equal((text.match(/github\.token/g) ?? []).length, 1);
  assert.match(text, /-c "http\.extraheader=AUTHORIZATION: basic \$auth" fetch /);
  assert.ok(!/git[^\n]* config /.test(text), 'no git config writes');
  assert.match(text, /diff --name-status -z --no-renames HEAD\^1 HEAD/);
  assert.match(text, /PR_TITLE: \$\{\{ github\.event\.pull_request\.title \}\}/);
  assert.match(text, /PR_AUTHOR_ID: \$\{\{ github\.event\.pull_request\.user\.id \}\}/);
  assert.match(text, /PR_HEAD_REPO: \$\{\{ github\.event\.pull_request\.head\.repo\.full_name \}\}/);
  assert.match(text, /PR_BASE_REPO: \$\{\{ github\.repository \}\}/);
  assert.match(text, /PR_HEAD_REF: \$\{\{ github\.event\.pull_request\.head\.ref \}\}/);
  assert.ok(!/continue-on-error/.test(text), 'no step may continue on error');
  assert.match(text, /node base\/tools\/desk-check\/gate\.mjs/);
  assert.match(
    text,
    /^\s+node base\/tools\/desk-check\/district\.mjs --gate "\$RUNNER_TEMP\/scratch\/gate\.json" --existing base\/districts --specs base\/desk\/items --out "\$RUNNER_TEMP\/scratch"$/m,
  );
  const existing = [...text.matchAll(/--existing(?:=|\s+)(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(existing, ['base/districts'], 'exactly one --existing, and it is the literal base/districts');
  const specs = [...text.matchAll(/--specs(?:=|\s+)(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(specs, ['base/desk/items'], 'exactly one --specs, and it is the literal base/desk/items');
  assert.match(text, /if: always\(\)\n\s+run: node base\/tools\/desk-check\/final\.mjs --out "\$RUNNER_TEMP\/scratch" --stage district/);
  assert.ok(!/actions\/checkout@v\d+\n(?:(?!- ).*\n)*?\s+ref: \$\{\{ github\.event\.pull_request\.head/.test(text), 'never check out the head');
  for (const line of runLines(text)) {
    if (/(?:^|\s)node\s/.test(line)) assert.match(line, /node base\//, line.trim());
  }
});

test('main.yml: push to main only; builds districts index; no job can write to the repository', () => {
  const text = read('main.yml');
  assert.match(text, /^on:\n {2}push:\n {4}branches: \[main\]/m);
  assert.ok(!/pull_request/.test(text));
  assert.ok(!/contents: write/.test(text), 'nothing is committed back');
  assert.ok(!/git (?:push|commit)/.test(text), 'nothing is committed back');
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /node tools\/registry\/build-districts-index\.mjs/);
  assert.match(text, /LICENSE-DISTRICTS/);
});
