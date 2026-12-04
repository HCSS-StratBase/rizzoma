#!/usr/bin/env node
// Signs in as a test account and prints the element stack at given points (debugging layout debris).
// Env: GDRIVE_ROOT, ACCOUNT (FRACTAL1), WIDTH, HEIGHT, POINTS="x,y;x,y", HASH (optional), OUT
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const ACC = process.env.ACCOUNT || 'FRACTAL1';
const WIDTH = Number(process.env.WIDTH || 1366);
const HEIGHT = Number(process.env.HEIGHT || 757);
const OUT = process.env.OUT || '/tmp/element-at.png';
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = new RegExp(`^RIZZOMA_MODERN_${ACC}_(USER|PASSWORD)=(.*)$`).exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: false });
const page = await (await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } })).newPage();
const k = page.keyboard;
await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
await page.getByPlaceholder('Email address').click(); await k.type(env.USER, { delay: 10 });
await page.getByPlaceholder('Password', { exact: true }).click(); await k.type(env.PASSWORD, { delay: 10 });
await page.locator('.submit-btn').click(); await sleep(6000);
if (process.env.HASH) { await page.goto(`${BASE}/?layout=rizzoma${process.env.HASH}`); await sleep(7000); }
for (const pt of (process.env.POINTS || '').split(';').filter(Boolean)) {
  const [x, y] = pt.split(',').map(Number);
  const stack = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).slice(0, 8).map((e) => {
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return `${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 3).join('.')} [${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}] pos=${cs.position} z=${cs.zIndex} txt='${(e.textContent || '').trim().slice(0, 30)}'`;
  }), { x, y });
  console.log(`POINT ${x},${y}`); for (const s of stack) console.log('  ', s);
}
const frames = await page.evaluate(() => new Promise((res) => { const t = []; let last = performance.now(); const f = (now) => { t.push(now - last); last = now; if (t.length < 60) requestAnimationFrame(f); else res(t); }; requestAnimationFrame(f); }));
const sorted = [...frames].sort((a, b) => a - b);
console.log('IDLE FRAME ms median', sorted[30].toFixed(1), 'p90', sorted[54].toFixed(1), 'max', sorted[59].toFixed(1));
const anim = await page.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name}:${a.animationName || a.transitionProperty || ''}:${a.effect && a.effect.target ? (a.effect.target.className || a.effect.target.tagName) : ''}`).slice(0, 20));
console.log('RUNNING ANIMATIONS', anim.length, JSON.stringify(anim));
console.log('DOM elements', await page.evaluate(() => document.getElementsByTagName('*').length));
const tips = await page.evaluate(() => { const t = document.querySelector('.tips-box'); if (!t) return null; const r = t.getBoundingClientRect(); return { cls: t.className, box: [r.x, r.y, r.width, r.height], parent: t.parentElement && t.parentElement.className, parentH: t.parentElement && t.parentElement.getBoundingClientRect().height }; });
console.log('TIPS', JSON.stringify(tips));
await page.screenshot({ path: OUT });
await browser.close();
