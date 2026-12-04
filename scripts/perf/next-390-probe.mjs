#!/usr/bin/env node
// Does the Next button do anything on a phone-width screen? Lists every Next button with its visibility and box, then
// clicks the VISIBLE one with a real mouse click at its centre and reports which blip became active and how long it took.
// Run: GDRIVE_ROOT=... xvfb-run -a env -u WAYLAND_DISPLAY node scripts/perf/next-390-probe.mjs
// Env: LIVE_BASE, TOPIC, ACCOUNT (FRACTAL1|FRACTAL2), WIDTH (390), HEIGHT (844), PRESSES (5), OUT
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const TOPIC = process.env.TOPIC || '917d750213736e02a665422fca0c9db6';
const ACC = process.env.ACCOUNT || 'FRACTAL1';
const WIDTH = Number(process.env.WIDTH || 390);
const HEIGHT = Number(process.env.HEIGHT || 844);
const PRESSES = Number(process.env.PRESSES || 5);
const OUT = process.env.OUT || `/home/stephan/ledger-evidence/next-390-${Date.now().toString(36)}`;
fs.mkdirSync(OUT, { recursive: true });
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = new RegExp(`^(RIZZOMA_MODERN_${ACC}_(?:USER|PASSWORD))=(.*)$`).exec(line.replace(/\r$/, ''));
  if (m) env[m[1].replace(`RIZZOMA_MODERN_${ACC}_`, '')] = m[2].replace(/^["']|["']$/g, '');
}
if (!env.USER) { console.log('credentials missing'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: false });
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, isMobile: WIDTH < 500, hasTouch: WIDTH < 500 });
const page = await ctx.newPage(); page.setDefaultTimeout(40000);
const k = page.keyboard;
await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
await page.getByPlaceholder('Email address').click(); await k.press('Control+a'); await k.type(env.USER, { delay: 12 });
await page.getByPlaceholder('Password', { exact: true }).click(); await k.press('Control+a'); await k.type(env.PASSWORD, { delay: 12 });
await page.locator('.submit-btn').click();
await sleep(5000);
await page.goto(`${BASE}/?layout=rizzoma#/topic/${TOPIC}`, { waitUntil: 'domcontentloaded' });
await sleep(9000);
const buttons = await page.evaluate(() => [...document.querySelectorAll('button.next-button, [class*="next" i]')]
  .filter((e) => /next/i.test(e.textContent || '') || e.classList.contains('next-button'))
  .map((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return { tag: e.tagName, cls: String(e.className).slice(0, 80), text: (e.textContent || '').trim().slice(0, 20), disabled: !!e.disabled,
      box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], display: cs.display, visibility: cs.visibility, pointer: cs.pointerEvents }; }));
