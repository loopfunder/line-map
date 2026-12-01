// Dev-only. Serve the Pages artifact layout at a nested path in an isolated
// browser context. No server, credentials or reachable external pages.
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const root = new URL('../', import.meta.url);
export const base = 'http://atlas.test/line-map/';
const require = createRequire(import.meta.url);
const {values} = parseArgs({options:{
  driver:{type:'string'}, browser:{type:'string'}, site:{type:'string'}, recorded:{type:'boolean'}, 'single-process':{type:'boolean'},
}});
export const recorded = values.recorded;
export const site = values.site ? pathToFileURL(resolve(values.site) + sep) : root;
export async function openBrowser() {
  const {chromium} = require(values.driver || 'playwright');
  return chromium.launch({headless:true, executablePath:values.browser,
    args:values['single-process'] ? ['--single-process', '--disable-gpu', '--no-zygote'] : []});
}
export async function atlasPage(browser, {width = 1440, reducedMotion = 'reduce', remote, index} = {}) {
  const page = await browser.newPage({viewport:{width, height:width < 500 ? 812 : 1000}, reducedMotion,
    serviceWorkers:'block'});
  const types = {html:'text/html', js:'text/javascript', css:'text/css', svg:'image/svg+xml', jpg:'image/jpeg', json:'application/json'};
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://atlas.test') {
      if (remote) return remote(route, url);
      return route.abort();
    }
    const file = url.pathname.slice('/line-map/'.length) || 'index.html';
    if (!url.pathname.startsWith('/line-map/') || !/^(index\.html|src\/[\w.-]+|districts\/index\.json|thumbs\/[\w-]+\.svg)$/.test(file))
      return route.fulfill({status:404, body:''});
    async function serveFile() {
      try {
        await route.fulfill({body:await readFile(new URL(file,site)), contentType:types[file.split('.').pop()]});
      } catch { await route.fulfill({status:404, body:''}); }
    }
    if (file === 'districts/index.json' && index) return index(route, serveFile);
    return serveFile();
  });
  return page;
}
export const shots = fileURLToPath(new URL('shots/', root));
