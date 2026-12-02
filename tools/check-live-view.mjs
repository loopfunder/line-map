// Headless interactions in the same subpath and file layout as Pages.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {openBrowser, atlasPage, base, site} from './headless-atlas.mjs';
import activity from '../test/fixtures/line-activity.json' with {type:'json'};
import timeline from '../test/fixtures/line-timeline.json' with {type:'json'};
const read = async path => JSON.parse(await readFile(new URL('../'+path, import.meta.url),'utf8'));
const actual = JSON.parse(await readFile(new URL('districts/index.json', site), 'utf8'));
// Keep the recorded six-district scenario repeatable as the real map grows.
const published = {...actual, districts:actual.districts.filter(d => Number(d.id.slice(1)) <= 6)};
const slot = published.city.slots.find(s => s.id === 'd007');
const addition = {...(await read('test/fixtures/lines/d007.json')),id:slot.id,grid_x:slot.grid_x,grid_y:slot.grid_y,
  grid_size:published.city.grid_size,portals:slot.portals,author:'~ada'};
const fakePresence = `
export function join(project,opts) {
  window.joins = (window.joins || 0) + 1;
  opts.onChange({enabled:true,selfKey:'self',count:2,visitors:[
    {key:'self',x:1,y:2},{key:'peer',x:120,y:12,handle:'~guest'}]});
  return {active:true,move(point){window.lastPoint=point},leave(){window.left=true}};
}`;
for (const width of [375,1440]) {
  const browser = await openBrowser();
  try {
    let updates=0, indexes=0, histories=0, imports=0, deskOffline=false, indexOffline=false;
    let current = published, activityPage = activity, timelineOffline=false, presenceOffline=false;
    const external = [], errors = [];
    const reduced = width === 375;
    const page = await atlasPage(browser, {width, reducedMotion:reduced?'reduce':'no-preference',
      index:async (route, serveFile) => {
        indexes++;
        if (!current) return serveFile();
        return indexOffline ? route.abort() : route.fulfill({json:current});
      },
      remote:async (route,url) => {
        assert.equal(route.request().method(),'GET');
        const action=url.searchParams.get('action');
        if (url.origin === 'https://loopfunder.com' && url.pathname === '/api/desk' && url.searchParams.get('project') === 'line-map') {
          if (action === 'activity') {
            updates++;
            if (updates > 1 && !deskOffline) assert.ok(url.searchParams.has('since'));
            return deskOffline ? route.abort() : route.fulfill({json:activityPage});
          }
          if (action === 'timeline') { histories++; return timelineOffline ? route.abort() : route.fulfill({json:timeline}); }
        }
        if (url.href==='https://loopfunder.com/js/world-presence.js') {
          imports++; if (presenceOffline) return route.abort(); return route.fulfill({contentType:'text/javascript',body:fakePresence});
        }
        external.push(url.href);return route.abort();
      }});
    page.setDefaultTimeout(10000);
    page.on('pageerror', e=>errors.push(e.message));
    await page.clock.install();
    await page.goto(base);
    await page.locator('[data-built="d004"]').waitFor();
    await page.waitForFunction(()=>document.querySelector('#activity-list').textContent.includes('~sol-seed-d'));
    const fit = async () => {
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      const copy = await page.locator('body').innerText();
      assert.doesNotMatch(copy, /[!$€£]|\b(token|sokoban|cash|prizes?|payout|bounty|OpenAI|ChatGPT|GPT-?\d|Claude|Anthropic|Gemini)\b/i);
    };
    const built = () => page.locator('#city-map [data-built]').evaluateAll(nodes=>nodes.map(n=>n.dataset.built));
    const dialog=page.locator('#slot-dialog'), tile=page.locator('[data-slot="d007"][role="button"]');
    const bar=page.locator('#scrubber');
    const advance=async ms=>{await page.clock.fastForward(ms); await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));};
    const seek=async n=>bar.evaluate((b,n)=>{b.value=n;b.dispatchEvent(new Event('input'));},n);
    await fit();
    assert.deepEqual(await built(),published.districts.map(d=>d.id));
    assert.equal(await page.locator('#city-map [data-state=open][role=button]').count(),published.city.slots.length-published.districts.length);
    for (const id of ['d007','d014','d024']) {
      await page.locator('#zoom-city').click();
      const info=published.city.slots.find(s=>s.id===id);
      const target=page.locator('[data-slot="'+id+'"][role="button"]');
      if (id==='d014') await target.click();
      else {await target.focus(); await target.press(id==='d007'?'Enter':'Space');}
      await dialog.waitFor();
      assert.equal(await dialog.locator('h3').innerText(),info.title);
      assert.equal(await dialog.locator('.slot-effort').textContent(),info.detail.tier+' · '+info.detail.effort.minutes+' min · '+info.detail.effort.model+' compute');
      assert.equal(await dialog.locator('a.slot-join').getAttribute('href'),'https://loopfunder.com/help-build/line-map?claim='+id);
      assert.ok(await dialog.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth > 0; }));
      await fit(); await page.keyboard.press('Escape');
      assert.equal(await target.evaluate(el=>el===document.activeElement),true);
    }
    assert.equal(imports,reduced?0:1);
    if(reduced) await page.locator('#people-toggle').click();
    await page.locator('#visitors circle').waitFor();
    await page.locator('[data-slot="d014"][role=button]').focus();
    await advance(250);
    await tile.focus();
    await page.waitForFunction(()=>window.lastPoint?.slot==='d007');
    assert.deepEqual(await page.evaluate(()=>window.lastPoint),{x:(slot.grid_x+.5)*24,y:(slot.grid_y+.5)*24,slot:slot.id});
    assert.equal(await page.locator('#people-count').innerText(),'2 people here');
    await page.locator('#people-toggle').click();
    assert.equal(await page.locator('#visitors circle').count(),0);
    let seq=134;
    const state=async (name,event) => {
      seq++;activityPage={...activity,cursor:String(seq),live:name?[{item_id:'d007',state:name,handle:'~ada',since:activity.now}]:[],
        events:event?[{seq,kind:event,item_id:'d007',handle:'~ada',at:activity.now}]:[]};
      await advance(15100);
      await page.waitForFunction(name=>document.querySelector('[data-slot="d007"]')?.dataset.state===name,name|| (event==='accepted'?'accepted':'open'));
    };
    await state('claimed','claimed');await page.locator('#zoom-city').click();await tile.click();
    assert.match(await dialog.innerText(),/Claimed by ~ada/);
    assert.match(await page.locator('#featured-meta').textContent(),/Claimed by ~ada/);
    assert.equal(await page.locator('#lot-select option:checked').evaluate(o=>o.parentElement.label),'In progress');
    await fit();
    assert.equal(await dialog.locator('a.slot-join').count(),0);
    await state('submitted','submitted');
    assert.match(await dialog.innerText(),/Being checked/);
    for (const name of ['checked','agreeing']) await state(name);
    if (reduced) assert.equal(await tile.locator('rect').evaluate(el=>getComputedStyle(el).animationName),'none');
    await state(null,'released'); assert.equal(await dialog.locator('a.slot-join').count(),1);
    await page.keyboard.press('Escape'); await state('claimed','claimed');
    await state(null,'accepted');assert.equal(await page.locator('[data-built="d007"]').count(),0);
    current={...published,districts:[...published.districts,addition]};
    await advance(15100);await page.locator('[data-built="d007"]').waitFor();
    assert.match(await page.locator('#activity-list').innerText(),/Placed by ~ada/);
    await page.locator('[data-built="d007"] a').click();
    await page.locator('#district-view').waitFor();
    assert.equal(await page.locator('#district-title').innerText(),addition.title);
    await page.locator('#back').click();
    await page.locator('#city-map').waitFor();
    await state(null,'removed'); assert.equal(await page.locator('[data-built="d007"]').count(),0);
    current=published;
    // Observe the published deletion before simulating the outage. The activity
    // feed already hid d007, so an empty map cell cannot acknowledge this read.
    const deletionRead = page.waitForResponse(async response => {
      if (!response.url().endsWith('/districts/index.json') || !response.ok()) return false;
      const index = await response.json();
      return !index.districts.some(d => d.id === addition.id);
    });
    await advance(15100);
    await deletionRead;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(done)));
    deskOffline=true;indexOffline=true;await advance(15100);
    assert.deepEqual(await built(),published.districts.map(d=>d.id));
    indexOffline=false;current={...published,districts:[...published.districts,addition]};
    await advance(15100);await page.locator('[data-built="d007"]').waitFor();
    const end=await built();
    await page.locator('#replay-link').click();
    await page.waitForFunction(()=>!document.querySelector('#scrubber').disabled);
    if (!reduced && await page.locator('#play').innerText()==='Pause') await page.locator('#play').click();
    await seek(0);assert.equal((await built()).length,0);
    await fit();
    assert.match(await page.locator('#replay-status').innerText(),/0 districts/);
    for (const speed of ['1','4','16']) await page.locator('#speed').selectOption(speed);
    await seek(5);
    assert.match(await page.locator('#replay-status').innerText(),/UTC/);
    assert.equal(await page.locator('[data-state=historical]').count(),1);
    await seek(6);assert.equal(await page.locator('[data-state=historical]').count(),0);
    await seek(Number(await bar.getAttribute('max')));assert.deepEqual(await built(),end);
    await page.locator('#play').click();await page.clock.runFor(300);
    assert.equal(await bar.inputValue(),await bar.getAttribute('max'));
    await page.locator('#back-live').click();
    await page.locator('#replay-link').waitFor();assert.deepEqual(await built(),end);
    assert.equal(new URL(page.url()).searchParams.has('replay'),false);
    await page.locator('#replay-link').click();await page.waitForFunction(()=>!document.querySelector('#scrubber').disabled);
    assert.equal(histories,1);await page.locator('#back-live').click();
    await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
    const before=[updates,indexes];
    await advance(120000);
    assert.deepEqual([updates,indexes],before);
    await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
    await advance(200);
    assert.ok(updates>before[0] && indexes>before[1]);
    await fit();
    // Open the real local index under the published path with all services offline.
    updates=0;current=null;deskOffline=true;timelineOffline=true;presenceOffline=true;
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(base+'?replay=1');
    await page.waitForFunction(()=>!document.querySelector('#scrubber').disabled);
    assert.equal((await built()).length,0);
    assert.match(await page.locator('#replay-source').innerText(),/dates unavailable/);
    await seek(Number(await bar.getAttribute('max')));
    assert.deepEqual(await built(),actual.districts.map(d=>d.id));
    updates=0;
    await page.locator('#back-live').click();
    await page.locator('#people-toggle').click();
    await page.waitForFunction(()=>document.querySelector('#people-toggle').getAttribute('aria-pressed')==='false');
    await page.locator('#open-shortcut').click();
    const actualOpen=actual.city.slots.filter(s=>!actual.districts.some(d=>d.id===s.id));
    assert.deepEqual(await page.locator('#slot-list a.slot-join').evaluateAll(links=>links.map(a=>a.href)),
      actualOpen.map(s=>'https://loopfunder.com/help-build/line-map?claim='+s.id));
    if (actualOpen.length) {
      await page.evaluate(id=>location.hash=id,actualOpen[0].id);
      await dialog.waitFor();
      assert.equal(await dialog.locator('h3').innerText(),actualOpen[0].title);
      await page.keyboard.press('Escape');
    }
    await page.locator('#route-from').selectOption({index:1});
    await page.locator('#route-to').selectOption({index:2});
    assert.ok((await page.locator('#route-result').innerText()).length>0);
    await fit();
    // A failed first read uses the labeled sample sheets and no claimable tiles.
    updates=0;current=actual;indexOffline=true;
    await page.goto(base);
    await page.locator('#network-message').waitFor();
    assert.equal((await built()).length,3);
    assert.equal(await page.locator('#open-slots').isVisible(),false);
    await page.locator('#inspect').click();
    await page.locator('#district-view').waitFor();
    assert.match(await page.locator('#district-kicker').innerText(),/sample sheet/i);
    await fit();
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    console.log(width+' px passed · cards, focus, live transitions, publication, offline arrivals, replay, visitors and visibility');
  } finally {await browser.close();}
}
