#!/usr/bin/env node
// Checks one district file. Data only: parse, validate, verify portals,
// octilinear geometry, planarity, connectivity, item spec, and copy checks.
// Nothing in the file is ever executed or rendered here. Format: docs/FORMAT.md.
//
//   node tools/desk-check/district.mjs districts/d004.json [--existing districts] [--specs desk/items]          (local)
//   node base/tools/desk-check/district.mjs --gate scratch/gate.json --existing base/districts --specs base/desk/items --out scratch   (CI)
//
// --existing is the folder of districts already merged (in CI, base/districts).
// --specs is the folder of work item files (in CI, base/desk/items).
// Both are fixed base paths written in the workflow, never values from the PR.
import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { trackProfile, trackDistance, comparisonSteps } from './lib/track-profile.mjs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseStrictJson } from './lib/strict-json.mjs';
import { finish, safeText, summary, decodeUtf8 } from './lib/common.mjs';
import {
  GRID_SIZE,
  BORDER_MARGIN,
  MAX_STATIONS_HARD,
  MAX_SEGMENTS_HARD,
  DEFAULT_MAX_STEPS,
  LINE_COLORS,
  LINE_SET,
  SIDE_SET,
  budgetError,
  normalizeName,
  verifyNetwork,
} from './lib/geometry.mjs';

export const LIMITS = Object.freeze({
  maxBytes: 8192,
  titleMax: 60,
  noteMax: 200,
  stationNameMin: 2,
  stationNameMax: 32,
  gridSize: GRID_SIZE,
  borderMargin: BORDER_MARGIN,
  maxStations: MAX_STATIONS_HARD,
  maxSegments: MAX_SEGMENTS_HARD,
  maxDepth: 5,
  maxSteps: DEFAULT_MAX_STEPS,
});

const TOP_KEYS = new Set(['id', 'title', 'author_note', 'stations', 'segments']);
const STATION_KEYS = new Set(['id', 'name', 'x', 'y']);
const SEGMENT_KEYS = new Set(['from', 'to', 'line']);
const SPEC_KEYS = ['grid_x', 'grid_y', 'grid_size', 'portals', 'min_stations', 'max_stations', 'max_segments', 'min_lines', 'min_transfers'];
const QUALITY_LIMITS = { min_axes: [1, 4], min_span: [1, 20], min_loops: [0, 48], min_distance: [1, 100] };
// Reserve the interior strokes of the worked Harbor Point format example.
const exampleStations = [[12,18], [12,12], [6,6], [12,6], [18,6]]
  .map(([x,y], i) => ({ id: i + 1, x, y }));
const formatExample = trackProfile(exampleStations, [
  { from: 1, to: 2 }, { from: 2, to: 3 }, { from: 5, to: 4 }, { from: 4, to: 2 },
]);
const PORTAL_KEYS = ['id', 'side', 'pos', 'line'];

