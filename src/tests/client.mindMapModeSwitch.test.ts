// @vitest-environment node
// Mind-map short / expanded switch in the right rail: the active mode must be unmistakable in both themes.
// Regression (release ee82171a): the generated dark rule for every switch button (specificity 0,2,2) beat the
// light `.active` rule (0,2,1), so in dark both buttons had the same #23467a fill and only bold text differed.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-ignore: plain ES module script without type declarations
import * as gen from '../../scripts/gen-dark-theme.mjs';

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, p), 'utf8');
const LIGHT = read('../client/components/RightToolsPanel.css');
const THEME = read('../client/styles/theme.css');
const DARK = read('../client/styles/theme-dark.generated.css');
const { contrast, parseColour } = gen as any;

type Rule = { selector: string; body: string; spec: [number, number, number] };

function specificity(sel: string): [number, number, number] {
  const s = sel.replace(/::?[a-z-]+\([^)]*\)/g, (m) => (m.startsWith('::') ? ' ' : m.replace(/^:/, '.')));
  const ids = (s.match(/#[\w-]+/g) || []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
  const types = (s.replace(/\[[^\]]+\]/g, '').match(/(^|[\s>+~])([a-z][\w-]*)/gi) || []).length;
  return [ids, classes, types];
}

function rules(css: string): Rule[] {
  const out: Rule[] = [];
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  body.replace(/([^{}]+)\{([^{}]*)\}/g, (_m, sels: string, decl: string) => {
    for (const sel of sels.split(',')) {
      const selector = sel.trim();
      if (!selector || selector.startsWith('@')) continue;
      out.push({ selector, body: decl, spec: specificity(selector) });
    }
    return '';
  });
  return out;
}

const all = [...rules(LIGHT), ...rules(DARK), ...rules(THEME)]; // load order: component, generated, theme.css

/** Resolve one property for a switch button in a theme, by specificity then source order. */
function resolve(prop: string, theme: 'light' | 'dark', active: boolean): string | undefined {
  let best: { spec: [number, number, number]; idx: number; value: string } | undefined;
  all.forEach((r, idx) => {
    if (!/\.mindmap-view-switch-buttons button/.test(r.selector)) return;
    if (/:hover|::before|::after/.test(r.selector)) return;
    const darkOnly = r.selector.includes("data-theme='dark'");
    if (darkOnly && theme === 'light') return;
    const needsActive = /button\.active/.test(r.selector);
    const needsInactive = /:not\(\.active\)/.test(r.selector);
    if (needsActive && !active) return;
    if (needsInactive && active) return;
    const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(r.body);
    if (!m) return;
    const value = m[1].replace(/!important/, '').trim();
    const cmp = (a: number[], b: number[]) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
    if (!best || cmp(r.spec, best.spec) > 0 || (cmp(r.spec, best.spec) === 0 && idx > best.idx)) best = { spec: r.spec, idx, value };
  });
  return best?.value;
}

const tokens: Record<string, string> = { 'var(--rz-bg)': '#0d1f3c', 'var(--rz-gold)': '#dbad50', 'var(--rz-text)': '#e8edf3', 'var(--rz-panel)': '#1a3761', 'var(--rz-raised)': '#23467a', 'var(--rz-muted)': '#a9bfd4' };
const colour = (v?: string) => (v ? tokens[v] ?? v : v);

describe('mind-map short / expanded switch', () => {
  it('light mode is unchanged: active #304E69, inactive #9FA8B3', () => {
    expect(resolve('background', 'light', true)?.toLowerCase()).toBe('#304e69');
    expect(resolve('background', 'light', false)?.toLowerCase()).toBe('#9fa8b3');
  });

  it('dark mode: active and inactive buttons have different fills', () => {
    const a = colour(resolve('background', 'dark', true));
    const i = colour(resolve('background', 'dark', false));
    expect(a).toBeDefined();
    expect(a).not.toBe(i);
  });

  it('dark mode: the active button carries the house gold outline and gold text, like the other active dark controls', () => {
    const shadow = resolve('box-shadow', 'dark', true) || '';
    const outline = resolve('outline', 'dark', true) || '';
    expect(`${shadow} ${outline}`).toMatch(/var\(--rz-gold\)|#dbad50/i);
    expect(colour(resolve('color', 'dark', true))?.toLowerCase()).toBe('#dbad50');
    expect(resolve('box-shadow', 'dark', false) || 'none').not.toMatch(/rz-gold|dbad50/i);
  });

  it('dark mode: active label meets 4.5:1 on its fill, inactive label stays readable', () => {
    const fillA = parseColour(colour(resolve('background', 'dark', true))).rgb;
    const textA = parseColour(colour(resolve('color', 'dark', true))).rgb;
    expect(contrast(textA, fillA)).toBeGreaterThanOrEqual(4.5);
    const fillI = parseColour(colour(resolve('background', 'dark', false))).rgb;
    const textI = parseColour(colour(resolve('color', 'dark', false)) ?? '#ffffff').rgb;
    expect(contrast(textI, fillI)).toBeGreaterThanOrEqual(4.5);
  });
});
