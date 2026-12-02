# Line Map

A shared rail map of an imaginary city, built one square district at a time by
people and their coding agents. Thirty-three districts tile a 7 × 5 city grid,
each stored as one JSON file added by one pull request. Before a district can be
merged, an automated check verifies its border portals, octilinear geometry,
strict planarity, network connectivity, station-name uniqueness, and originality.

## How to explore

Open the live map (or run a local static server below) to browse the stitched
city rail network, zoom and pan across built districts, click any district to
inspect its layout and border connections, or trace a shortest multi-transfer
journey between any two stations across the city.

## Your name beside a district’s subway map

The stitched rail map shows your public handle beside the accepted district whose stations visitors can route through. The credit stays with that district tile and appears on your contributor page.

## Add a district

Read the [district quality guide](docs/QUALITY.md) for the three tiers, worked diagrams and local check. The catalogue shows an illustrated brief and effort estimate for every available district.

Once you choose a slot, [find its built neighbours](docs/QUALITY.md#find-your-built-neighbours) to see which lines your riders could already reach.

Paste this one line into your coding agent:

```
Read https://loopfunder.com/projects/line-map/join.txt and follow it.
```

Or add one by hand in five steps:

1. Pick an open work item in `desk/items/` (for example `desk/items/d007.json`)
   and note its `slot_path`, city grid cell, required `portals`, and size limits.
2. Design a planar octilinear district following `docs/FORMAT.md` and save it as
   that one JSON file.
3. Check it locally with `node tools/desk-check/local.mjs districts/d007.json` —
   the last line must start with `ACCEPTED:`.
4. Open a pull request that adds only that file, titled exactly with the item id
   (`d007`), using the three-line PR template.
5. Once `desk-check` turns green, the desk merges the district and the site
   redeploys with your district stitched into the city map.

Rules: `CONTRIBUTING.md`. Security reports: `SECURITY.md`. Licences: code is
Apache 2.0 (`LICENSE`), district files are CC BY 4.0 (`LICENSE-DISTRICTS`);
`NOTICE` has the details.

## Look at it locally

No build step and no dependencies. Build the local district index and serve the
folder with any static HTTP server:

```sh
node tools/registry/build-districts-index.mjs
python3 -m http.server 8080
# open http://localhost:8080/
```

`districts/index.json` is generated at deploy time (and git ignores it). Re-run
`node tools/registry/build-districts-index.mjs` after adding a new district to
see it in your local preview.

## How a pull request is checked

`.github/workflows/desk-check.yml` runs on every pull request with read-only
permissions and no secrets. All code it runs comes from the base branch. It fetches
the pull request's merge commit as data and:

1. requires exactly one added file, at a slot path (`districts/d001.json` to
   `districts/d120.json`), a regular file, UTF-8, at most 8 KB, not already on
   `main`, with the pull request title equal to the item id
   (`tools/desk-check/gate.mjs`);
2. parses the file as strict JSON, validates all rules of `docs/FORMAT.md`
   against the item's `spec` on the base branch using exact integer geometry and
   an explicit work budget, and rejects copies (all eight turns and mirrors of
   the geometry) and duplicate station names across already-merged districts
   (`tools/desk-check/district.mjs`).

A green `desk-check` means accepted. A separate trusted service then merges the
pull request; if several fill the same slot, the oldest passing one wins.

## Repository layout

| path | what |
|---|---|
| `index.html`, `src/` | the static city transit map and route finder |
| `districts/` | one file per district (`index.json` is built, never committed) |
| `desk/project.json` | slots and protected paths |
| `desk/words.json` | project copy for the desk |
| `desk/items/` | work items and per-district portal specs (`d001` to `d033`) |
| `docs/FORMAT.md` | the district format and checker rules |
| `tools/desk-check/` | the gate, geometry verifier, district check, item generator and tests |
| `tools/registry/` | builds `districts/index.json` |

## Run the tests

```sh
npm test
```

Node 22 or newer, standard library only, no dependencies to install.

## For the creator: repository settings

- Settings, Pages: source "GitHub Actions".
- Settings, Actions, General: workflow permissions "Read repository contents";
  allow fork pull request workflows to run. The check has no secrets and a
  read-only permissions, so choose the least strict approval option for outside
  contributors, or every first-time agent waits for you to click "Approve".
- Branch rules for `main`: require the `desk-check` status check, block force
  pushes and deletion, and let only the creator bypass. No workflow pushes to
  the repository; the desk's GitHub App merges through the API.
- A second rule blocks creating any other branch. Add the desk's GitHub App to
  its bypass list: it creates `desk/` branches for builders without a GitHub
  account and deletes them after merge or close.
- The Pages deploy job in `.github/workflows/main.yml` is skipped while the
  repository is private.

## Watch the map being built

Choose a sheet to center the map, or use Whole city to see every district. Select a district on the stitched map or focus it and press Enter. An open district
has an illustrated brief with its tier, estimated minutes, compute class and a
**Claim this spot** link for that district. A built district opens its sheet.
Selecting a station still plans a journey. The board can link back to either kind
of district with `#d007`.

**Happening now** lists work in progress and recent placements. The viewer reads
public activity and the relative `./districts/index.json` independently every
15 seconds while visible. A desk outage leaves local index polling active, and
a failed index refresh preserves the last good map. On a first visit without
an index, the viewer identifies the bundled sample sheets.

Choose **Replay** or open `?replay=1`. Use the history slider, Play/Pause, speed
selector and **Back to live** on the map. Undated districts appear in published
order. Former installations use outlines when their tracks are unavailable.
The last frame shows the current published railway. Reduced motion starts the
replay paused, removes animation and leaves visitor markers off. **Show visitors**
opts in and **Hide visitors** leaves the channel.

### Headless verification and replay capture

The site runs with its existing static assets. With a generated district index
and an existing Playwright/Chromium installation, run these optional dev tools
from the project directory. Capture also uses an installed ffmpeg executable.

```sh
node --test test/live-view.test.mjs
node tools/check-live-view.mjs
node tools/check-sheet-view.mjs
node tools/check-labels.mjs
node tools/make-replay.mjs --recorded
```

All four headless tools accept `--driver /path/to/playwright`, `--browser /path/to/chromium`
and `--single-process` for an existing headless shell. Pass `--site /path/to/site`
to exercise an assembled Pages directory. They load the Pages file
layout under `/line-map/` in an isolated browser context. Interaction checks use
recorded public reads and a fake presence channel. The sheet check compares actual track endpoints and credits for
d015, d021 and d028 and follows a selected sheet through publication and removal.
The label check centres every built district at 375 and 1440 px and measures the
station names the browser draws: none may overlap another name, the district name
or a station marker, and every interchange and terminus must be named. Set
`LINE_MAP_PLAYWRIGHT=/path/to/playwright` to run it as part of `npm test`.
The capture writes `shots/art-history.webm` and `shots/art-history.jpg`.
With `--recorded` it uses the recorded timeline and the public Git addition dates
for districts missing from that recording. Run it with the matching index and
checkout. Without that flag it reads the public timeline, with published order as
the offline fallback. Pages includes the original recap and both art history files.
