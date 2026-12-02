import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseBoard, countParts, countLine, shownAsBuilt} from '../src/count-line.js';

const words = JSON.parse(readFileSync(new URL('../desk/words.json', import.meta.url), 'utf8'));
const project = words.slug;
const P = project === 'grid-riddles' ? 'q' : project === 'life-zoo' ? 'z' : project === 'lighthouse-atlas' ? 'l'
  : project === 'line-map' ? 'd' : 'c';
const id = n => P + String(n).padStart(3, '0');
const board = (states, counters) => ({
  project: {slug: project},
  counters,
  items: Object.entries(states).map(([item_id, state]) => ({item_id, state})),
});

test('the count line separates founding pieces from contributors and takes open and ticket numbers from the board', () => {
  const read = parseBoard(board({[id(4)]: 'merged', [id(5)]: 'merged', [id(6)]: 'open', [id(7)]: 'open', [id(8)]: 'claimed'},
    {open: 2, merged: 2}), project);
  const parts = countParts([id(1), id(2), id(3), id(4), id(5)], read, new Set());
  assert.deepEqual(parts, {built: 5, founding: 3, contributors: 2, open: 2, tickets: 5});
  assert.equal(countLine(parts, words),
    `5 ${words.built_many} built: 3 founding, 2 by contributors · 2 open of 5 ${words.item_many}`);
});

test('contributors are counted from the board, not from local files', () => {
  const read = parseBoard(board({[id(4)]: 'merged', [id(5)]: 'merged', [id(6)]: 'open'}, {open: 1, merged: 2}), project);
  // id(5) is merged on the board but not yet published; a stale local file id(9) is not a ticket here.
  const parts = countParts([id(1), id(4)], read, new Set());
  assert.equal(parts.contributors, 2);
  assert.equal(parts.built, 3);
  assert.equal(parts.tickets, 3);
});

test('without a board read the line keeps to what is built and states no open or ticket numbers', () => {
  const parts = countParts([id(1), id(2), id(3), id(4)], null, new Set([id(1), id(2), id(3)]));
  const line = countLine(parts, words);
  assert.equal(line, `4 ${words.built_many} built, 3 of them founding`);
  assert.doesNotMatch(line, /open|of \d+ /);
});

test('a board for another project or with a broken shape is ignored', () => {
  assert.equal(parseBoard(board({[id(4)]: 'merged'}, {open: 0, merged: 1}), 'another-project'), null);
  assert.equal(parseBoard({project: {slug: project}, items: []}, project), null);
  assert.equal(parseBoard({project: {slug: project}, items: [{state: 'open'}]}, project), null);
  assert.equal(parseBoard(null, project), null);
});

test('a ticket shows as built only when the board says merged; founding pieces always do', () => {
  const read = parseBoard(board({[id(4)]: 'merged', [id(5)]: 'open'}, {open: 1, merged: 1}), project);
  assert.equal(shownAsBuilt(id(1), read), true);
  assert.equal(shownAsBuilt(id(4), read), true);
  assert.equal(shownAsBuilt(id(5), read), false);
  assert.equal(shownAsBuilt(id(5), null), true);
});

test('singular wording', () => {
  const read = parseBoard(board({[id(4)]: 'open'}, {open: 1, merged: 0}), project);
  assert.equal(countLine(countParts([id(1)], read, new Set()), words),
    `1 ${words.built_one} built: 1 founding, 0 by contributors · 1 open of 1 ${words.item_one}`);
});
