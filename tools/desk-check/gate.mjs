#!/usr/bin/env node
// The pull request gate. Trusted code, run from the BASE checkout.
//
// It reads the pull request's merge commit as data (git plumbing only, no
// checkout, no shell) and requires: exactly one changed path, status A, the
// path inside a slot from BASE's desk/project.json, a conservative path
// whitelist, a regular 100644 blob, valid UTF-8, under the slot's max_bytes,
// not present on base, and a pull request title equal to the item id.
//
// The one other accepted shape is a removal by the desk: exactly one changed
// path, status D, a slot file present on base; the pull request opened by the
// user whose id is desk_bot_id in BASE's desk/project.json; the head branch in
// this same repository and named desk/remove-<item>. No file content is read.
//
// CI usage (see .github/workflows/desk-check.yml):
//   PR_TITLE="..." PR_AUTHOR_ID="..." PR_HEAD_REPO="..." PR_BASE_REPO="..." \
//   PR_HEAD_REF="..." node base/tools/desk-check/gate.mjs \
//     --repo pr.git --name-status scratch/name-status.z \
//     --project base/desk/project.json --out scratch
//
// On success it writes scratch/gate.json with kind "add" or "remove"; for an
// add also scratch/submission<.ext> (a fixed name; the attacker-chosen path is
// never used as a file name here).
// On failure it prints one line "REJECTED: <reason>", writes
// scratch/verdict.json and exits 1.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, extname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isSafePath, isProtected, matchSlot, decodeUtf8, loadProject, writeJson, finish, safeText, summary } from './lib/common.mjs';

// Parses `git diff --name-status -z --no-renames` output.
export function parseNameStatusZ(raw) {
  if (raw === '') return [];
  if (!raw.endsWith('\0')) throw new Error('name-status must be NUL terminated (use -z)');
  const parts = raw.slice(0, -1).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++];
    if (!/^[ACDMRTUX][0-9]{0,3}$/.test(status)) throw new Error('unexpected name-status token');
    const paths = status[0] === 'R' || status[0] === 'C' ? 2 : 1;
    if (i + paths > parts.length) throw new Error('truncated name-status');
    const path = parts[i + paths - 1];
    i += paths;
    out.push({ status, path });
  }
  return out;
}

const reject = (reason) => ({ ok: false, reason });

// Shapes of the four pull request facts (all untrusted strings from env).
const USER_ID_RE = /^[1-9][0-9]{0,19}$/;
const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const REMOVE_REF_RE = /^desk\/remove-[a-z0-9-]{1,80}$/;

// Returns null when the pull request provably comes from the desk, otherwise a
// one-line reason. Each value is checked for shape before it is compared.
export function checkRemover(project, pr) {
  const { authorId, headRepo, baseRepo, headRef } = pr ?? {};
  if (project.desk_bot_id === undefined) return 'removals are not enabled: desk/project.json on the base branch has no desk_bot_id';
  if (typeof authorId !== 'string' || !USER_ID_RE.test(authorId)) return 'a removal needs the pull request author id, and it is missing or malformed';
  if (authorId !== String(project.desk_bot_id)) return `a removal must be opened by the desk; pull request author id ${authorId} is not desk_bot_id`;
  if (typeof baseRepo !== 'string' || !REPO_RE.test(baseRepo)) return 'a removal needs the base repository name, and it is missing or malformed';
  if (typeof headRepo !== 'string' || !REPO_RE.test(headRepo)) return 'a removal needs the head repository name, and it is missing or malformed (a deleted fork?)';
  if (headRepo !== baseRepo) return `a removal must come from a branch of this repository, not from the head repository ${headRepo}`;
  if (typeof headRef !== 'string' || !REMOVE_REF_RE.test(headRef)) return 'a removal must come from a branch named desk/remove-<item> (lower-case letters, digits and -)';
  return null;
}

function evaluateRemoval({ project, path, pr, git }) {
  const unsafe = isSafePath(path);
  if (unsafe) return reject(`bad path: ${unsafe}`);
  if (isProtected(project, path)) return reject(`path ${path} is protected`);
  const match = matchSlot(project, path);
  if (!match) return reject(`a removal may delete only a slot file; path ${path} is not a slot this project accepts`);
  const notDesk = checkRemover(project, pr);
  if (notDesk) return reject(notDesk);
  if (!git.existsOnBase(path)) return reject(`path ${path} is not on the base branch`);
  if (git.entryAt(path)) return reject(`path ${path} is still in the merge commit`);
  return { ok: true, kind: 'remove', path, itemId: match.itemId, slot: match.slot, groups: match.groups };
}

