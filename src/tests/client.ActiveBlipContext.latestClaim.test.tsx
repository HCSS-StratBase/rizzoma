import { act } from 'react';
import { describe, it, expect, beforeAll } from 'vitest';
import { createRoot } from 'react-dom/client';
import { ActiveBlipProvider, useActiveBlip } from '../client/components/blip/ActiveBlipContext';

describe('client: the active-blip slot reports the latest claim at once (5 Dec 2026)', () => {
  beforeAll(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; });
  it('getActiveBlipId returns a claim before React has rendered it, so a late effect cannot undo it', async () => {
    let ctx: ReturnType<typeof useActiveBlip> = null;
    function Probe() { ctx = useActiveBlip(); return null; }
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => { root.render(<ActiveBlipProvider><Probe /></ActiveBlipProvider>); });
    expect(ctx!.getActiveBlipId!()).toBeNull();
    let seenInline: string | null = 'unset';
    act(() => {
      ctx!.setActiveBlip('w:b1');
      seenInline = ctx!.getActiveBlipId!();
    });
    expect(seenInline).toBe('w:b1');
    expect(ctx!.activeBlipId).toBe('w:b1');
    act(() => root.unmount());
  });
});