const ID_RE = /^d(?:00[1-9]|0[1-9][0-9]|1[01][0-9]|120)$/;
const DISTRICT_FILE_RE = /^d(?:00[1-9]|0[1-9][0-9]|1[01][0-9]|120)\.json$/;
const STATION_ID_RE = /^s[1-9][0-9]{0,2}$/;
const PORTAL_ID_RE = /^p[1-9][0-9]?$/;
const STATION_NAME_RE = /^[A-Za-z][A-Za-z0-9' .-]{0,30}[A-Za-z0-9.]$/;

// Joiners and variation selectors are used by visible text in some writing
// systems and emoji. A title still has to contain a visible base character.
const BAD_CHARS = /[\p{Cc}\p{Zl}\p{Zp}[\p{Default_Ignorable_Code_Point}--[\u200c\u200d\p{Variation_Selector}]]]/v;
const VISIBLE_BASE = /[^\p{White_Space}\p{M}\p{Cf}]/u;
const URL_PATTERNS = [
  /[a-z0-9+.-]:[/\\]{2}/i,
  /\b(?:https?|ftp|data|javascript|vbscript|file|blob|mailto|about|wss?):(?=\S)/i,
  /(?:^|[^\p{L}\p{N}])[/\\]{2}(?=[\p{L}\p{N}\[])/u,
  /\bwww\./i,
  /[\p{L}\p{N}]\.(?:[a-z]{2}|com|net|org|dev|app|xyz|info|biz|site|online|link|click|page|museum|travel|example|xn--[a-z0-9-]+)(?![\p{L}\p{N}-])/iu,
];

function hasUrl(value) {
  const normalized = value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/\u3002/g, '.');
  return URL_PATTERNS.some((re) => re.test(normalized));
}

function checkText(name, value, max, required, errors) {
  if (value === undefined && !required) return;
  if (typeof value !== 'string') return errors.push(`${name} must be text`);
  if ([...value].length > max) return errors.push(`${name} must be at most ${max} characters`);
  if (!value.isWellFormed() || BAD_CHARS.test(value)) {
    return errors.push(`${name} contains invalid Unicode, control, invisible or bidi characters`);
  }
  if (required && !VISIBLE_BASE.test(value)) return errors.push(`${name} must contain visible text`);
  if (hasUrl(value)) errors.push(`${name} contains a URL; remove outside references`);
}

// The gate caps blobs before extraction. Apply the same bound when this
// executable is run directly and when reading files from the base catalogue.
function readDistrictFile(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { reason: 'district must be a regular file' };
    if (stat.size > LIMITS.maxBytes) return { reason: `file is too large (${stat.size} bytes, max ${LIMITS.maxBytes})` };

    const bytes = Buffer.alloc(LIMITS.maxBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > LIMITS.maxBytes) return { reason: `file is too large (max ${LIMITS.maxBytes} bytes)` };
    return decodeUtf8(bytes.subarray(0, length));
  } catch {
    return { reason: 'could not read the district file as a regular file' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Validates an item's `spec` object. Returns null if valid, else a one-line reason.
export function validateSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 'missing or invalid item spec';
  const keys = Object.keys(spec);
  const quality = Object.keys(QUALITY_LIMITS).some(k => Object.hasOwn(spec, k));
  const required = quality ? [...SPEC_KEYS, ...Object.keys(QUALITY_LIMITS)] : SPEC_KEYS;
  if (keys.length !== required.length || !required.every(k => Object.hasOwn(spec, k))) {
    return `item spec must have exact keys ${required.join(', ')}`;
  }
  if (quality) {
    for (const [k, [min, max]] of Object.entries(QUALITY_LIMITS)) {
      if (!Number.isInteger(spec[k]) || spec[k] < min || spec[k] > max) return `item spec ${k} must be a whole number from ${min} to ${max}`;
    }
  }
  if (!Number.isInteger(spec.grid_x) || spec.grid_x < 0 || spec.grid_x > 20) {
    return 'item spec grid_x must be an integer from 0 to 20';
  }
  if (!Number.isInteger(spec.grid_y) || spec.grid_y < 0 || spec.grid_y > 20) {
    return 'item spec grid_y must be an integer from 0 to 20';
  }
  if (spec.grid_size !== GRID_SIZE) {
    return `item spec grid_size must be ${GRID_SIZE}`;
  }
  if (!Array.isArray(spec.portals) || spec.portals.length < 1 || spec.portals.length > 8) {
    return 'item spec portals must be a list of 1 to 8 portals';
  }
  const seenPortalIds = new Set();
  const sidePositions = new Map();
  for (let i = 0; i < spec.portals.length; i++) {
    const p = spec.portals[i];
    if (!p || typeof p !== 'object' || Array.isArray(p)) return `item spec portal ${i + 1} must be an object`;
    const pKeys = Object.keys(p);
    if (pKeys.length !== PORTAL_KEYS.length || !PORTAL_KEYS.every((k) => Object.hasOwn(p, k))) {
      return `item spec portal ${i + 1} must have exact keys ${PORTAL_KEYS.join(', ')}`;
    }
    if (typeof p.id !== 'string' || !PORTAL_ID_RE.test(p.id)) return `item spec portal ${i + 1} has invalid id`;
    if (seenPortalIds.has(p.id)) return `item spec has duplicate portal id "${p.id}"`;
    seenPortalIds.add(p.id);
    if (!SIDE_SET.has(p.side)) return `item spec portal "${p.id}" has invalid side`;
    if (!Number.isInteger(p.pos) || p.pos < BORDER_MARGIN || p.pos > spec.grid_size - BORDER_MARGIN) {
      return `item spec portal "${p.id}" pos must be an integer from ${BORDER_MARGIN} to ${spec.grid_size - BORDER_MARGIN}`;
    }
    if (!LINE_SET.has(p.line)) return `item spec portal "${p.id}" has invalid line`;
    if (!sidePositions.has(p.side)) sidePositions.set(p.side, []);
    for (const prev of sidePositions.get(p.side)) {
      if (Math.abs(prev - p.pos) < 2) {
        return `item spec portals on side ${p.side} are too close (${prev} and ${p.pos})`;
      }
    }
    sidePositions.get(p.side).push(p.pos);
  }
  if (!Number.isInteger(spec.min_stations) || spec.min_stations < 2 || spec.min_stations > MAX_STATIONS_HARD) {
    return `item spec min_stations must be an integer from 2 to ${MAX_STATIONS_HARD}`;
  }
  if (!Number.isInteger(spec.max_stations) || spec.max_stations < spec.min_stations || spec.max_stations > MAX_STATIONS_HARD) {
    return `item spec max_stations must be an integer from min_stations to ${MAX_STATIONS_HARD}`;
  }
  if (!Number.isInteger(spec.max_segments) || spec.max_segments < spec.portals.length || spec.max_segments > MAX_SEGMENTS_HARD) {
    return `item spec max_segments must be an integer from ${spec.portals.length} to ${MAX_SEGMENTS_HARD}`;
  }
  if (!Number.isInteger(spec.min_lines) || spec.min_lines < 1 || spec.min_lines > LINE_COLORS.length) {
    return `item spec min_lines must be an integer from 1 to ${LINE_COLORS.length}`;
  }
  if (!Number.isInteger(spec.min_transfers) || spec.min_transfers < 0 || spec.min_transfers > spec.max_stations) {
    return 'item spec min_transfers must be an integer from 0 to max_stations';
  }
  return null;
}

// Reads and validates desk/items/<itemId>.json from a fixed base folder.
// Throws a one-line Error if missing or malformed; never defaults.
export function loadSpec(specsDir, itemId) {
  if (!ID_RE.test(itemId ?? '')) throw new Error(`invalid item id "${safeText(itemId, 40)}"`);
  const path = join(specsDir, `${itemId}.json`);
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`no item spec found at desk/items/${itemId}.json`);
  }
  let item;
  try {
    item = JSON.parse(raw);
  } catch {
    throw new Error(`desk/items/${itemId}.json is not valid JSON`);
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error(`desk/items/${itemId}.json must be a JSON object`);
  }
  if (item.item_id !== itemId) {
    throw new Error(`desk/items/${itemId}.json item_id does not match ${itemId}`);
  }
  const specErr = validateSpec(item.spec);
  if (specErr) throw new Error(`desk/items/${itemId}.json: ${specErr}`);
  return item.spec;
}

