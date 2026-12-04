import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 4 Dec 2026, coordinator hand test of 4dc952b6: the [-] of an expanded reply covered the first bullet dot.
const css = fs.readFileSync(path.resolve(__dirname, '../client/components/blip/RizzomaBlip.css'), 'utf8');

describe('the fold control of an expanded reply stands beside the first bullet', () => {
  it('moves the text of a blip that has its own [-] control 18 px to the right', () => {
    expect(css).toMatch(/\.blip-container\.expanded:has\(> \.blip-expander\) > \.blip-content > \.blip-view-mode > \.blip-content-row > \.blip-main-content > \.blip-text \{\s*padding-left: 18px !important;/);
  });
});
