#!/usr/bin/env node
// Opens a topic that holds one very large blip (the 30 MB pasted log in the Resilience topic), unfolds the chain down to it and
// measures: time until the topic is on screen, time to open the blip, JS heap, DOM nodes, long tasks, tab crash. Non-owner test
// account (Fractal Tester 2), private browser context, never SDS's own read records.
// Run:  GDRIVE_ROOT=... xvfb-run -a env -u DISPLAY -u WAYLAND_DISPLAY node scripts/perf/huge-blip-open.mjs
// Env:  LIVE_BASE, TOPIC, CHAIN="id,id,...,bigId" (ancestors in order, then the big blip), WIDTH, HEIGHT, OUT, TIMEOUT_MS.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const WIDTH = Number(process.env.WIDTH || 1366);
const HEIGHT = Number(process.env.HEIGHT || 900);
const OUT = process.env.OUT || `/home/stephan/ledger-evidence/huge-blip-${Date.now().toString(36)}`;
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 120000);
const TOPIC = process.env.TOPIC || '550fd544fbc18e6366732ae67f654bbe';
const CHAIN = (process.env.CHAIN || '').split(',').filter(Boolean);
if (!CHAIN.length) { console.log('CHAIN is not set'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
if (!process.env.GDRIVE_ROOT) { console.log('GDRIVE_ROOT is not set'); process.exit(2); }
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
if (!env.RIZZOMA_MODERN_FRACTAL2_USER) { console.log('credentials missing'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: false, slowMo: 0 });
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
const page = await ctx.newPage(); page.setDefaultTimeout(30000);
const report = { base: BASE, width: WIDTH, at: new Date().toISOString(), steps: [], crashed: false, errors: [] };
page.on('crash', () => { report.crashed = true; });
page.on('pageerror', (e) => report.errors.push(String(e).slice(0, 200)));
const cdp = await ctx.newCDPSession(page);
await cdp.send('Performance.enable');
const metrics = async () => {
  try {
    const { metrics: m } = await cdp.send('Performance.getMetrics');
    const g = (n) => m.find((x) => x.name === n)?.value;
    return { heapMB: Math.round((g('JSHeapUsedSize') || 0) / 1e6), domNodes: g('Nodes'), layoutS: Math.round((g('LayoutDuration') || 0) * 100) / 100, scriptS: Math.round((g('ScriptDuration') || 0) * 100) / 100 };
  } catch (e) { return { error: String(e).slice(0, 80) }; }
};
await page.addInitScript(() => {
  window.__lt = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch { /* none */ }
});
const longTasks = async () => { try { const a = await page.evaluate(() => window.__lt.slice()); return { n: a.length, totalMs: Math.round(a.reduce((s, x) => s + x, 0)), maxMs: Math.round(Math.max(0, ...a)) }; } catch { return { n: null }; } };
const rec = async (name, extra = {}) => { const row = { step: name, ...extra, ...(await metrics()), longTasks: await longTasks() }; report.steps.push(row); console.log(JSON.stringify(row)); return row; };
const shot = async (name) => { try { await page.screenshot({ path: path.join(OUT, `${name}.png`) }); } catch (e) { report.errors.push(`shot ${name}: ${String(e).slice(0, 80)}`); } };

try {
  const k = page.keyboard;
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await page.getByPlaceholder('Email address').click(); await k.press('Control+a'); await k.type(env.RIZZOMA_MODERN_FRACTAL2_USER, { delay: 12 });
  await page.getByPlaceholder('Password', { exact: true }).click(); await k.press('Control+a'); await k.type(env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, { delay: 12 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
  await sleep(2000);
  await rec('logged-in');
  const t0 = Date.now();
  await page.goto(`${BASE}/?layout=rizzoma#/topic/${TOPIC}`, { waitUntil: 'domcontentloaded' });
  await page.locator(`[data-blip-id="${TOPIC}"], .topic-root, .rizzoma-topic-detail`).first().waitFor({ timeout: TIMEOUT_MS });
  await rec('topic-on-screen', { ms: Date.now() - t0 });
  await shot('01-topic');
  for (let i = 0; i < CHAIN.length; i += 1) {
    const id = CHAIN[i];
    const isBig = i === CHAIN.length - 1;
    const t1 = Date.now();
    const marker = page.locator(`[data-blip-thread="${id}"]`).first();
    await marker.waitFor({ state: 'attached', timeout: TIMEOUT_MS });
    await marker.scrollIntoViewIfNeeded().catch(() => {});
    await marker.click({ timeout: 30000 });
    await page.locator(`[data-blip-id="${id}"]`).first().waitFor({ state: 'attached', timeout: TIMEOUT_MS });
    await rec(isBig ? 'BIG-BLIP-OPEN' : `open-${id.split(':')[1]}`, { ms: Date.now() - t1 });
    if (report.crashed) break;
  }
  // a reply stored as a preview: open its "full text" link as a plain-text page in a new tab and time it
  const link = page.locator(`[data-blip-id="${CHAIN[CHAIN.length - 1]}"] a[href$="/full-text"]`).first();
  if (await link.count()) {
    const href = await link.getAttribute('href');
    const t3 = Date.now();
    const tab = await ctx.newPage();
    const resp = await tab.goto(new URL(href, BASE).href, { waitUntil: 'load', timeout: TIMEOUT_MS });
    const ct = resp?.headers()['content-type'] || '';
    const size = Number(resp?.headers()['content-length'] || 0);
    const chars = await tab.evaluate(() => document.body?.innerText?.length ?? 0).catch(() => -1);
    report.fullText = { href, status: resp?.status(), contentType: ct, contentLength: size, loadMs: Date.now() - t3, charsInPage: chars };
    console.log(JSON.stringify({ step: 'FULL-TEXT-TAB', ...report.fullText }));
    await tab.screenshot({ path: path.join(OUT, '03-full-text-tab.png') }).catch(() => {});
    await tab.close();
  } else {
    report.fullText = null;
  }
  await sleep(3000);
  await rec('after-3s-settle');
  await shot('02-after-open');
  // is the page still responsive? time a trivial click-round trip
  const t2 = Date.now();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await rec('responsive-check', { frameRoundTripMs: Date.now() - t2 });
} catch (e) {
  report.errors.push(String(e).slice(0, 300));
  console.log('ERROR', String(e).slice(0, 300));
  await shot('99-error');
} finally {
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close().catch(() => {});
}