// Only the registry rechecking a published piece calls this function. Both
// root and the ledger originate in the trusted checkout. Fresh additions to a
// reopened slot always take the current limits, including byte-identical ones.
export function publicationSpec(spec, text, itemId, root) {
  const records = JSON.parse(readFileSync(join(root, 'desk', 'legacy.json'), 'utf8'));
  const record = records[itemId];
  if (!record || createHash('sha256').update(text).digest('hex') !== record.sha256) return spec;
  return { ...Object.fromEntries(SPEC_KEYS.map(k => [k, spec[k]])), ...record.limits };
}

// Loads canonical geometry keys and normalized station names for every existing merged district.
export function loadExisting(dir, specsDir, { skipName } = {}) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === skipName || !DISTRICT_FILE_RE.test(name)) continue;
    const id = name.slice(0, 4);
    try {
      const decoded = readDistrictFile(join(dir, name));
      if (decoded.reason) throw new Error(decoded.reason);
      const spec = loadSpec(specsDir, id);
      const parsed = parseDistrictData(decoded.text, { expectedId: id });
      if (!parsed.ok) throw new Error(parsed.errors[0]);
      const { stations, segments } = parsed.district;
      const net = verifyNetwork(stations, segments, spec.portals);
      if (!net.ok) throw new Error(net.errors[0]);
      const names = new Set(stations.map((s) => normalizeName(s.name)));
      out.push({ name, id, key: net.canonicalKey, interiorKey: net.interiorKey, profile: trackProfile(stations, segments), names });
    } catch (error) {
      throw new Error(`could not verify merged districts/${name}: ${error.message}`);
    }
  }
  return out;
}

