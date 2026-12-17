#!/usr/bin/env node
// Generates src/client/styles/theme-dark.generated.css: the house-navy dark theme (RUBASE_WEB_STANDARD H2).
// Every colour declaration in the client stylesheets gets a twin rule scoped to html[data-theme='dark'], with the
// colour mapped onto the navy ramp below. Light mode is untouched: every emitted selector starts with the dark scope.
// Hand-written dark rules (page background, gold active and focus states, selection, caret) live in theme.css and
// load after this file.
//
//   node scripts/gen-dark-theme.mjs          write the file
//   node scripts/gen-dark-theme.mjs --check  exit 1 when the file is out of date (used by the unit test)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src/client');
const OUT = path.join(SRC, 'styles/theme-dark.generated.css');
const SCOPE = "html[data-theme='dark']";

// House tokens (RUBASE_WEB_STANDARD H2) and the steps between them.
export const NAVY = {
  bg: '#0d1f3c', // page
  sunk: '#112748', // light-grey fills (hover rows, wells)
  panel: '#1a3761', // blips, panels, menus, modals (white in light mode)
  raised: '#23467a', // toolbars, grey buttons
  slate: '#2a4c80', // mid-dark neutral surfaces
  deep: '#08162d', // dark surfaces that carry white text (tooltips, phone header)
  line: '#2e5288', // light borders
  lineStrong: '#4a6c9e', // mid borders
  text: '#e8edf3',
  muted: '#a9bfd4', // secondary text (lighter than lightblue so it passes 4.5:1 on the panel)
  lightblue: '#82a0bc', // disabled text, strong borders
  gold: '#dbad50',
  accent: '#2b5590', // the bright Rizzoma blue of buttons, tiles and ribbons
};

// ---------- colour maths ----------
const NAMED = { white: [255, 255, 255], black: [0, 0, 0] };
export function parseColour(s) {
  s = s.trim().toLowerCase();
  if (NAMED[s]) return { rgb: NAMED[s], a: 1 };
  let m = s.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { rgb, a };
  }
  m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { rgb: [m[1], m[2], m[3]].map(Number), a };
  }
  return null;
}
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
export const hex = (rgb) => '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
export const rgbOf = (h) => parseColour(h).rgb;
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function fromHsl([h, s, l]) {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
const chroma = (rgb) => (Math.max(...rgb) - Math.min(...rgb)) / 255;
// Greys and the legacy slate blues (#728AA0 rails, #8EA2B5 disabled buttons) are surfaces, not accents.
const isNeutral = (rgb) => chroma(rgb) < 0.1 || toHsl(rgb)[1] < 0.3;
// The bright Rizzoma blue (#4EA0F1, #5DABF7, #4285f4 ...): buttons, tiles, the edit ribbon, the selected row.
const isRizzomaBlue = (rgb) => { const [h, s] = toHsl(rgb); const y = luminance(rgb); return h > 0.53 && h < 0.64 && s >= 0.6 && y > 0.2 && y < 0.6; };
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, t)));
const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);
// Raise lightness (hue kept) until the colour reaches `ratio` against the panel.
function liftTo(rgb, ratio, against = rgbOf(NAVY.panel)) {
  if (contrast(rgb, against) >= ratio) return rgb;
  const [h, s] = toHsl(rgb);
  let l = toHsl(rgb)[2];
  for (let i = 0; i < 60 && l < 0.95; i++) {
    l += 0.01;
    const c = fromHsl([h, Math.min(s, 0.85), l]);
    if (contrast(c, against) >= ratio) return c;
  }
  return fromHsl([h, Math.min(s, 0.85), l]);
}

// ---------- mapping per role ----------
function mapBackground(rgb) {
  const y = luminance(rgb);
  if (isNeutral(rgb)) {
    if (y >= 0.9) return rgbOf(NAVY.panel);
    if (y >= 0.6) return rgbOf(NAVY.sunk);
    if (y >= 0.3) return rgbOf(NAVY.raised);
    // rails and dark slates: what is darker in light mode stays darker here, so hover states keep their direction
    if (y >= 0.08) return lerp(rgbOf('#0f2445'), rgbOf('#23467a'), (y - 0.08) / 0.22);
    return rgbOf(NAVY.deep);
  }
  if (isRizzomaBlue(rgb)) return rgbOf(NAVY.accent);
  if (y >= 0.6) return mix(rgbOf(NAVY.panel), rgb, 0.1); // pastel fills (notices, chips): a faint tint of navy in the same hue
  return rgb; // saturated buttons, badges and markers keep their colour
}
function mapText(rgb) {
  const y = luminance(rgb);
  if (isNeutral(rgb)) {
    if (y >= 0.85) return rgb; // white text sits on coloured buttons
    if (y < 0.1) return rgbOf(NAVY.text);
    if (y < 0.4) return rgbOf(NAVY.muted);
    return rgbOf(NAVY.lightblue); // light greys: placeholders and disabled text
  }
  // Very dark, moderately saturated text (#294158 editor body, #1d2b3c headings) is body text, not an accent.
  if (y < 0.08 && toHsl(rgb)[1] < 0.6) return rgbOf(NAVY.text);
  // against the lightest tinted fill (raised navy), so coloured text also reads on notices and chips
  return liftTo(rgb, 5, rgbOf(NAVY.raised)); // 5:1 leaves margin for the faint tints, which are a little lighter than raised
}
function mapBorder(rgb) {
  const y = luminance(rgb);
  if (isNeutral(rgb)) {
    if (y >= 0.6) return rgbOf(NAVY.line);
    if (y >= 0.2) return rgbOf(NAVY.lineStrong);
    return rgbOf(NAVY.lightblue);
  }
  return liftTo(rgb, 3);
}
function mapShadow(rgb) {
  return chroma(rgb) < 0.1 && luminance(rgb) >= 0.6 ? [0, 0, 0] : rgb;
}

