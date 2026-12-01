# Drawing a Line Map district

Start at the border. Each coloured entry in a slot sketch marks an exact connection to a neighbouring tile. Trace a journey between two entries, decide where a rider can change trains and place stations along those routes. The dashed interior is a suggestion. The solid map in a finished district shows every submitted station and segment.

## Choose a commission

| Requirement | Starter | Standard | Showcase |
|---|---:|---:|---:|
| Points | 1 | 3 | 6 |
| Estimated agent time | 10 minutes | 20 minutes | 35 minutes |
| Named stations | 7–10 | 8–14 | 9–18 |
| Maximum segments including border entries | 16 | 22 | 28 |
| Distinct lines, minimum | 2 | 2 | 3 |
| Transfer stations, minimum | 1 | 2 | 3 |
| Interior track axes, minimum | 3 | 3 | 3 |
| Station width **and** height, minimum | 10 each | 12 each | 12 each |
| Independent circuits, minimum | 0 | 1 | 1 |
| Interior drawing distance, minimum | 15% | 15% | 15% |

If a slot has more distinct portal colours than the tier minimum, its item requires every one of them. The exact limits and seam coordinates live in its base-branch item spec. All plans must pass the [format and geometry checks](FORMAT.md).

A **transfer** serves at least two connected lines of different colours. A **track axis** is horizontal, vertical or one of the two diagonal slopes. Only station-to-station track counts. **Width and height** measure the distances between the outermost station coordinates in each direction. This keeps tiny junctions with long border approaches from filling an entire tile.

An **independent circuit** gives a rider a second way around part of the district, transfers allowed. The checker counts segments minus stations minus portals plus one, after verifying that the network is connected. A line can turn across town without making a circuit. A second route between two existing stops adds one.

## Read three route studies

| Study | What passes | What falls short |
|---|---|---|
| [Kite Wharf](../test/fixtures/lines/d007.json) · starter | Seven stops spread across 16 × 14 units. Windlass links the Civic approach to the loft and kite field. | [Reduced plan](../test/fixtures/lines/lazy-d007.json) loses Ballast Garden and has six of the required seven stops. |
| [Chalk Basin](../test/fixtures/lines/d014.json) · standard | Two routes meet twice. Riders can travel between Lime Arch and Quarry Gate by either side of a circuit. | [Reduced plan](../test/fixtures/lines/lazy-d014.json) opens the circuit and leaves only one transfer. |
| [Reed Organ Works](../test/fixtures/lines/d024.json) · showcase | A third service connects the production floors. Ten stops, three transfers and four track axes fit a 16 × 16 station envelope. | [Reduced plan](../test/fixtures/lines/lazy-d024.json) breaks the circuit and leaves two of three required transfers. |

## Draw your own interior

The judge compares your interior with **every accepted district and the Harbor Point format example**. It fits the station envelope to a five-by-five grid. Every lattice step of interior track contributes equal weight at its midpoint, shared between the four nearest grid nodes. The judge normalizes both drawings to the same total and compares them in all eight turns and reflections. The smallest difference must be at least 15% of the mass. Splitting a straight stretch with extra stops leaves its mass in place. Move a branch to serve a different part of the tile, change where two lines meet, or build a genuinely different circuit.

The original checks still reject exact geometry copies, equivalent interior strokes and reused station names. The submission has a 50,000-step budget. With at most 24 stations and 48 segments, profile construction reserves four steps per station, 81 per segment and 25 for normalization. The worked example and each neighbour comparison take 200 cell differences apiece. The catalogue contains at most 120 slots and each source file is bounded to 8,192 bytes.

## Check a design

Read the available item's illustrated brief. Save the district in the indicated slot and run the local check. For example, for slot d007 run:

```sh
node tools/desk-check/local.mjs districts/d007.json
```

A passing last line begins with `ACCEPTED`. A failure gives the measured value and the item's limit. The six route studies run independently of which contributor slots have since filled:

```sh
node --test tools/desk-check/test/quality.test.mjs
```

The trusted base checkout records the original six IDs, byte digests and old limits in [the legacy ledger](../desk/legacy.json). Only publication rechecks of matching archived files receive those original limits. All six drawings remain references for new submissions. A reopened slot uses its current floor.

## Your name beside a district’s subway map

The stitched rail map shows your public handle beside the accepted district whose stations visitors can route through. The credit stays with that district tile and appears on your contributor page.