// Parse and validate district JSON fields, station fields, and segment fields.
// Used both by checkDistrict and by the registry index builder.
export function parseDistrictData(text, { expectedId, gridSize = GRID_SIZE } = {}) {
  const errors = [];
  if (typeof text !== 'string') return { ok: false, errors: ['file is not text'], district: null, bytes: 0 };
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > LIMITS.maxBytes) {
    return { ok: false, errors: [`file is too large (${bytes} bytes, max ${LIMITS.maxBytes})`], district: null, bytes };
  }

  let district;
  try {
    district = parseStrictJson(text, { maxDepth: LIMITS.maxDepth, maxLength: LIMITS.maxBytes, exactIntegers: true });
  } catch (e) {
    errors.push(`not valid district JSON: ${safeText(e.message, 120)}`);
    return { ok: false, errors, district: null, bytes };
  }
  if (!district || typeof district !== 'object' || Array.isArray(district)) {
    errors.push('the file must be a JSON object');
    return { ok: false, errors, district: null, bytes };
  }

  for (const k of Object.keys(district)) {
    if (!TOP_KEYS.has(k)) errors.push(`unknown key "${safeText(k, 40)}"`);
  }

  if (typeof district.id !== 'string' || !ID_RE.test(district.id)) {
    errors.push('id must be a district id from d001 to d120');
  } else if (expectedId !== undefined && district.id !== expectedId) {
    errors.push(`id "${district.id}" must equal the file name (${expectedId})`);
  }
  checkText('title', district.title, LIMITS.titleMax, true, errors);
  checkText('author_note', district.author_note, LIMITS.noteMax, false, errors);

  // Validate stations array.
  const minCoord = BORDER_MARGIN;
  const maxCoord = gridSize - BORDER_MARGIN;
  const seenIds = new Set();
  const seenNames = new Map();
  if (!Array.isArray(district.stations)) {
    errors.push('stations must be an array');
  } else if (district.stations.length === 0) {
    errors.push('stations must not be empty');
  } else if (district.stations.length > MAX_STATIONS_HARD) {
    errors.push(`too many stations (${district.stations.length}, hard max ${MAX_STATIONS_HARD})`);
  } else {
    for (let i = 0; i < district.stations.length; i++) {
      const s = district.stations[i];
      if (!s || typeof s !== 'object' || Array.isArray(s)) {
        errors.push(`station ${i + 1} must be an object`);
        continue;
      }
      for (const k of Object.keys(s)) {
        if (!STATION_KEYS.has(k)) errors.push(`station ${i + 1}: unknown key "${safeText(k, 40)}"`);
      }
      if (typeof s.id !== 'string' || !STATION_ID_RE.test(s.id)) {
        errors.push(`station ${i + 1}: id must match s1..s999`);
      } else if (seenIds.has(s.id)) {
        errors.push(`duplicate station id "${s.id}"`);
      } else {
        seenIds.add(s.id);
      }

      if (typeof s.name !== 'string') {
        errors.push(`station ${i + 1}: name must be text`);
      } else {
        if (BAD_CHARS.test(s.name)) {
          errors.push(`station ${i + 1}: name contains control, invisible or bidi characters`);
        } else if (s.name !== s.name.trim() || s.name.includes('  ')) {
          errors.push(`station ${i + 1}: name "${safeText(s.name, 40)}" must not have leading, trailing or double spaces`);
        } else if (s.name.length < LIMITS.stationNameMin || s.name.length > LIMITS.stationNameMax) {
          errors.push(`station ${i + 1}: name must be ${LIMITS.stationNameMin} to ${LIMITS.stationNameMax} characters`);
        } else if (!STATION_NAME_RE.test(s.name)) {
          errors.push(`station ${i + 1}: name "${safeText(s.name, 40)}" must start with a letter and use only plain ASCII letters, digits, spaces, hyphens, apostrophes or periods`);
        } else if (hasUrl(s.name)) {
          errors.push(`station ${i + 1}: name contains a URL; remove outside references`);
        } else {
          const norm = normalizeName(s.name);
          if (seenNames.has(norm)) {
            errors.push(`duplicate station name "${safeText(s.name, 40)}" (same as "${safeText(seenNames.get(norm), 40)}")`);
          } else {
            seenNames.set(norm, s.name);
          }
        }
      }

      if (!Number.isInteger(s.x) || s.x < minCoord || s.x > maxCoord) {
        errors.push(`station ${i + 1}: x must be an integer from ${minCoord} to ${maxCoord}`);
      }
      if (!Number.isInteger(s.y) || s.y < minCoord || s.y > maxCoord) {
        errors.push(`station ${i + 1}: y must be an integer from ${minCoord} to ${maxCoord}`);
      }
    }
  }

  // Validate segments array.
  if (!Array.isArray(district.segments)) {
    errors.push('segments must be an array');
  } else if (district.segments.length === 0) {
    errors.push('segments must not be empty');
  } else if (district.segments.length > MAX_SEGMENTS_HARD) {
    errors.push(`too many segments (${district.segments.length}, hard max ${MAX_SEGMENTS_HARD})`);
  } else {
    for (let i = 0; i < district.segments.length; i++) {
      const seg = district.segments[i];
      if (!seg || typeof seg !== 'object' || Array.isArray(seg)) {
        errors.push(`segment ${i + 1} must be an object`);
        continue;
      }
      for (const k of Object.keys(seg)) {
        if (!SEGMENT_KEYS.has(k)) errors.push(`segment ${i + 1}: unknown key "${safeText(k, 40)}"`);
      }
      if (typeof seg.from !== 'string' || (!STATION_ID_RE.test(seg.from) && !PORTAL_ID_RE.test(seg.from))) {
        errors.push(`segment ${i + 1}: "from" must be a station id (s1..) or portal id (p1..)`);
      }
      if (typeof seg.to !== 'string' || (!STATION_ID_RE.test(seg.to) && !PORTAL_ID_RE.test(seg.to))) {
        errors.push(`segment ${i + 1}: "to" must be a station id (s1..) or portal id (p1..)`);
      }
      if (typeof seg.line !== 'string' || !LINE_SET.has(seg.line)) {
        errors.push(`segment ${i + 1}: line must be one of ${LINE_COLORS.join(', ')}`);
      }
    }
  }

  return { ok: errors.length === 0, errors, district, bytes };
}

