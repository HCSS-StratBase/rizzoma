#!/usr/bin/env node
// What happens when the LAST unread blip has been read and Next turns blue? (3 Dec 2026, Liliia: "once all messages were
// read ... it tries to load the topic for like 5 minutes already"; SDS: "when all unread blips have been seen, clicking the
// blue Next should go to the first unread blip in the next topic on the list".) Walks Next through one topic until nothing is
// unread, then presses the blue Next several times and records, per press: the button's class, the URL hash before and after,
// the time until the page is ready again, any "Loading..." that stays, and requests in flight.
// Run:  GDRIVE_ROOT=... node scripts/perf/next-to-end.mjs   Env: TOPIC="id", RATE=4, EXTRA=4
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const VPS = process.env.RIZZOMA_VPS || 'root@138.201.62.161';
const TOPIC = process.env.TOPIC;
const RATE = Number(process.env.RATE || 4);
const EXTRA = Number(process.env.EXTRA || 4);
if (!TOPIC || !process.env.GDRIVE_ROOT) { console.log('TOPIC and GDRIVE_ROOT are required'); process.exit(2); }
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const access = (action, id) => { try { execFileSync('ssh', ['-o', 'BatchMode=yes', VPS, `python3 /tmp/ns_access.py ${action} '${env.RIZZOMA_MODERN_FRACTAL2_USER}' ${id} >/dev/null`], { stdio: 'ignore', timeout: 180000 }); } catch { console.log('access', action, id, 'failed'); } };
access('remove', TOPIC); access('add', TOPIC);
const browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 600 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(240000);
  const inflight = new Set();
  page.on('request', (r) => inflight.add(r)); page.on('requestfinished', (r) => inflight.delete(r)); page.on('requestfailed', (r) => inflight.delete(r));
  const k = page.keyboard;
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await page.getByPlaceholder('Email address').click(); await k.type(env.RIZZOMA_MODERN_FRACTAL2_USER, { delay: 8 });
  await page.getByPlaceholder('Password', { exact: true }).click(); await k.type(env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, { delay: 8 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
  await sleep(2000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  await page.goto(`${BASE}/?layout=rizzoma#/topic/${TOPIC}`, { waitUntil: 'domcontentloaded' });
  await page.locator('button.next-button').first().waitFor({ timeout: 120000 });
  await sleep(2500);
  const state = () => page.evaluate(() => {
    const b = document.querySelector('button.next-button');
    return { cls: b ? b.className : null, disabled: b ? b.disabled : null, text: b ? (b.textContent || '').trim() : null, hash: location.hash.slice(0, 60), loading: Array.from(document.querySelectorAll('.loading, .topic-loading')).some((e) => /Loading/i.test(e.textContent || '') && e.offsetParent), unreadGreen: document.querySelectorAll('[data-unread="1"]').length };
  });
  let presses = 0; let lastCls = (await state()).cls;
  console.log('start', JSON.stringify(await state()));
  while (presses < 120) {
    const before = await state();
    if (before.disabled) { console.log('button disabled at press', presses); break; }
    await page.evaluate(() => document.querySelector('button.next-button')?.click());
    presses += 1; await sleep(700);
    const after = await state();
    if (after.cls !== lastCls || after.hash !== before.hash) { console.log(`press ${presses}: class/hash change`, JSON.stringify({ before: before.cls, after: after.cls, hashBefore: before.hash, hashAfter: after.hash })); lastCls = after.cls; }
    if (!String(after.cls || '').includes('has-unread')) break;
  }
  console.log(`walked ${presses} presses; now ${JSON.stringify(await state())}`);
  for (let i = 1; i <= EXTRA; i += 1) {
    const s0 = await state(); const t0 = Date.now();
    await page.evaluate(() => document.querySelector('button.next-button')?.click());
    let ready = null;
    while (Date.now() - t0 < 120000) {
      await sleep(250);
      const s = await state();
      if (!s.loading && Date.now() - t0 > 800) { ready = Date.now() - t0; break; }
    }
    const s1 = await state();
    const heap = await page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1048576));
    console.log(JSON.stringify({ extraPress: i, before: { cls: s0.cls, hash: s0.hash }, after: { cls: s1.cls, hash: s1.hash, loading: s1.loading, unreadGreen: s1.unreadGreen }, readyMs: ready, stillLoading: ready === null, requestsInFlight: inflight.size, heapMB: heap }));
    await sleep(800);
  }
  await page.screenshot({ path: process.env.SHOT || '/tmp/rz/next-to-end.png' });
} finally {
  await browser.close();
  access('remove', TOPIC);
}
