// Optional capture of the actual player. Only the public read-only timeline
// is requested. Every other external request is blocked by the capture page.
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { openBrowser, atlasPage, base, recorded, shots, site } from './headless-atlas.mjs';
import { desk } from '../src/live.js';

// A capture can reproduce the checked-out railway without contacting a service.
// The fixture dates four placements. Git dates the addition of other published files.
async function recordedHistory() {
  const history = JSON.parse(await readFile(new URL('../test/fixtures/line-timeline.json', import.meta.url)));
  const index = JSON.parse(await readFile(new URL('districts/index.json', site)));
  for (const district of index.districts) {
    if (!/^d\d{3}$/.test(district.id)) throw Error('Invalid district id');
    if (history.items.some(row => row.item_id === district.id && !row.removed_at)) continue;
    const date = execFileSync('git', ['log', '-1', '--diff-filter=A', '--format=%cI', 'HEAD', '--',
      'districts/' + district.id + '.json'], {cwd:new URL('../', import.meta.url), encoding:'utf8'}).trim();
    if (date) history.items.push({item_id:district.id, title:district.title,
      handle:district.author, accepted_at:date, removed_at:null});
  }
  return history;
}

const history = recorded ? await recordedHistory() : null;
const browser = await openBrowser();
let temp, encoder;
try {
  const page = await atlasPage(browser, {remote:async (route, url) => {
    if (route.request().method() !== 'GET' || url.href !== desk('timeline').href) return route.abort();
    if (history) return route.fulfill({json:history});
    try {
      const response = await fetch(url, {signal:AbortSignal.timeout(6000)});
      if (!response.ok) return route.abort();
      await route.fulfill({json:await response.json(), headers:{'Access-Control-Allow-Origin':'*'}});
    } catch { await route.abort(); }
  }});
  await page.goto(base+'?replay=1');
  const bar = page.locator('#scrubber');
  await page.waitForFunction(() => document.querySelector('#scrubber')?.max > 0 && !document.querySelector('#scrubber').disabled);
  if (await page.locator('#network-message').isVisible()) throw Error('Build the published district index before capture.');
  const source = await page.locator('#replay-source').innerText();
  if (source) console.log(source);
  if (recorded) await page.locator('#replay-source').evaluate(el => {
    el.textContent = 'Recorded placements and district publication dates';
  });
  temp = await mkdtemp(join(shots, '.line-replay-'));
  const fps = 8;
  const count = Number(await bar.getAttribute('max'));
  const duration = Math.min(40000, count*250);
  const panel = page.locator('.chart');
  await page.addStyleTag({content:`
    .chart .world-controls, .chart .map-under, #zoom-city {display:none}
    .chart .map-stage {aspect-ratio:1.9}
    .chart {padding:1rem; background:var(--paper)}
    #replay-panel {margin-bottom:.6rem}
  `});
  const capture = () => panel.screenshot({type:'jpeg', quality:92});
  encoder = spawn('ffmpeg', ['-loglevel','error','-f','image2pipe','-framerate',String(fps),'-vcodec','mjpeg',
    '-i','pipe:0','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libvpx-vp9','-crf','31','-b:v','0','-pix_fmt','yuv420p',join(temp,'replay.webm')],
    {stdio:['pipe','ignore','inherit']});
  const done = once(encoder,'close');
  done.catch(() => {});
  encoder.stdin.on('error', () => {});
  const write = buffer => new Promise((resolve,reject) => encoder.stdin.write(buffer, e => e ? reject(e) : resolve()));
  const frames = Math.ceil(duration / 1000 * fps);
  for (let frame = 0; frame <= frames; frame++) {
    const step = Math.floor(frame * count / frames);
    await bar.evaluate((b,n) => { b.value=n; b.dispatchEvent(new Event('input')); },step);
    const image = await capture();
    for (let i = 0; i < (frame === frames ? fps : frame === 0 ? fps/2 : 1); i++) await write(image);
  }
  encoder.stdin.end();
  const [code] = await done;
  if (code !== 0) throw Error('Replay encoder failed');
  await panel.screenshot({type:'jpeg', quality:94, path:join(temp,'replay.jpg')});
  for (const file of ['replay.jpg','replay.webm']) await rename(join(temp,file),join(shots,'art-history.' + file.split('.').pop()));
  console.log('Rendered '+count+' replay steps.');
} finally {
  if (encoder && encoder.exitCode === null) encoder.kill();
  await browser.close();
  if (temp) await rm(temp,{recursive:true,force:true});
}