// Full check enforcing all rules of docs/FORMAT.md against the base item spec and existing districts.
export function checkDistrict(text, { expectedId, spec, existing, maxSteps = LIMITS.maxSteps } = {}) {
  const specErr = validateSpec(spec);
  const gridSize = specErr ? GRID_SIZE : spec.grid_size;
  const parsed = parseDistrictData(text, { expectedId, gridSize });
  const errors = [...parsed.errors];
  const done = (stats = null) => ({ ok: errors.length === 0, errors, stats });

  if (specErr) {
    errors.push(specErr);
    return done();
  }
  if (!parsed.district || errors.length > 0) return done();

  const { stations, segments } = parsed.district;

  // Size budget checks from item spec (fast fail before geometry).
  if (stations.length < spec.min_stations || stations.length > spec.max_stations) {
    errors.push(`district has ${stations.length} stations; this item requires ${spec.min_stations} to ${spec.max_stations}`);
  }
  if (segments.length > spec.max_segments) {
    errors.push(`district has ${segments.length} segments; this item allows at most ${spec.max_segments}`);
  }
  if (errors.length > 0) return done();

  // Geometry, portals, planarity, connectivity, line rules.
  const net = verifyNetwork(stations, segments, spec.portals, { gridSize, maxSteps });
  if (!net.ok) {
    errors.push(...net.errors);
    return done();
  }

  const stats = {
    ...net.stats,
    grid_x: spec.grid_x,
    grid_y: spec.grid_y,
    bytes: parsed.bytes,
  };

  // Item spec line and transfer floors.
  if (stats.lines < spec.min_lines) {
    errors.push(`district uses ${stats.lines} ${stats.lines === 1 ? 'line' : 'lines'}; this item requires at least ${spec.min_lines}`);
  }
  if (stats.transfers < spec.min_transfers) {
    errors.push(`district has ${stats.transfers} transfer ${stats.transfers === 1 ? 'station' : 'stations'}; this item requires at least ${spec.min_transfers}`);
  }

  let profile;
  if (spec.min_axes !== undefined) {
    // Charge before computing: at most 20 unit intervals per interior edge,
    // four bin updates each, plus station and segment scans and normalization.
    stats.steps += 4 * stations.length + 81 * segments.length + 25;
    if (stats.steps > maxSteps) return { ok: false, errors: [budgetError(maxSteps)], stats };
    profile = trackProfile(stations, segments);
    stats.axes = profile.axes;
    stats.width = profile.width;
    stats.height = profile.height;
    stats.loops = segments.length - stations.length - spec.portals.length + 1;
    for (const [value, label, floor] of [
      [stats.axes, 'interior track axes', spec.min_axes],
      [stats.width, 'units of station width', spec.min_span],
      [stats.height, 'units of station height', spec.min_span],
      [stats.loops, 'independent loops', spec.min_loops],
    ]) {
      if (value < floor) errors.push(`district has ${value} ${label}; this item requires at least ${floor}`);
    }
  }

  if (profile) {
    stats.steps += comparisonSteps;
    if (stats.steps > maxSteps) return { ok: false, errors: [budgetError(maxSteps)], stats };
    const distance = trackDistance(profile, formatExample);
    if (distance < spec.min_distance) {
      errors.push(`interior track distance from the Harbor Point format example is ${distance.toFixed(2)}%; this item requires at least ${spec.min_distance}%; redraw the interior routes`);
    }
  }

  // Copy & cross-district unique station name check.
  if (errors.length === 0 && Array.isArray(existing)) {
    const names = stations.map((s) => ({ name: s.name, normalized: normalizeName(s.name) }));
    for (const old of existing) {
      stats.steps++;
      if (stats.steps > maxSteps) {
        errors.push(budgetError(maxSteps));
        break;
      }
      if (old.key === net.canonicalKey) {
        errors.push(`this district has the same geometry as districts/${safeText(old.name, 40)} (or a turn/mirror of it); design your own layout`);
        break;
      }
      if (old.interiorKey === net.interiorKey) {
        errors.push(`this district has the same interior track as districts/${safeText(old.name, 40)} (or a turn/mirror of it); design your own layout`);
        break;
      }
      if (profile) {
        stats.steps += comparisonSteps;
        if (stats.steps > maxSteps) {
          errors.push(budgetError(maxSteps));
          break;
        }
        if (!old.profile) {
          errors.push('merged district lacks a verified interior track profile');
          break;
        }
        const distance = trackDistance(profile, old.profile);
        if (distance < spec.min_distance) {
          errors.push(`interior track distance from districts/${safeText(old.name, 40)} is ${distance.toFixed(2)}%; this item requires at least ${spec.min_distance}%; change where the inner routes run`);
          break;
        }
      }
      stats.steps += names.length;
      if (stats.steps > maxSteps) {
        errors.push(budgetError(maxSteps));
        break;
      }
      const dup = names.find(({ normalized }) => old.names?.has(normalized));
      if (dup) {
        errors.push(`station name "${dup.name}" is already used in districts/${safeText(old.name, 40)}; choose a unique name`);
        break;
      }
    }
  }

  return done(stats);
}

