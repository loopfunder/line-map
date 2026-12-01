# District format

A district is one JSON file, `districts/<id>.json`, where `<id>` is `d001` to `d120`. It is data,
never code: one square `24 × 24` neighborhood tile of a shared imaginary city's rail network.
Every accepted district stitches seamlessly onto the city grid through pre-assigned border portals.

The checker is `tools/desk-check/district.mjs`. Before a district is accepted, the checker verifies
every portal connection, enforces octilinear geometry (horizontal, vertical, or 45 degrees), proves
the drawing is strictly planar, checks network and line connectivity, enforces the item's size
limits from the base branch, and rejects copies and duplicate station names.

## Coordinate system

Each district sits on a whole-number grid from `0` to `24` in both `x` (west to east) and `y`
(north to south):

- **Border edges** hold the item's required portals:
  - `N` (north): `(pos, 0)`
  - `S` (south): `(pos, 24)`
  - `W` (west): `(0, pos)`
  - `E` (east): `(24, pos)`
- **Stations** sit strictly inside the tile at whole-number coordinates `x` in `2..22` and `y` in
  `2..22` (at least 2 units from every border edge).
- **Line colors** come from a fixed six-color palette shared across the whole city:
  `red` (Crimson), `blue` (Harbor), `green` (Park), `amber` (Gold), `purple` (Civic), `teal` (Canal).

## Format example

This small five-station drawing illustrates the JSON fields. A starter submission needs at least seven stations. See the [quality guide](QUALITY.md) for admission limits and a checked example at each tier.

For an item whose `spec.portals` has `p1` (`E` at `6`, `green`) and `p2` (`S` at `12`, `red`):

```json
{
  "id": "d004",
  "title": "Harbor Point",
  "author_note": "Crimson trunk meets the Park curve at Signal Cross.",
  "stations": [
    { "id": "s1", "name": "Breakwater", "x": 12, "y": 18 },
    { "id": "s2", "name": "Signal Cross", "x": 12, "y": 12 },
    { "id": "s3", "name": "Beacon Hill", "x": 6, "y": 6 },
    { "id": "s4", "name": "North Jetty", "x": 12, "y": 6 },
    { "id": "s5", "name": "East Cove", "x": 18, "y": 6 }
  ],
  "segments": [
    { "from": "p2", "to": "s1", "line": "red" },
    { "from": "s1", "to": "s2", "line": "red" },
    { "from": "s2", "to": "s3", "line": "red" },
    { "from": "p1", "to": "s5", "line": "green" },
    { "from": "s5", "to": "s4", "line": "green" },
    { "from": "s4", "to": "s2", "line": "green" }
  ]
}
```

## Top-level fields

| field | required | rule |
| --- | --- | --- |
| `id` | yes | the item id (`d001` to `d120`), equal to the file name without `.json` |
| `title` | yes | 1 to 60 Unicode code points, with visible plain text |
| `author_note` | no | up to 200 Unicode code points of plain text |
| `stations` | yes | non-empty array of station objects (hard max 24; see item `spec`) |
| `segments` | yes | non-empty array of segment objects (hard max 48; see item `spec`) |

No other top-level keys are allowed. Use UTF-8 JSON, at most 8,192 bytes, with no BOM, duplicate
keys, or more than five levels of object and array nesting. Plain text excludes unpaired
surrogates, controls, bidirectional formatting, and invisible formatting except joiners and
variation selectors used in written text. Keep URLs out of all fields. The checker looks for
explicit schemes, protocol-relative addresses, and common bare domains in the decoded text.

### Station fields

Each object in `stations` has exact keys:

| field | rule |
| --- | --- |
| `id` | unique station identifier matching `s1` to `s999` (`/^s[1-9][0-9]{0,2}$/`) |
| `name` | 2 to 32 characters, plain ASCII (`A-Z`, `a-z`, `0-9`, space, `-`, `'`, `.`), starting with a letter, ending with a letter/digit/period, no leading/trailing/double spaces, no URLs |
| `x` | exact whole number from `2` to `22` |
| `y` | exact whole number from `2` to `22` |

### Segment fields

Each object in `segments` has exact keys:

| field | rule |
| --- | --- |
| `from` | a station `id` (`s1`..) or a portal `id` (`p1`..) from the item's `spec.portals` |
| `to` | a station `id` or portal `id`, different from `from` |
| `line` | one of `"red"`, `"blue"`, `"green"`, `"amber"`, `"purple"`, `"teal"` |

## Rules the checker enforces

