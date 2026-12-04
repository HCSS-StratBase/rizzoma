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
for (let i = 0; i < 1; i++) {
  const c = page.locator('.blip-collapsed-row:visible').first();
  if (await c.count()) { await c.click(); await sleep(1500); }
}
const info = await page.evaluate(() => [...document.querySelectorAll('.blip-container.expanded')].map((b) => {
  const ex = [...b.children].find((c) => c.classList.contains('blip-expander'));
  const row = b.querySelector('.blip-content-row');
  const li = b.querySelector('.blip-content-row .blip-text li, .blip-content-row .blip-text p');
  const c = b.getBoundingClientRect();
  const off = (e) => e ? Math.round(e.getBoundingClientRect().top - c.top) : null;
  return `${(b.getAttribute('data-blip-id') || '').slice(-8)} active=${b.classList.contains('active')} exStyleTop='${ex ? ex.style.top : 'no-ex'}' ex=${off(ex)} row=${off(row)} li=${off(li)} liH=${li ? Math.round(li.getBoundingClientRect().height) : null} cls=${row ? [...row.children].map((x) => x.className).join('|').slice(0, 120) : ''}`;
}));
for (const r of info) console.log(r);
await page.screenshot({ path: process.env.OUT || '/tmp/expander.png' });
await browser.close();