export function statsSummary(itemId, stats) {
  if (!stats) return itemId;
  const stWord = stats.stations === 1 ? 'station' : 'stations';
  const segWord = stats.segments === 1 ? 'segment' : 'segments';
  const lineWord = stats.lines === 1 ? 'line' : 'lines';
  const trWord = stats.transfers === 1 ? 'transfer' : 'transfers';
  const pWord = stats.portals === 1 ? 'portal' : 'portals';
  return `${itemId} (${stats.stations} ${stWord}, ${stats.segments} ${segWord}, ${stats.lines} ${lineWord}, ${stats.transfers} ${trWord}, ${stats.portals} ${pWord})`;
}

export function reportMarkdown(itemId, r) {
  const lines = [`### desk-check: district ${safeText(itemId, 10)} ${r.ok ? 'accepted' : 'rejected'}`, ''];
  if (r.stats) {
    lines.push('| metric | value |', '|---|---|');
    lines.push(`| city cell | (${r.stats.grid_x}, ${r.stats.grid_y}) |`);
    lines.push(`| stations | ${r.stats.stations} |`);
    lines.push(`| segments | ${r.stats.segments} |`);
    lines.push(`| lines | ${r.stats.lines} |`);
    lines.push(`| transfers | ${r.stats.transfers} |`);
    lines.push(`| portals | ${r.stats.portals} |`);
    lines.push(`| work steps | ${r.stats.steps} / ${LIMITS.maxSteps} |`);
    lines.push(`| bytes | ${r.stats.bytes} / ${LIMITS.maxBytes} |`);
  }
  for (const e of r.errors.slice(0, 20)) {
    const literal = safeText(e).replace(/[!-/:-@\[-`{-~]/g, '\\$&');
    lines.push(`- ${literal}`);
  }
  return lines.join('\n');
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      gate: { type: 'string' },
      out: { type: 'string' },
      id: { type: 'string' },
      existing: { type: 'string' },
      specs: { type: 'string' },
    },
  });
  let file, itemId, slotName;
  const out = values.out ? resolve(values.out) : null;
  if (values.gate) {
    const gate = JSON.parse(readFileSync(values.gate, 'utf8'));
    if (gate.kind === 'remove') {
      // The gate proved this is the desk deleting one slot file. There is no
      // file to check, nothing is verified, and nothing from the PR is read here.
      if (typeof gate.path !== 'string' || typeof gate.item_id !== 'string') {
        process.exit(finish(out, { stage: 'district', accepted: false, reason: 'gate.json for a removal has no path or item id' }));
      }
      const what = `removal of ${safeText(gate.path, 200)} by the desk`;
      summary(`### desk-check: ${what} accepted`);
      process.exit(finish(out, { stage: 'district', kind: 'remove', accepted: true, item_id: gate.item_id, summary: what }));
    }
    if (gate.kind !== 'add') {
      process.exit(finish(out, { stage: 'district', accepted: false, reason: 'gate.json has an unknown kind' }));
    }
    if (!values.existing) {
      process.exit(finish(out, { stage: 'district', accepted: false, reason: 'the district step was called without --existing (the folder of districts already merged)' }));
    }
    if (!values.specs) {
      process.exit(finish(out, { stage: 'district', accepted: false, reason: 'the district step was called without --specs (the folder of item specs on base)' }));
    }
    file = join(dirname(values.gate), gate.file);
    itemId = gate.item_id;
    slotName = typeof gate.path === 'string' ? basename(gate.path) : undefined;
  } else {
    file = positionals[0];
    itemId = values.id ?? basename(file ?? '', '.json');
    slotName = basename(file ?? '');
  }
  if (!file) {
    console.log('usage: node tools/desk-check/district.mjs <district.json> [--id d004] [--existing districts] [--specs desk/items]');
    process.exit(2);
  }

  const specsDir = values.specs ? resolve(values.specs) : resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'desk', 'items');
  let spec;
  try {
    spec = loadSpec(specsDir, itemId);
  } catch (e) {
    const reason = safeText(e.message, 160);
    summary(`### desk-check: district ${safeText(itemId, 10)} rejected\n\n- ${reason}`);
    process.exit(finish(out, { stage: 'district', accepted: false, item_id: itemId, reason }));
  }

  let existing;
  if (values.existing) {
    try {
      existing = loadExisting(resolve(values.existing), specsDir, { skipName: slotName });
    } catch (error) {
      const reason = error.message.startsWith('could not verify merged districts/')
        ? error.message : 'could not read the folder of existing districts given with --existing';
      return finish(out, { stage: 'district', accepted: false, item_id: itemId, reason });
    }
  }

  const decoded = readDistrictFile(file);
  const r = decoded.reason ? { ok: false, errors: [decoded.reason], stats: null } : checkDistrict(decoded.text, { expectedId: itemId, spec, existing });
  summary(reportMarkdown(itemId, r));
  for (const e of r.errors.slice(0, 20)) console.log(`  - ${safeText(e)}`);
  if (r.stats) {
    console.log(`  stats: ${r.stats.stations} stations, ${r.stats.segments} segments, ${r.stats.lines} lines, ${r.stats.transfers} transfers, ${r.stats.portals} portals (${r.stats.steps} steps)`);
  }
  return finish(out, {
    stage: 'district',
    accepted: r.ok,
    item_id: itemId,
    reason: r.errors[0],
    summary: statsSummary(itemId, r.stats),
    stats: r.stats,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