1. **Every portal connected perpendicularly on its exact line.** Each portal listed in
   `desk/items/<id>.json` under `spec.portals` must appear in **exactly one** segment. That segment
   must connect the portal to a **station** (never directly to another portal), use `portal.line`,
   and enter the tile perpendicularly:
   - `N` or `S` portal: connected station must have `station.x === portal.pos` (vertical entry).
   - `E` or `W` portal: connected station must have `station.y === portal.pos` (horizontal entry).
2. **Station spacing.** Every pair of stations must be separated by at least 2 units in `x` or `y`
   (`max(|x1 - x2|, |y1 - y2|) >= 2`).
3. **Octilinear segments.** Every segment must have non-zero length and run strictly horizontally
   (`dy === 0`), vertically (`dx === 0`), or at 45 degrees (`|dx| === |dy|`).
4. **Strictly planar drawing.** Segments may meet **only** at a shared station endpoint:
   - No duplicate segments between the same pair of endpoints (even on different lines).
   - No crossings (neither at integer nor half-integer points): if two lines cross, place a
     transfer station at the crossing point and split both segments there.
   - No T-junctions or collinear overlaps (including two segments leaving the same station in the
     exact same compass direction).
   - No station or portal may lie on the interior of any segment.
5. **Connected network.** Every portal and every station in the district must be reachable from
   every other portal and station through the segment graph (one connected component, no isolated
   stations or disconnected islands).
6. **Connected, non-trivial lines.** Every line color used in `segments` must form **one connected
   subgraph** using only segments of that color (so a line cannot break into fragments to fake
   transfers). Each used line must have at least 2 segments and serve at least 2 stations; a local
   line with no border portal must serve at least 3 stations.
7. **Fits its item spec.** Read from `desk/items/<id>.json` on the base branch:
   - `stations.length` between `spec.min_stations` and `spec.max_stations`;
   - `segments.length` at most `spec.max_segments`;
   - distinct line colors used at least `spec.min_lines`;
   - transfer stations (stations served by 2 or more distinct lines) at least `spec.min_transfers`.
8. **Unique names and original geometry.**
   - Every station `name` must be unique (case-insensitively) within the district **and** across
     all districts already merged in `districts/`.
   - **Copy symmetries:** A district whose geometry (station positions and segment endpoints,
     ignoring station names, IDs, line colors, segment directions, and array order) equals any
     already-merged district in `districts/` under any of the **eight symmetries of the square**
     (0°, 90°, 180°, 270° rotations and their four mirror reflections of `[0, 24] × [0, 24]`) is
     rejected as a copy. The same eight symmetries also apply to the interior track drawing.
     For that comparison, leave out portal-to-station segments and join consecutive collinear
     pieces into a single stroke. Reattaching border portals or moving or adding stops along
     those same interior strokes still leaves a copy.
9. **Verification budget.** Geometry, connectivity, fingerprinting and comparisons with
   merged districts use a 50,000-step work budget. Parsing is bounded by the byte and depth
   limits, and the catalogue is bounded by the 120 district slots. A submission that exceeds
   the budget is rejected as too large to verify.

10. **Quality floor.** The item sets the minimum interior track axes, station span in both dimensions, independent circuits and distance from each accepted drawing. The [quality guide](QUALITY.md) defines each measure and explains the base-branch legacy ledger.

## What the checker reports

For an accepted district the check prints:

```
ACCEPTED: d007 (7 stations, 8 segments, 2 lines, 1 transfer, 2 portals)
```

## Checking your district locally

```sh
node tools/desk-check/local.mjs districts/d007.json
```

The last line starts with `ACCEPTED` or `REJECTED`. The same check runs on your pull request.

## Advice on making a good one

1. **Read the item file first.** Open `desk/items/<id>.json` and sketch every portal in
   `spec.portals` on a `24 × 24` sketch. Notice that all city portals sit at `pos` 6, 12, or 18.
2. **Start from the portal entries.** Place one station directly inward from each portal (for
   example 4 to 6 units inside) along its required horizontal or vertical entry line.
3. **Use 45-degree diagonals for character.** Draw at least three interior track axes. A diagonal curve can lead riders from one corridor to another.
   Remember that two 45-degree lines only meet at an integer point when the parity of `x + y`
   matches—keep coordinates even (or shift by 1) when placing an interchange at a diagonal crossing.
4. **Build real interchanges.** Where two trunk lines cross, place a named transfer station and
   split both lines at that station. If your item has only one portal line color, add a local line
   of 3+ stations in a second color that meets the trunk at one or more transfer hubs.
5. **Invent distinct, grounded names.** Check existing files in `districts/` so none of your
   station names collide with already-merged districts, and give your neighborhood a cohesive sense
   of place.
