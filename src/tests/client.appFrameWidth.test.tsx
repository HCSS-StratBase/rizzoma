// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { sanitizeRichHtml } from '../client/lib/sanitizeRichHtml';

// SDS, 30 Nov 2026: sandboxed app gadgets in nested blips rendered as 100 px slivers with their own scrollbars.
// Cause: the stored iframe has no width attribute, and Number(null) === 0 clamped the width to 100.
const stored = '<ul><li><p>Sandboxed Focus Timer + Notes Scratchpad:</p></li><li><p></p><figure data-gadget-type="app-frame" data-app-id="focus-timer" data-app-instance-id="app-1" data-app-title="Focus Timer" data-app-src="/gadgets/apps/focus-timer/index.html" data-app-height="420" class="gadget-block gadget-app-frame"><iframe src="/gadgets/apps/focus-timer/index.html" title="Focus Timer" style="width: 100%; min-height: 420px;"></iframe></figure></li></ul>';

describe('app frame width after sanitizing', () => {
  it('never clamps a missing width to 100 px and keeps the frame full width', () => {
    const host = document.createElement('div');
    host.innerHTML = sanitizeRichHtml(stored);
    const frame = host.querySelector('iframe')!;
    expect(frame).toBeTruthy();
    expect(frame.getAttribute('width')).not.toBe('100');
    expect(frame.getAttribute('style') || '').toContain('width: 100%');
    expect(frame.getAttribute('height')).toBe('420');
  });

  it('the blip stylesheet hides the empty bullet row before a gadget and fills the width', () => {
    const css = readFileSync('src/client/components/blip/RizzomaBlip.css', 'utf8');
    expect(css).toMatch(/figure\[data-gadget-type="app-frame"\] iframe \{[^}]*width: 100% !important/);
    expect(css).toMatch(/li > p:empty:has\(\+ figure\.gadget-block\)/);
    expect(css).toMatch(/ul > li:has\(> figure\.gadget-block:first-child\)::before/);
    expect(css).toMatch(/ul > li:has\(> p:first-child:empty \+ figure\.gadget-block\)::before \{\s*content: none !important/);
    // a :has() nested inside :has() is invalid CSS and silently drops the whole rule (first attempt, 1 Dec 2026)
    expect(css).not.toMatch(/:has\([^)]*:has\(/);
  });
});
