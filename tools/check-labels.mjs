// Headless check of station names on the city map with the browser's real
// fonts: for every built district, centred and at close view, the names that
// show must not overlap each other, the district name or a station marker,
// and every interchange and terminus must be named. Same flags as the other
// headless tools (--driver, --browser, --single-process, --site).
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {atlasPage, base, openBrowser, site} from './headless-atlas.mjs';
import {stationRoles} from '../src/labels.js';

const index = JSON.parse(await readFile(new URL('districts/index.json', site), 'utf8'));
const browser = await openBrowser();
const problems = [];
let checked = 0;
try {
  for (const width of [375, 1440]) {
    const page = await atlasPage(browser, {width});
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(base);
    await page.locator('#city-map svg').waitFor();
    for (const district of index.districts) {
      await page.selectOption('#lot-select', district.id);
      const sheet = page.locator(`#city-map [data-built="${district.id}"]`);
      await sheet.waitFor();
      const found = await sheet.evaluate(group => {
        const shown = el => getComputedStyle(el).opacity !== '0';
        const rect = el => { const b = el.getBBox(); return {x:b.x, y:b.y, width:b.width, height:b.height}; };
        const names = [...group.querySelectorAll('.map-station-node')].map(node => {
          const text = node.querySelector('text');
          const circle = node.querySelector('circle');
          return {station:node.dataset.stationKey.split(':').pop(), shown:shown(text), box:rect(text), text:text.textContent,
            x:circle.cx.baseVal.value, y:circle.cy.baseVal.value,
            r:circle.r.baseVal.value + Number(circle.getAttribute('stroke-width')) / 2};
        });
        const tag = [...group.querySelectorAll('a text, :scope > text')].find(t => !t.classList.contains('map-credit'));
        return {closeView:Boolean(group.closest('svg')?.classList.contains('close-view')), names, tag:tag && rect(tag)};
      });
      assert.ok(found.closeView, `${district.id} at ${width}px is centred at close view`);
      const visible = found.names.filter(n => n.shown);
      const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      for (const [i, a] of visible.entries()) {
        for (const b of visible.slice(i + 1)) {
          if (hit(a.box, b.box)) problems.push(`${width}px ${district.id}: "${a.text}" overlaps "${b.text}"`);
        }
        if (found.tag && hit(a.box, found.tag)) problems.push(`${width}px ${district.id}: "${a.text}" overlaps the district name`);
        for (const m of found.names) {
          const dx = Math.max(a.box.x - m.x, m.x - a.box.x - a.box.width, 0);
          const dy = Math.max(a.box.y - m.y, m.y - a.box.y - a.box.height, 0);
          if (Math.hypot(dx, dy) < m.r) problems.push(`${width}px ${district.id}: "${a.text}" covers the marker of ${m.station}`);
        }
      }
      const roles = stationRoles(district);
      for (const n of found.names) {
        const role = roles.get(n.station);
        if ((role.interchange || role.terminus) && !n.shown) problems.push(`${width}px ${district.id}: ${n.station} is not named`);
      }
      checked++;
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
for (const problem of problems) console.error(problem);
assert.equal(problems.length, 0, `${problems.length} station name problems`);
console.log(`station names clear in ${checked} district views`);
