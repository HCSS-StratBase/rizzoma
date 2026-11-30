import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 30 Nov 2026: nested blips were one word wide on a 390 px phone because every nested blip reserved ~138 px on the
// right for its avatar column. The phone block must keep those reservations at zero and put the avatar above the text.
const css = fs.readFileSync(path.resolve(__dirname, '../client/components/blip/RizzomaBlip.css'), 'utf8');
const phone = css.slice(css.indexOf('PHONE READING WIDTH'));

describe('phone reading width (nested blips at <= 600 px)', () => {
  it('has the phone block inside a max-width 600px media query', () => {
    expect(phone).toContain('@media (max-width: 600px)');
  });
  it('drops the right reservations of nested text, main content and list items', () => {
    expect(phone).toMatch(/\.inline-child-expanded \.blip-text[^{]*\{\s*padding-right: 0 !important;/);
    expect(phone).toMatch(/blip-main-content[^{]*\{\s*padding-right: 0 !important;/);
    expect(phone).toMatch(/--li-reserve: 0px/);
  });
  it('puts the avatar and date on their own line instead of a side column', () => {
    expect(phone).toMatch(/position: static !important;[\s\S]*order: -1 !important;/);
  });
});