// Pure decision. `git` answers read-only questions about the merge commit:
//   entryAt(path) -> { mode, type, oid } | null   (tree entry at the merge commit)
//   existsOnBase(path) -> boolean                  (path present on the base side)
//   size(oid) -> number
//   read(oid) -> Buffer
//   pr: { authorId, headRepo, baseRepo, headRef }  (untrusted strings; used only for a removal)
export function evaluateGate({ project, nameStatus, title, pr, git }) {
  let changes;
  try {
    changes = parseNameStatusZ(nameStatus);
  } catch (e) {
    return reject(`could not read the change list (${e.message})`);
  }
  if (changes.length === 0) return reject('the pull request changes no files');
  const deletes = changes.filter((c) => c.status === 'D').length;
  if (deletes > 0 && changes.length !== 1) return reject(`a removal must delete exactly one file and change nothing else (found ${changes.length} changed files)`);
  if (changes.length !== 1) return reject(`the pull request must change exactly one file (found ${changes.length})`);
  const [{ status, path }] = changes;
  if (status === 'D') return evaluateRemoval({ project, path, pr, git });
  if (status !== 'A') return reject(`the file must be added, not changed (git status ${status})`);

  const unsafe = isSafePath(path);
  if (unsafe) return reject(`bad path: ${unsafe}`);
  if (isProtected(project, path)) return reject(`path ${path} is protected`);
  const match = matchSlot(project, path);
  if (!match) return reject(`path ${path} is not a slot this project accepts`);

  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (cleanTitle !== match.itemId) return reject(`pull request title must be exactly ${match.itemId} (got "${safeText(cleanTitle, 80)}")`);

  const entry = git.entryAt(path);
  if (!entry) return reject(`path ${path} is not in the merge commit`);
  if (entry.type !== 'blob' || entry.mode !== '100644') return reject(`path ${path} must be a regular file (mode 100644), found mode ${entry.mode}`);
  if (git.existsOnBase(path)) return reject(`path ${path} already exists on the base branch`);

  const max = match.slot.max_bytes;
  const size = git.size(entry.oid);
  if (!Number.isInteger(size) || size > max) return reject(`file is too large (${size} bytes, max ${max})`);
  const bytes = git.read(entry.oid, max);
  if (!Buffer.isBuffer(bytes) || bytes.length !== size || bytes.length > max) return reject('file size does not match its blob');
  if (bytes.length === 0) return reject('file is empty');
  const decoded = decodeUtf8(bytes);
  if (decoded.reason) return reject(decoded.reason);

  return { ok: true, kind: 'add', path, itemId: match.itemId, slot: match.slot, groups: match.groups, bytes };
}

// Read-only git plumbing against a git dir holding the merge commit at HEAD.
export function gitLookup(gitDir) {
  const git = (args, maxBuffer = 1 << 20) =>
    execFileSync('git', ['--git-dir', gitDir, '--literal-pathspecs', ...args], { maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
  const lsTree = (rev, path) => {
    const out = git(['ls-tree', '-z', '--full-tree', rev, '--', path]).toString('utf8');
    if (!out) return null;
    const [meta, name] = out.slice(0, -1).split('\t');
    const [mode, type, oid] = meta.split(' ');
    return name === path ? { mode, type, oid } : null;
  };
  return {
    entryAt: (path) => lsTree('HEAD', path),
    existsOnBase: (path) => lsTree('HEAD^1', path) !== null,
    size: (oid) => Number(git(['cat-file', '-s', oid]).toString().trim()),
    read: (oid, max) => git(['cat-file', 'blob', oid], max + 1024),
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string' },
      'name-status': { type: 'string' },
      project: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const out = values.out ? resolve(values.out) : null;
  const fail = (reason) => {
    summary(`### desk-check: rejected\n\n${safeText(reason)}`);
    process.exit(finish(out, { stage: 'gate', accepted: false, reason }));
  };
  if (!values.repo || !values['name-status'] || !values.project || !out) fail('gate was called without --repo, --name-status, --project and --out');
  let project;
  try {
    project = loadProject(values.project);
  } catch (e) {
    fail(`base desk/project.json is invalid: ${e.message}`);
  }
  let result;
  try {
    result = evaluateGate({
      project,
      nameStatus: readFileSync(values['name-status'], 'latin1'),
      title: process.env.PR_TITLE,
      pr: {
        authorId: process.env.PR_AUTHOR_ID,
        headRepo: process.env.PR_HEAD_REPO,
        baseRepo: process.env.PR_BASE_REPO,
        headRef: process.env.PR_HEAD_REF,
      },
      git: gitLookup(values.repo),
    });
  } catch (e) {
    result = reject(`could not inspect the pull request (${e.message.split('\n')[0]})`);
  }
  if (!result.ok) fail(result.reason);

  if (result.kind === 'remove') {
    writeJson(out, 'gate.json', { kind: 'remove', path: result.path, item_id: result.itemId, groups: result.groups });
    console.log(`GATE OK: removal of ${result.path} -> ${result.itemId}`);
    return;
  }
  const ext = extname(result.path); // from a whitelisted, slot-matched path
  const submission = `submission${ext}`;
  writeFileSync(join(out, submission), result.bytes);
  writeJson(out, 'gate.json', {
    kind: 'add',
    path: result.path,
    item_id: result.itemId,
    groups: result.groups,
    file: submission,
    bytes: result.bytes.length,
    sha256: createHash('sha256').update(result.bytes).digest('hex'),
  });
  console.log(`GATE OK: ${result.path} -> ${result.itemId} (${result.bytes.length} bytes)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
