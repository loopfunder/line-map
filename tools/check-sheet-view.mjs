// Run against a built Pages directory. All requests stay inside the test context.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {atlasPage, base, openBrowser, site} from './headless-atlas.mjs';
import {portalCoords} from '../src/network.js';

const index = JSON.parse(await readFile(new URL('districts/index.json', site)));
const newer = ['d015', 'd021', 'd028'].map(id => {
  const district = index.districts.find(d => d.id === id);
  assert.ok(district, 'QA needs the published railway for ' + id);
  return district;
});
const arriving = newer.at(-1);
const previous = {...index, districts:index.districts.filter(d => d.id !== arriving.id)};

async function assertTracks(page, district) {
  const group = page.locator('[data-built="' + district.id + '"]');
  const nodes = new Map(district.stations.map(s => [s.id,s]));
  for (const p of district.portals) nodes.set(p.id, portalCoords(p, district.grid_size));
  const expected = district.segments.map(({from,to}) => [from,to].flatMap(id => {
    const {x,y} = nodes.get(id);
    return [district.grid_x * district.grid_size + x, district.grid_y * district.grid_size + y];
  }));
  assert.deepEqual(await group.locator(':scope > line').evaluateAll(lines =>
    lines.map(line => ['x1','y1','x2','y2'].map(attr => Number(line.getAttribute(attr))))), expected);
  assert.equal(await group.locator('.map-credit').textContent(), 'Placed by ' + district.author);
}

// Two rows of legally spaced stops. Sequential SVG painting used to hide
// the lower row's numbers beneath markers on the upper row.
async function checkNumberedStops(browser, width) {
  const fixture = {
    id:'d001', title:'Spacing study', grid_x:0, grid_y:0, grid_size:24,
    stations:[[8,12],[8,10],[10,10],[10,12],[12,12],[12,10],[14,10]]
      .map(([x,y], i) => ({id:'s'+(i+1), name:'Stop '+(i+1), x,y})),
    portals:[],
    segments:Array.from({length:6}, (_,i) => ({from:'s'+(i+1), to:'s'+(i+2), line:i<3?'red':'teal'})),
  };
  const page = await atlasPage(browser, {width, index:route => route.fulfill({json:{...index,districts:[fixture]}})});
  try {
    await page.goto(base+'#d001');
    const map = page.locator('#district-map svg');
    await map.waitFor();
    const labels = map.locator('text');
    assert.deepEqual(await labels.allTextContents(), await page.locator('#station-list .station-number').allTextContents());
    assert.deepEqual(await map.locator('g title').allTextContents(), fixture.stations.map(s=>s.name));
    const conflicts = await map.evaluate(svg => {
      const markers = [...svg.querySelectorAll('circle')].map(circle => ({
        x:circle.cx.baseVal.value, y:circle.cy.baseVal.value,
        radius:circle.r.baseVal.value + Number(circle.getAttribute('stroke-width'))/2,
      }));
      const boxes = [...svg.querySelectorAll('text')].map(text => text.getBBox());
      const conflicts = [];
      boxes.forEach((b,i) => {
        for (const [j,m] of markers.entries()) {
          const dx = Math.max(b.x-m.x, m.x-b.x-b.width, 0);
          const dy = Math.max(b.y-m.y, m.y-b.y-b.height, 0);
          if (Math.hypot(dx,dy) < m.radius) conflicts.push([i+1,'marker',j+1]);
        }
        for (const [j,c] of boxes.slice(0,i).entries()) {
          if (b.x < c.x+c.width && c.x < b.x+b.width && b.y < c.y+c.height && c.y < b.y+b.height)
            conflicts.push([i+1,'label',j+1]);
        }
      });
      return conflicts;
    });
    assert.deepEqual(conflicts,[], 'station numbers must remain clear of markers and other numbers');
  } finally { await page.close(); }
}

