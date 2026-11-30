#!/usr/bin/env node
/**
 * Production check that every [+] thread marker sits on the line of the word before it (SDS, 30 Nov 2026), as a
 * NON-OWNER test account (Fractal Tester 1). The account must already be a temporary viewer of the topics named in
 * MARKER_TOPICS (comma-separated ids); this script only reads. For each topic and view (390, 1366, 1600 px; React and
 * ?render=native) it opens the topic, unfolds the first threads, measures every visible marker against the last
 * character before it, and saves a screenshot. Output: <MARKER_OUT>/<view>-<render>-<topic>.png and results.json.
 *
 *   GDRIVE_ROOT=... MARKER_TOPICS=id1,id2 MARKER_OUT=/path node scripts/verify-marker-wrap-prod.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.RIZZOMA_BASE_URL || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
if (!process.env.GDRIVE_ROOT) throw new Error('set GDRIVE_ROOT (the Google Drive root holding SYSTEM_CREDENTIALS.env)');
const vars = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL1_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const T1 = { email: vars.RIZZOMA_MODERN_FRACTAL1_USER, password: vars.RIZZOMA_MODERN_FRACTAL1_PASSWORD };
if (!T1.email) throw new Error('test account credentials missing');
const TOPICS = String(process.env.MARKER_TOPICS || '').split(',').filter(Boolean);
const OUT = process.env.MARKER_OUT || path.resolve('screenshots', 'marker-wrap');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWS = [
  { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: '1366', viewport: { width: 1366, height: 900 } },
  { name: '1600', viewport: { width: 1600, height: 1000 } },
];

async function signIn(browser, view) {
  const ctx = await browser.newContext({ viewport: view.viewport, isMobile: view.isMobile, hasTouch: view.hasTouch, deviceScaleFactor: view.deviceScaleFactor });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  await page.getByPlaceholder('Email address').click();
  await page.keyboard.type(T1.email, { delay: 10 });
  await page.getByPlaceholder('Password', { exact: true }).click();
  await page.keyboard.type(T1.password, { delay: 10 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout, .mobile-topbar, .topics-list').first().waitFor({ timeout: 30000 }).catch(() => undefined);
  await sleep(2000);
  return { ctx, page };
}

// every visible marker: same line as the last visible character before it?
const measure = () => {
  const sel = '.blip-thread-marker, .blip-thread > .fold-button-container';
  const out = { markers: 0, sameLine: 0, apart: [], glued: 0 };
  for (const m of document.querySelectorAll(sel)) {
    const mr = m.getBoundingClientRect();
    if (!mr.width || !mr.height || mr.bottom < 0 || mr.top > innerHeight * 3) continue;
    // last non-space character before the marker within its block
    // the marker's own blip: text from a child blip (a nested .js-blips-container) or another blip never counts
    const SCOPE = '.js-blips-container, .blip-text, .topic-content-view, .blip-content';
    const own = (x) => x.parentElement && x.parentElement.closest(SCOPE);
    const scope = own(m);
    const block = m.closest('li, p') || m.parentElement;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let last = null; let n;
    while ((n = walker.nextNode())) {
      if (m.contains(n) || (m.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      if (/\S/.test(n.data) && own(n) === scope && !n.parentElement.closest('.blip-thread-marker, .fold-button-container')) last = n;
    }
    if (!last) continue;
    const i = last.data.trimEnd().length - 1;
    const r = document.createRange(); r.setStart(last, i); r.setEnd(last, i + 1);
    const cr = r.getBoundingClientRect();
    if (!cr.height) continue;
    out.markers++;
    if (m.closest('.thread-glue')) out.glued++;
    const midM = (mr.top + mr.bottom) / 2; const midC = (cr.top + cr.bottom) / 2;
    if (Math.abs(midM - midC) < Math.max(mr.height, cr.height)) out.sameLine++;
    else out.apart.push(last.data.trim().slice(-40));
  }
  return out;
};

const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const view of VIEWS) {
    const { ctx, page } = await signIn(browser, view);
    for (const render of ['react', 'native']) {
      for (const id of TOPICS) {
        const q = render === 'native' ? '?layout=rizzoma&render=native' : '?layout=rizzoma';
        await page.goto(`${BASE}/${q}#/topic/${id}/`, { waitUntil: 'domcontentloaded' });
        await sleep(6000);
        // unfold the first few threads so nested markers are on screen too
        for (let k = 0; k < 3; k++) {
          const el = page.locator('.topic-content-view .blip-thread-marker, .blip-thread.folded > .fold-button-container .fold-button').nth(k);
          if (await el.isVisible().catch(() => false)) { await el.click().catch(() => undefined); await sleep(1500); }
        }
        const m = await page.evaluate(measure);
        const png = path.join(OUT, `${view.name}-${render}-${id.slice(0, 8)}.png`);
        await page.screenshot({ path: png, fullPage: false });
        results.push({ view: view.name, render, topic: id, ...m, png });
        console.log(view.name, render, id.slice(0, 8), JSON.stringify({ markers: m.markers, sameLine: m.sameLine, glued: m.glued, apart: m.apart.slice(0, 3) }));
      }
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
}
