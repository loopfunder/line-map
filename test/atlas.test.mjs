import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import * as site from '../src/main.js';

test('a district share link keeps the atlas subpath but not private query parameters', () => {
  assert.equal(typeof site.districtPermalink, 'function');
  assert.equal(site.districtPermalink('https://example.org/line-map/?session=private#d002', 'd003'), 'https://example.org/line-map/#d003');
});

test('social cards use a small, locally shipped atlas illustration', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const image = html.match(/property="og:image" content="(\.\/src\/[^"]+)"/)?.[1];
  assert.ok(image);
  assert.ok(statSync(new URL(`../${image}`, import.meta.url)).size <= 200_000);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
});