for (const width of [375,1440]) {
  const browser = await openBrowser();
  try {
    await checkNumberedStops(browser, width);
    let current = previous;
    const page = await atlasPage(browser, {width, index:route => route.fulfill({json:current}),
      remote:(route,url) => url.searchParams.get('action') === 'activity'
        ? route.fulfill({json:{cursor:'1',live:[],events:[{seq:1,kind:'accepted',item_id:'d015',handle:'~prior-builder'}]}})
        : route.abort()});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.install();
    await page.goto(base);
    const chooser = page.locator('#lot-select');
    const map = page.locator('#city-map svg');
    const camera = () => map.getAttribute('viewBox');
    await chooser.waitFor();
    assert.equal(await page.evaluate(() => scrollY),0);
    const contribute = page.locator('.cover a[href="https://loopfunder.com/help-build/line-map"]');
    assert.equal(await contribute.count(), 1, 'the first screen links directly to adding a district');
    assert.ok((await contribute.boundingBox()).y < (width === 375 ? 812 : 1000));
    assert.equal(await page.locator('#district-register').evaluate(el => el.open), false);
    assert.equal(await page.locator('#open-register').evaluate(el => el.open), false);
    assert.equal(await page.locator('#district-list li, #slot-list li').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight < innerHeight * 4));

    const rect = await map.boundingBox();
    assert.ok(rect.y >= 0 && rect.y + Math.min(rect.height,180) < (width===375 ? 812 : 1000), 'opening map is in the first viewport');
    assert.equal(await chooser.inputValue(), 'd001');
    assert.equal(await page.locator('.plate img').getAttribute('src'), './src/atlas.jpg');
    assert.ok(await page.locator('.plate img').evaluate(img=>img.complete && img.naturalWidth>0));
    await chooser.selectOption(arriving.id);
    const detail = page.locator('#inspect');
    assert.equal(await detail.innerText(), 'Read district brief');
    const located = await camera();
    async function publish(snapshot, expectedLabel) {
      current = snapshot;
      // Start after any in-flight read and allow the response body and render to finish.
      for (let tick = 0; tick < 3; tick++) {
        await page.clock.fastForward(16000);
        try {
          await page.waitForFunction(text => document.querySelector('#inspect').textContent === text,
            expectedLabel, {timeout:1500});
          return;
        } catch (error) {
          if (error.name !== 'TimeoutError') throw error;
        }
      }
      assert.equal(await detail.innerText(), expectedLabel, 'the selected sheet follows index polling');
    }
    await publish(index, 'Inspect ' + arriving.title);
    assert.equal(await detail.innerText(), 'Inspect ' + arriving.title, 'selected open sheet becomes its published railway');
    assert.equal(await chooser.inputValue(), arriving.id);
    assert.equal(await camera(),located);
    assert.equal(await chooser.locator('option:checked').evaluate(o=>o.parentElement.label),'Built districts');
    for (const district of newer) await assertTracks(page, district);
    await detail.click();
    await page.locator('#district-view').waitFor();
    assert.equal(await page.locator('#district-title').innerText(), arriving.title);
    assert.ok((await page.locator('#district-author').innerText()).includes(arriving.author.slice(1)));
    assert.equal(await page.locator('#station-list li').count(), arriving.stations.length);
    await page.locator('#copy-link').click();
    const copy = page.locator('#copy-status input');
    if (await copy.count()) assert.equal(await copy.inputValue(), base + '#' + arriving.id);
    else assert.match(await page.locator('#copy-status').innerText(), /copied/);
    await page.locator('#next-district').click();
    const nextId = index.districts[(index.districts.indexOf(arriving) + 1) % index.districts.length].id;
    await page.waitForFunction(id => location.hash === '#' + id, nextId);
    await page.locator('#prev-district').click();
    await page.waitForFunction(id => location.hash === '#' + id, arriving.id);
    await page.locator('#back').click();
    await chooser.waitFor();
    assert.equal(await detail.evaluate(e=>e===document.activeElement),true);
    await page.locator('#zoom-city').click();
    const whole = await camera();
    assert.ok(Number(whole.split(' ')[2]) > Number(located.split(' ')[2]));
    await page.locator('#zoom-in').click();
    const zoomed = await camera();
    assert.notEqual(zoomed,whole);
    await page.locator('#zoom-out').click();
    assert.notEqual(await camera(),zoomed);
    await page.locator('#zoom-built').click();
    const focused = await camera();
    await page.locator('#city-map').press('ArrowRight');
    assert.notEqual(await camera(), focused);
    await page.locator('#zoom-city').click();
    await page.locator('#replay-link').click();
    await page.waitForFunction(() => !document.querySelector('#scrubber').disabled);
    assert.equal(await chooser.isVisible(),false);
    await page.locator('#scrubber').press('End');
    for (const district of newer) await assertTracks(page,district);
    await page.locator('#back-live').click();
    assert.equal(await chooser.inputValue(),arriving.id);
    assert.equal(await camera(),whole);
    await publish(previous,'Read district brief');
    assert.equal(await chooser.inputValue(),arriving.id);
    assert.equal(await camera(),whole);
    assert.equal(await page.locator('[data-built="' + arriving.id + '"]').count(),0);
    await detail.click();
    await page.locator('#slot-dialog').waitFor();
    assert.equal(await page.locator('#slot-dialog .slot-join').getAttribute('href'),
      'https://loopfunder.com/help-build/line-map?claim=' + arriving.id);
    await page.locator('#slot-dialog summary').click();
    assert.equal(await page.locator('#slot-dialog details').evaluate(d=>d.open),true);
    await page.locator('#slot-dialog button').click();
    await page.locator('#open-shortcut').click();
    await page.waitForFunction(()=>location.hash==='#open-slots');
    assert.ok(await page.locator('#open-register > summary').evaluate(el => el === document.activeElement));
    for (const tier of ['starter','standard','showcase']) {
      await page.locator('#slot-tier').selectOption(tier);
      const cards = await page.locator('#slot-list .slot-effort').allTextContents();
      assert.ok(cards.length > 0 && cards.every(text=>text.startsWith(tier)));
    }
    await page.locator('#slot-tier').selectOption('');
    await chooser.selectOption('d001');
    await page.locator('[data-station-key="d001:s2"]').press('Enter');
    await page.locator('#route-to').selectOption('d003:s5');
    assert.match(await page.locator('#route-result').innerText(), /Old Foundry.*Grand Central.*East Exchange/s);
    await page.locator('#route-swap').click();
    assert.equal(await page.locator('#route-from').inputValue(),'d003:s5');
    await page.locator('#route-clear').click();
    assert.equal(await page.locator('#route-from').inputValue(),'');
    await page.locator('#zoom-city').click();
    const stage = page.locator('#city-map');
    await stage.scrollIntoViewIfNeeded();
    const box = await stage.boundingBox();
    const x = box.x + 5, y = box.y + 5;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+25,y+18,{steps:4});
    await page.mouse.up();
    assert.notEqual(await camera(),whole);
    assert.equal(await page.locator('#slot-dialog').isVisible(),false);
    const panned = await camera();
    await page.mouse.wheel(0,-90);
    await page.waitForFunction(v=>document.querySelector('#city-map svg').getAttribute('viewBox')!==v,panned);
    const beforeKey = await camera();
    await stage.press('+');
    assert.notEqual(await camera(),beforeKey);
    await stage.press('-');
    await page.locator('#district-register > summary').press('Enter');
    const card = page.locator('#district-list a[href="#d001"]');
    await card.click();
    await page.locator('#district-view').waitFor();
    await page.locator('#district-map [role=link]').first().press('Enter');
    await page.waitForFunction(()=>location.hash==='#d002');
    await page.locator('#portal-list a[href="#d001"]').first().click();
    await page.waitForFunction(()=>location.hash==='#d001');
    await page.keyboard.press('Escape');
    await chooser.waitFor();
    assert.ok(await card.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator('footer .join').getAttribute('href'),'https://loopfunder.com/help-build/line-map');
    assert.deepEqual(await page.locator('footer nav a').evaluateAll(links=>links.map(a=>a.getAttribute('href'))),
      ['./LICENSE','./LICENSE-DISTRICTS','https://github.com/loopfunder/line-map']);
    assert.equal(await page.locator('.imprint').getAttribute('href'),'./');
    assert.equal(await page.locator('.skip').getAttribute('href'),'#content');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
    await page.goto(base + '#open-slots');
    await page.locator('#slot-list .slot-join').first().waitFor();
    assert.ok(await page.locator('#open-register').evaluate(el => el.open));
    assert.deepEqual(errors,[]);
    console.log(width + ' px passed · chooser, publication, credits, tracks, camera, detail and replay');
  } finally {await browser.close();}
}
