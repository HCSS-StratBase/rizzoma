#!/usr/bin/env node
// Light/dark screenshots of the topic view for the sun/moon toggle (17 Dec 2026).
// Signs in through the app's own login route, opens the newest topic, and captures at 1366 and 390 px:
// light, the toggle's position next to the topic gear, dark after a click, and dark after a reload
// (the choice is remembered). Prints measured facts (toggle/gear boxes, data-theme, labels).
//
//   THEME_BASE=http://127.0.0.1:8198 THEME_EMAIL=... THEME_PASS=... THEME_OUT=dir node scripts/theme-capture.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.THEME_BASE || 'http://127.0.0.1:8198';
const email = process.env.THEME_EMAIL;
const password = process.env.THEME_PASS;
const out = process.env.THEME_OUT || 'screenshots/theme-capture';
if (!email || !password) throw new Error('THEME_EMAIL and THEME_PASS are required');
fs.mkdirSync(out, { recursive: true });

const facts = [];
const browser = await chromium.launch({ headless: true });

async function login(page) {
  await page.goto(`${base}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' });
  const res = await page.evaluate(async ({ email, password }) => {
    await fetch('/api/auth/csrf', { credentials: 'include' });
    const raw = document.cookie.split('; ').find((e) => e.startsWith('XSRF-TOKEN='));
    const csrf = raw ? decodeURIComponent(raw.split('=')[1] || '') : '';
    const r = await fetch('/api/auth/login', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ email, password }),
    });
    return r.status;
  }, { email, password });
  if (res !== 200) throw new Error(`login status ${res}`);
}

async function openTopic(page) {
  const topics = await page.evaluate(async () => {
    const r = await fetch('/api/topics?limit=5', { credentials: 'include' });
    return r.ok ? r.json() : null;
  });
  const list = Array.isArray(topics) ? topics : (topics?.topics || topics?.items || []);
  const id = list[0]?._id || list[0]?.id;
  if (!id) throw new Error('no topic to open');
  await page.goto(`${base}/?layout=rizzoma#/topic/${id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="theme-toggle"]', { timeout: 30000 });
  await page.waitForTimeout(1500);
  return id;
}

async function measure(page, label) {
  const m = await page.evaluate(() => {
    const t = document.querySelector('[data-testid="theme-toggle"]');
    const g = document.querySelector('.gear-menu-container');
    const a = document.querySelector('.user-avatar-small');
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      label: t?.getAttribute('aria-label'), title: t?.getAttribute('title'),
      toggle: box(t), gear: box(g), avatar: box(a),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  facts.push({ label, ...m });
  return m;
}

for (const [w, h] of [[1366, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await login(page);
  await openTopic(page);
  await measure(page, `${w} light`);
  await page.screenshot({ path: path.join(out, `${w}-1-light.png`) });
  await page.click('[data-testid="theme-toggle"]');
  await page.waitForTimeout(500);
  await measure(page, `${w} dark after click`);
  await page.screenshot({ path: path.join(out, `${w}-2-dark.png`) });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="theme-toggle"]', { timeout: 30000 });
  await page.waitForTimeout(1500);
  await measure(page, `${w} dark after reload`);
  await page.screenshot({ path: path.join(out, `${w}-3-dark-reload.png`) });
  if (w === 1366) {
    // topic gear menu open in dark mode (menus must stay in place and readable)
    await page.click('.gear-btn');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, `${w}-4-dark-gear-menu.png`) });
    await page.keyboard.press('Escape');
  }
  // back to light for the next viewport's fresh context; also proves the switch back
  await page.click('[data-testid="theme-toggle"]');
  await page.waitForTimeout(400);
  await measure(page, `${w} light again`);
  facts.push({ label: `${w} page errors`, errors });
  await ctx.close();
}
await browser.close();
fs.writeFileSync(path.join(out, 'facts.json'), JSON.stringify(facts, null, 1));
console.log(JSON.stringify(facts, null, 1));
