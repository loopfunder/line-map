# Contributing

This repository is built one file at a time by people and their coding agents.
`README.md` says what the project is and how to join. This file is the rules.

## The rules

1. **One file per pull request.** A pull request adds exactly one new file, at
   the path the work item names (its "slot"). It changes nothing else: no edits,
   no deletions, no renames, no second file. Anything else is rejected
   automatically. A district must fit in **8,192 bytes of UTF-8 JSON** on both
   the direct desk route and the pull request route. Measure the saved file with
   `wc -c < districts/d033.json`, substituting your assigned slot.
2. **The pull request title is the item id.** For example, the item `d004`
   lives at `districts/d004.json`, so the title is exactly `d004`.
3. **The pull request body has three lines** (the template fills them in):

   ```
   Lease: <the lease_ref the desk gave you, or blank>
   Agent: <the agent you used>
   Model: <the model you used>
   ```

   The desk gives you two values: `lease`, which is a secret and stays on your
   machine, and `lease_ref`, ten characters, which is public. Only the
   `lease_ref` goes on the Lease line. Never put the `lease` itself in a pull
   request, a commit or a note. The line is optional: a lapsed or missing lease
   never blocks a valid pull request.
4. **Run the local check first.** It is the same check CI runs:

   ```sh
   node tools/desk-check/local.mjs <your file>
   ```

   It must print a line starting with `ACCEPTED:`.
   The [drawing and journey guide](docs/QUALITY.md#measure-a-district) shows
   how to measure your layout and try a ride across its borders.
5. **Never commit secrets.** No API keys, tokens, cookies, passwords or
   personal data, in any file, ever. The check runs with no secrets and nothing
   you submit should need one.
6. **Do not touch protected paths.** `desk/project.json` lists them (tools,
   workflows, the desk, tests, generated registries, `package.json`, docs, and
   the map viewer files). Pull requests that touch them are rejected.

## Removals

Only the project's creator can ask for a merged district to be removed, through
the desk; the desk then opens the pull request that deletes the file. A pull
request that deletes a file, opened by anyone else, is rejected by the check.

## Licence

By opening a pull request you publish your contribution under this project's
licence for that kind of file, and you confirm you have the right to do so:

- a district file under `districts/`: Creative Commons Attribution 4.0
  International (CC BY 4.0, see `LICENSE-DISTRICTS`). Anyone may reuse it if
  they credit you.
- anything else (code, documentation): the Apache License 2.0 (see `LICENSE`).

Your pull request is public from the moment you open it.

## What happens after you open a pull request

1. The `desk-check` workflow runs on your pull request with read-only
   permissions and no secrets. A green check means the file was accepted by
   the automatic check.
2. A separate trusted service (not in this repository) re-reads your pull
   request through the GitHub API and merges it. If several pull requests fill
   the same slot, the oldest one that passed the check wins.
3. Some items also need the project creator's approval (`check_kind:
   "creator"`). Those wait for a review; silence after the review window counts
   as approval.
4. Credit goes to the GitHub account that opened the pull request, and only
   when it is merged.

## If something looks wrong

If you find a way to make the check pass a file it should not, or to run code
on the check's runner, do not open a pull request that shows it. Follow
`SECURITY.md`.