const ROLE = (prop) => {
  if (/^(background|background-color|background-image)$/.test(prop)) return mapBackground;
  if (/^(color|fill|stroke|caret-color|text-decoration-color|-webkit-text-fill-color)$/.test(prop)) return mapText;
  if (/^(border|border-(top|right|bottom|left)|border(-(top|right|bottom|left))?-color|border-(block|inline)(-(start|end))?(-color)?|outline|outline-color|column-rule(-color)?)$/.test(prop)) return mapBorder;
  if (/^(box-shadow|text-shadow)$/.test(prop)) return mapShadow;
  return null;
};

const COLOUR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;

// The sprite filter (invert, hue-rotate 180deg, brightness 1.15, applied in sRGB) also repaints the element's own
// background and text. For those elements the generator writes the colour whose filtered image is the wanted one.
export const SPRITE_FILTER = 'invert(1) hue-rotate(180deg) brightness(1.15)';
export const WHITEN_FILTER = 'brightness(0) invert(0.93)';
const WHITEN_RE = /tabs-sprite|mapmode|show-hide-tips/; // these elements paint no colour of their own
const HUE180 = [[-0.574, 1.43, 0.144], [0.426, 0.43, 0.144], [0.426, 1.43, -0.856]];
function inv3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [[A, -(b * i - c * h), b * f - c * e], [B, a * i - c * g, -(a * f - c * d)], [C, -(a * h - b * g), a * e - b * d]].map((r) => r.map((v) => v / det));
}
const HUE180_INV = inv3(HUE180);
// Mid-grey glyphs (the show/hide replies arrows, the view-mode lines) need a stronger lift than 1.15 to reach 3:1.
export const SPRITE_BRIGHTNESS = { sprite_show_hide: 2 };
export const spriteK = (value) => { for (const [k, v] of Object.entries(SPRITE_BRIGHTNESS)) if (value.includes(k)) return v; return 1.15; };
export const spriteFilter = (k) => (k === 1.15 ? SPRITE_FILTER : `invert(1) hue-rotate(180deg) brightness(${k})`);
export function applySpriteFilter(rgb, k = 1.15) {
  const x = rgb.map((v) => 255 - v);
  return HUE180.map((r) => Math.max(0, Math.min(255, (r[0] * x[0] + r[1] * x[1] + r[2] * x[2]) * k)));
}
export function spritePreimage(target, k = 1.15) {
  const t = target.map((v) => v / k);
  const x = HUE180_INV.map((r) => r[0] * t[0] + r[1] * t[1] + r[2] * t[2]);
  return x.map((v) => Math.max(0, Math.min(255, 255 - v)));
}

export function mapValue(prop, value, underFilter = false) {
  const k = typeof underFilter === 'number' ? underFilter : 1.15;
  const fn = ROLE(prop);
  if (!fn) return null;
  let changed = false;
  const out = value.replace(/url\([^)]*\)/g, (u) => `\u0000${Buffer.from(u).toString('base64')}\u0000`).replace(COLOUR_RE, (tok) => {
    const c = parseColour(tok);
    if (!c) return tok;
    const m = underFilter ? spritePreimage(fn(c.rgb), k) : fn(c.rgb);
    const h = hex(m);
    if (h === hex(c.rgb)) return tok;
    changed = true;
    if (c.a < 1) return `rgba(${m.map((v) => Math.round(v)).join(', ')}, ${+c.a.toFixed(3)})`;
    return h;
  }).replace(/\u0000([^\u0000]*)\u0000/g, (_, b) => Buffer.from(b, 'base64').toString());
  return changed ? out : null;
}

function scopeSelector(sel) {
  return sel.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    if (/^:root\b/.test(s)) return s.replace(/^:root/, SCOPE);
    if (/^html\b/.test(s)) return s.replace(/^html/, SCOPE);
    return `${SCOPE} ${s}`;
  }).join(',\n');
}

function cssFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...cssFiles(p));
    else if (e.name.endsWith('.css') && !/styles\/theme/.test(p.replace(/\\/g, '/'))) out.push(p);
  }
  return out.sort();
}