console.log('NEXT-LIKE ELEMENTS'); for (const b of buttons) console.log(JSON.stringify(b));
const unread = async () => page.evaluate(async (tid) => ((await (await fetch(`/api/waves/${tid}/unread`, { credentials: 'include' })).json()).unread || []).length, TOPIC);
await page.screenshot({ path: path.join(OUT, 'p0-before.png') });
for (let i = 1; i <= PRESSES; i += 1) {
  const before = await unread();
  const target = await page.evaluate(() => {
    const vis = [...document.querySelectorAll('button.next-button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; });
    const e = vis[vis.length - 1]; if (!e) return null; const r = e.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, n: vis.length, text: e.textContent.trim(), disabled: e.disabled };
  });
  if (!target) { console.log(`press ${i}: no visible Next button`); break; }
  const hit = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}.${String(e.className).slice(0, 60)}` : null; }, target);
  const t0 = Date.now();
  if (WIDTH < 500) await page.touchscreen.tap(target.x, target.y); else await page.mouse.click(target.x, target.y);
  let active = null; let ms = null;
  for (let w = 0; w < 60; w += 1) {
    active = await page.evaluate(() => { const a = document.querySelector('.blip-container.active, .rizzoma-blip.active, [data-blip-id].active'); return a ? a.getAttribute('data-blip-id') : null; });
    if (active) { ms = Date.now() - t0; break; }
    await sleep(50);
  }
  await sleep(1500);
  const after = await unread();
  console.log(`press ${i}: visible Next buttons=${target.n} text='${target.text}' disabled=${target.disabled} element at point=${hit} active=${active} ms_to_active=${ms} unread ${before} -> ${after}`);
  await page.screenshot({ path: path.join(OUT, `p${i}.png`) });
}
// Layout dump: from the active blip's text up to the topic, every box with its width, left/right offsets and paddings,
// so a squeezed text column on a phone can be traced to the element that takes the width.
const chain = await page.evaluate(() => {
  const depth = (e) => { let d = 0; while (e) { if (e.classList && e.classList.contains('inline-child-expanded')) d += 1; e = e.parentElement; } return d; }; const a = [...document.querySelectorAll('.blip-container.nested-blip')].filter((e) => e.getClientRects().length).sort((x, y) => depth(y) - depth(x))[0] || document.querySelector('[data-blip-id].active');
  const t = a && (a.querySelector('.blip-text') || a);
  const rows = []; let e = t;
  while (e && e !== document.body && rows.length < 60) {
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    rows.push(`${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 4).join('.')} x=${Math.round(r.x)} w=${Math.round(r.width)} pl=${cs.paddingLeft} pr=${cs.paddingRight} ml=${cs.marginLeft} mr=${cs.marginRight} bl=${cs.borderLeftWidth} disp=${cs.display}`);
    e = e.parentElement;
  }
  return rows;
});
console.log('LAYOUT CHAIN (active blip text -> up)'); for (const r of chain) console.log(r);
// Which rules set padding-right on the list items of that chain (inline style included)
const sources = await page.evaluate(() => {
  const depth = (e) => { let d = 0; while (e) { if (e.classList && e.classList.contains('inline-child-expanded')) d += 1; e = e.parentElement; } return d; }; const a = [...document.querySelectorAll('.blip-container.nested-blip')].filter((e) => e.getClientRects().length).sort((x, y) => depth(y) - depth(x))[0] || document.querySelector('[data-blip-id].active');
  const lis = []; let e = a; while (e) { if (e.tagName === 'LI') lis.push(e); e = e.parentElement; }
  const rules = [];
  const walk = (list, media) => { for (const r of list) { if (r.cssRules && r.media) { if (matchMedia(r.media.mediaText).matches) walk(r.cssRules, r.media.mediaText); } else if (r.style && (r.style.paddingRight || r.style.padding)) rules.push({ sel: r.selectorText, pr: r.style.paddingRight || r.style.padding, imp: r.style.getPropertyPriority('padding-right'), media }); } };
  for (const s of document.styleSheets) { try { walk(s.cssRules, ''); } catch { /* cross-origin */ } }
  return lis.slice(0, 8).map((li) => ({ inline: li.getAttribute('style'), pr: getComputedStyle(li).paddingRight, cls: li.className,
    inICE: !!li.closest('.inline-child-expanded'), inBlipText: !!li.closest('.blip-text'), inTopicView: !!li.closest('.topic-content-view'),
    m1: li.matches('.inline-child-expanded .blip-text li'), x: Math.round(li.getBoundingClientRect().x), w: Math.round(li.getBoundingClientRect().width),
    rules: rules.filter((r) => { try { return li.matches(r.sel); } catch { return false; } }).map((r) => `${r.media ? '@' + r.media + ' ' : ''}${r.sel} {padding-right:${r.pr}${r.imp ? ' !' + r.imp : ''}}`) }));
});
console.log('PADDING-RIGHT SOURCES'); for (const s of sources) console.log(JSON.stringify(s));
await browser.close();
console.log(`OUT ${OUT}`);
