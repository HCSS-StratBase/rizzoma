#!/usr/bin/env node
// Measures where the [-] fold control of each expanded reply sits against its first text line, and counts reply fields.
// Env: GDRIVE_ROOT, ACCOUNT (FRACTAL3), TOPIC (title text in the list), WIDTH, HEIGHT, OUT
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const ACC = process.env.ACCOUNT || 'FRACTAL3';
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = new RegExp(`^RIZZOMA_MODERN_${ACC}_(USER|PASSWORD)=(.*)$`).exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: false });
const page = await (await browser.newContext({ viewport: { width: Number(process.env.WIDTH || 1366), height: Number(process.env.HEIGHT || 757) } })).newPage();
const k = page.keyboard;
await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
await page.getByPlaceholder('Email address').click(); await k.type(env.USER, { delay: 10 });
await page.getByPlaceholder('Password', { exact: true }).click(); await k.type(env.PASSWORD, { delay: 10 });
await page.locator('.submit-btn').click(); await sleep(6000);
await page.getByText(process.env.TOPIC || 'ACCEPTANCE 1795911901411').first().click(); await sleep(4000);
for (let i = 0; i < 4; i++) {
  const c = page.locator('.topic-content-view .blip-collapsed-row:visible').first();
  if (await c.count()) { await c.click(); await sleep(1500); }
}
const measure = () => page.evaluate(() => [...document.querySelectorAll('.blip-container.expanded')].map((b) => {
  const ex = [...b.children].find((c) => c.classList.contains('blip-expander'));
  const li = b.querySelector('.blip-text li, .blip-text p');
  if (!ex || !li) return null;
  const e = ex.getBoundingClientRect(); const l = li.getBoundingClientRect(); const c = b.getBoundingClientRect();
  return `offset expander=${Math.round(e.y - c.y)} line=${Math.round(l.y - c.y)} ${b.getAttribute('data-blip-id').slice(-6)} active=${b.classList.contains('active')} expander y=${Math.round(e.y)} h=${Math.round(e.height)} first-line y=${Math.round(l.y)} text='${li.textContent.trim().slice(0, 20)}' centre diff=${Math.round(e.y + e.height / 2 - (l.y + Math.min(l.height, 22) / 2))}`;
}).filter(Boolean));
for (const r of await measure()) console.log('A', r);
await page.locator('.topic-content-view .blip-container.expanded:not(.topic-root) .blip-text li').first().click(); await sleep(1500);
for (const r of await measure()) console.log('B', r);
await page.screenshot({ path: (process.env.OUT || '/tmp/expander.png').replace('.png', '-b.png') });
await page.locator('.topic-content-view .wave-title, .topic-content-view h1, .topic-content-view .topic-root .blip-text').first().click(); await sleep(1500);
for (const r of await measure()) console.log('C', r);
console.log('reply fields visible', await page.locator('.topic-content-view [placeholder="Write a reply..."]:visible').count());
await page.screenshot({ path: process.env.OUT || '/tmp/expander.png' });
await browser.close();