export function generate() {
  const parts = [
    '/* GENERATED by scripts/gen-dark-theme.mjs from the client stylesheets. Do not edit by hand: run',
    ' * `node scripts/gen-dark-theme.mjs` after changing a stylesheet. House-navy dark theme (RUBASE_WEB_STANDARD H2);',
    ' * every rule is scoped to html[data-theme=\'dark\'], so light mode is unchanged. */',
  ];
  let rules = 0, decls = 0;
  // Pass 1: which elements carry a sprite icon (selector parts with pseudo-classes removed, so :hover counts).
  const isSpriteDecl = (d) => /^background(-image)?$/i.test(d.prop) && /url\(\s*['"]?\/s\/img\//.test(d.value)
    && !/#|rgb|\bwhite\b|\bblack\b/.test(d.value.replace(/url\([^)]*\)/g, ''))
    // already light glyphs or decoration; search_buttons is a whole light button picture, replaced in theme.css
    && !/diag-tips-border|active_blip_control_icons|plus_minus|search_buttons|blip-menu-v/.test(d.value); // blip-menu-v: light checkbox with a dark tick, reads as is
  const baseOf = (s) => s.trim().replace(/::?[a-z-]+(\([^)]*\))?/gi, '').replace(/\s+/g, ' ').trim();
  const spriteBases = new Map(); // element base selector -> brightness of its sprite filter
  for (const file of cssFiles(SRC)) {
    postcss.parse(fs.readFileSync(file, 'utf8')).walkRules((rule) => {
      rule.each((d) => {
        if (d.type === 'decl' && isSpriteDecl(d) && !WHITEN_RE.test(d.value)) rule.selector.split(',').forEach((s) => spriteBases.set(baseOf(s), spriteK(d.value)));
      });
    });
  }
  for (const file of cssFiles(SRC)) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const root = postcss.parse(fs.readFileSync(file, 'utf8'), { from: file });
    const outRoot = postcss.root();
    const containers = new Map([[root, outRoot]]);
    const containerFor = (node) => {
      if (containers.has(node)) return containers.get(node);
      const parent = containerFor(node.parent);
      const clone = node.clone({ nodes: [] });
      parent.append(clone);
      containers.set(node, clone);
      return clone;
    };
    root.walkRules((rule) => {
      for (let p = rule.parent; p; p = p.parent) if (p.type === 'atrule' && /keyframes$/i.test(p.name)) return;
      const out = [];
      const hit = rule.selector.split(',').map((s) => spriteBases.get(baseOf(s))).find((v) => v !== undefined);
      const underFilter = hit === undefined ? false : hit;
      // Glyph-sized boxes (list bullets, status dots: both sides 12px or less) paint a foreground with background:
      // they take text colours, so a #333 bullet becomes light instead of sinking into the navy.
      const px = (p) => { let v = null; rule.each((d) => { if (d.type === 'decl' && d.prop === p) { const m = /^(\d+(?:\.\d+)?)px$/.exec(d.value.trim()); v = m ? +m[1] : null; } }); return v; };
      const w = px('width'), h = px('height');
      const glyph = w !== null && h !== null && w <= 12 && h <= 12;
      rule.each((d) => {
        if (d.type !== 'decl') return;
        // Legacy sprite icons are dark glyphs on transparent: turn them light with the hue kept (green stays green).
        // Not when the same declaration also paints a background colour (the icon sits on its own swatch).
        // Sprites that mix light and dark glyphs (the left rail: light when idle, dark when active) are whitened
        // instead: every glyph becomes #ededed, which reads on every navy step (these elements paint no colour).
        if (isSpriteDecl(d)) out.push(postcss.decl({ prop: 'filter', value: WHITEN_RE.test(d.value) ? WHITEN_FILTER : spriteFilter(spriteK(d.value)) }));
        const prop = d.prop.toLowerCase();
        const v = glyph && /^background(-color)?$/.test(prop) && !/url\(/.test(d.value)
          ? mapValue('color', d.value, underFilter)
          : mapValue(prop, d.value, underFilter);
        if (v !== null) out.push(postcss.decl({ prop: d.prop, value: v, important: d.important }));
      });
      if (!out.length) return;
      const r = postcss.rule({ selector: scopeSelector(rule.selector) });
      out.forEach((d) => r.append(d));
      containerFor(rule.parent).append(r);
      rules++; decls += out.length;
    });
    if (outRoot.nodes.length) {
      parts.push(`\n/* ---- ${rel} ---- */`);
      parts.push(outRoot.toString().trim());
    }
  }
  parts.push(`\n/* ${rules} rules, ${decls} declarations */\n`);
  return { css: parts.join('\n'), rules, decls };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { css, rules, decls } = generate();
  if (process.argv.includes('--check')) {
    const cur = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (cur !== css) { console.error('theme-dark.generated.css is out of date: run node scripts/gen-dark-theme.mjs'); process.exit(1); }
    console.log('theme-dark.generated.css is current');
  } else {
    fs.writeFileSync(OUT, css);
    console.log(`wrote ${path.relative(ROOT, OUT)}: ${rules} rules, ${decls} declarations`);
  }
}
