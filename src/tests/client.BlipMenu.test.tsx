import type { JSX } from 'react';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { BlipMenu } from '../client/components/blip/BlipMenu';
import { createBlipMenuItems } from '../client/components/mobile/BottomSheetMenu';

type Listener = () => void;

class TestEditor {
  calls: string[] = [];
  undoEnabled = true;
  redoEnabled = true;
  activeMarks: Record<string, boolean> = {};
  private listeners: Record<string, Set<Listener>> = {};

  chain() {
    const commands = {
      focus: () => commands,
      toggleBold: () => { this.calls.push('bold'); return commands; },
      toggleItalic: () => { this.calls.push('italic'); return commands; },
      toggleUnderline: () => { this.calls.push('underline'); return commands; },
      toggleStrike: () => { this.calls.push('strike'); return commands; },
      setHighlight: ({ color }: { color?: string }) => { this.calls.push(`highlight:${color ?? ''}`); return commands; },
      toggleBulletList: () => { this.calls.push('bullet'); return commands; },
      toggleOrderedList: () => { this.calls.push('ordered'); return commands; },
      undo: () => { this.calls.push('undo'); return commands; },
      redo: () => { this.calls.push('redo'); return commands; },
      clearNodes: () => { this.calls.push('clearNodes'); return commands; },
      unsetAllMarks: () => { this.calls.push('unsetAllMarks'); return commands; },
      run: () => true,
    };
    return commands;
  }

  can() {
    return {
      undo: () => this.undoEnabled,
      redo: () => this.redoEnabled,
    };
  }

  isActive(mark: string) {
    return !!this.activeMarks[mark];
  }

  on(event: string, listener: Listener) {
    if (!this.listeners[event]) this.listeners[event] = new Set();
    this.listeners[event].add(listener);
  }

  off(event: string, listener: Listener) {
    this.listeners[event]?.delete(listener);
  }

  emit(event: string) {
    this.listeners[event]?.forEach((listener) => listener());
  }
}

function renderMenu(jsx: JSX.Element): { container: HTMLDivElement; root: Root } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(jsx);
  });
  return { container, root };
}

describe('client: BlipMenu toolbar', () => {
  beforeAll(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });
  let editor: TestEditor;
  let container: HTMLDivElement;
  let root: Root;

  const createBaseProps = () => ({
    isActive: true,
    isEditing: true,
    canEdit: true,
    canComment: true,
    clipboardAvailable: true,
    onStartEdit: vi.fn(),
    onFinishEdit: vi.fn(),
    onSend: vi.fn(),
    onSendTo: vi.fn(),
    onToggleComments: vi.fn(),
    onHideComments: vi.fn(),
    onShowComments: vi.fn(),
    onDelete: vi.fn(),
    onGetLink: vi.fn(),
    onCollapse: vi.fn(),
    onExpand: vi.fn(),
    onToggleCollapseByDefault: vi.fn(),
    collapseByDefault: false,
    onCopyComment: vi.fn(),
    onPasteAsReply: vi.fn(),
    onPasteAtCursor: vi.fn(),
    onCreateInlineChild: vi.fn(),
    isDeleting: false,
    isUploading: false,
    uploadProgress: null as number | null,
    onShowHistory: vi.fn(),
  });
  let baseProps: ReturnType<typeof createBaseProps>;

  beforeEach(() => {
    editor = new TestEditor();
    baseProps = createBaseProps();
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('finishes editing when Done is clicked', () => {
    const doneBtn = container.querySelector('[data-testid="blip-menu-done"]');
    expect(doneBtn).toBeTruthy();
    act(() => {
      doneBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(baseProps.onFinishEdit).toHaveBeenCalled();
  });

  it('fires formatting and history commands when buttons clicked', () => {
    const click = (title: string) => {
      const btn = container.querySelector(`button[title="${title}"]`);
      expect(btn).toBeTruthy();
      act(() => {
        btn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    };

    click('Undo (Ctrl+Z)');
    click('Redo (Ctrl+Shift+Z, Ctrl+Y)');
    click('Bold (Ctrl+B)');
    click('Italic (Ctrl+I)');
    click('Underline (Ctrl+U)');
    click('Strikethrough');
    click('Bulleted list');
    click('Numbered list');
    click('Clear formatting');

    expect(editor.calls).toEqual([
      'undo',
      'redo',
      'bold',
      'italic',
      'underline',
      'strike',
      'bullet',
      'ordered',
      // Clear formatting removes marks only: clearNodes() lifted the text out of its bullet (BLB) and was undone.
      'unsetAllMarks',
    ]);
  });

  it('has no inline-comment button on the edit toolbar (removed 29 Nov 2026; Ctrl+Enter does it)', () => {
    expect(container.querySelector('[data-testid="blip-menu-insert-inline-comment"]')).toBeNull();
    expect(container.querySelector('button[title="Insert inline comment at cursor"]')).toBeNull();
  });

  it('shows Hide as a checkbox with the word only as its tooltip', () => {
    const hideBtn = container.querySelector('[data-testid="blip-menu-collapse-default"]');
    expect(hideBtn).toBeTruthy();
    expect(hideBtn?.getAttribute('title')).toBe('Hide');
    expect(hideBtn?.getAttribute('aria-label')).toBe('Hide');
    expect((hideBtn?.textContent ?? '').trim()).toBe('');
  });

  it('reflects active marks and toggles undo/redo disabled state', () => {
    editor.activeMarks = { bold: true, italic: true, underline: true, strike: true };
    editor.undoEnabled = false;
    editor.redoEnabled = false;

    act(() => editor.emit('selectionUpdate'));

    const boldBtn = container.querySelector('button[title="Bold (Ctrl+B)"]');
    const italicBtn = container.querySelector('button[title="Italic (Ctrl+I)"]');
    const underlineBtn = container.querySelector('button[title="Underline (Ctrl+U)"]');
    const strikeBtn = container.querySelector('button[title="Strikethrough"]');
    const undoBtn = container.querySelector('button[title="Undo (Ctrl+Z)"]');
    const redoBtn = container.querySelector('[data-testid="blip-menu-redo"]');

    expect(boldBtn?.classList.contains('active')).toBe(true);
    expect(italicBtn?.classList.contains('active')).toBe(true);
    expect(underlineBtn?.classList.contains('active')).toBe(true);
    expect(strikeBtn?.classList.contains('active')).toBe(true);
    expect((undoBtn as HTMLButtonElement)?.disabled).toBe(true);
    expect((redoBtn as HTMLButtonElement)?.disabled).toBe(true);
  });

  it('renders read-only controls when not editing', () => {
    act(() => root.unmount());
    container.remove();
    ({ container, root } = renderMenu(
      <BlipMenu
        {...baseProps}
        isEditing={false}
        editor={editor as any}
      />
    ));

    const editBtn = container.querySelector('[data-testid="blip-menu-edit"]');
    const commentsBtn = container.querySelector('[data-testid="blip-menu-comments-hide"]');
    const linkBtn = container.querySelector('[data-testid="blip-menu-get-link"]');

    expect(editBtn).toBeTruthy();
    expect(commentsBtn).toBeTruthy();
    // The legacy read toolbar has no Collapse/Expand buttons (collapsing goes through the [+] marker and Hide).
    expect(container.querySelector('[data-testid="blip-menu-collapse"]')).toBeNull();
    expect(linkBtn).toBeTruthy();

    act(() => editBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(baseProps.onStartEdit).toHaveBeenCalled();

    act(() => commentsBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(baseProps.onHideComments).toHaveBeenCalled();

    act(() => linkBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(baseProps.onGetLink).toHaveBeenCalled();

    // Delete and collapse-default are in the overflow/gear menu
    const gear = container.querySelector('[data-testid="blip-menu-gear-toggle"]');
    expect(gear).toBeTruthy();
    act(() => gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const deleteBtn = container.querySelector('[data-testid="blip-menu-delete"]');
    const collapseDefaultBtn = container.querySelector('[data-testid="blip-menu-collapse-default"]');
    expect(deleteBtn).toBeTruthy();
    expect(collapseDefaultBtn).toBeTruthy();

    act(() => collapseDefaultBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(baseProps.onToggleCollapseByDefault).toHaveBeenCalled();
  });

  it('shows "Show Comments" label when comments hidden', () => {
    act(() => root.unmount());
    container.remove();
    ({ container, root } = renderMenu(
      <BlipMenu
        {...baseProps}
        isEditing={false}
        editor={editor as any}
        areCommentsVisible={false}
      />
    ));

    const commentsBtn = container.querySelector('[data-testid="blip-menu-comments-show"]');
    expect(commentsBtn).toBeTruthy();
    expect((commentsBtn as HTMLButtonElement | null)?.disabled).toBe(false);
  });

  it('surfaces a read-only banner and disables paste-as-reply when comments are read-only', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      canComment: false,
      clipboardAvailable: true,
      onPasteAsReply: vi.fn(),
    };
    ({ container, root } = renderMenu(
      <BlipMenu
        {...baseProps}
        isEditing={false}
        editor={editor as any}
      />
    ));

    const banner = container.querySelector('[data-testid="blip-menu-comments-disabled"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('read-only');

    const hideBtn = container.querySelector('[data-testid="blip-menu-comments-hide"]') as HTMLButtonElement | null;
    const showBtn = container.querySelector('[data-testid="blip-menu-comments-show"]') as HTMLButtonElement | null;
    expect(hideBtn || showBtn).toBeTruthy();

    const gear = container.querySelector('[data-testid="blip-menu-gear-toggle"]');
    expect(gear).toBeTruthy();
    act(() => gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const pasteReply = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Paste as reply'
    ) as HTMLButtonElement | undefined;
    expect(pasteReply).toBeTruthy();
    expect(pasteReply?.disabled).toBe(true);
    expect(pasteReply?.getAttribute('title')).toContain('read-only');
  });

  it('shows API failure notices when selection annotations report an error', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      inlineCommentsNotice: 'Selection annotations are temporarily unavailable',
    } as any;
    ({ container, root } = renderMenu(
      <BlipMenu
        {...baseProps}
        isEditing={false}
        editor={editor as any}
      />
    ));

    const banner = container.querySelector('[data-testid="blip-menu-comments-disabled"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('temporarily unavailable');
  });

  it('renders selection annotation notices while editing', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      inlineCommentsNotice: 'Selection annotations are temporarily unavailable',
    } as any;
    ({ container, root } = renderMenu(
      <BlipMenu
        {...baseProps}
        editor={editor as any}
      />
    ));

    const banner = container.querySelector('[data-testid="blip-menu-comments-disabled"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('temporarily unavailable');
  });

  it('shows highlight palette and applies color', () => {
    const bgBtn = container.querySelector('button[title="Text background color"]');
    expect(bgBtn).toBeTruthy();

    act(() => {
      bgBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const swatches = container.querySelectorAll('.color-choice');
    // the original Rizzoma palette: seven swatches (white clears) in one row
    expect(swatches.length).toBe(7);

    act(() => {
      swatches[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(editor.calls).toContain('highlight:#ffe066');
  });

  it('opens overflow and triggers playback handler', () => {
    const gear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(gear).toBeTruthy();

    act(() => {
      gear!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const items = Array.from(container.querySelectorAll('.list-menu-button button')) as HTMLButtonElement[];
    const playbackBtn = items.find((btn) => btn.textContent === 'Playback');
    expect(playbackBtn).toBeTruthy();

    act(() => {
      playbackBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(baseProps.onShowHistory).toHaveBeenCalled();
  });

  it('invokes the save handler (formerly labelled Send) from overflow', () => {
    const gear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(gear).toBeTruthy();

    act(() => {
      gear!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const sendBtn = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Save'
    ) as HTMLButtonElement | undefined;
    expect(sendBtn).toBeTruthy();

    act(() => {
      sendBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(baseProps.onSend).toHaveBeenCalled();
  });

  it('offers Send to… in overflow and calls its handler', () => {
    const gear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    act(() => { gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const btn = container.querySelector('[data-testid="blip-menu-send-to"]') as HTMLButtonElement | null;
    expect(btn).toBeTruthy();
    expect(btn!.textContent).toBe('Send to…');
    act(() => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(baseProps.onSendTo).toHaveBeenCalled();
  });

  it('exposes copy link and delete actions inside overflow', () => {
    const gear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(gear).toBeTruthy();

    act(() => {
      gear!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const linkBtn = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Copy link'
    ) as HTMLButtonElement | undefined;
    const deleteBtn = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Delete blip'
    ) as HTMLButtonElement | undefined;

    expect(linkBtn).toBeTruthy();
    expect(deleteBtn).toBeTruthy();

    act(() => {
      linkBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(baseProps.onGetLink).toHaveBeenCalled();

    const reopenGear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(reopenGear).toBeTruthy();
    act(() => reopenGear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const deleteAfterReopen = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Delete blip'
    ) as HTMLButtonElement | undefined;
    expect(deleteAfterReopen).toBeTruthy();

    act(() => {
      deleteAfterReopen!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(baseProps.onDelete).toHaveBeenCalled();
  });

  it('fires copy/paste handlers when clipboard payload is available', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      clipboardAvailable: true,
      onCopyComment: vi.fn(),
      onPasteAsReply: vi.fn(),
      onPasteAtCursor: vi.fn(),
    };
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));

    const clickMenuItem = (label: string) => {
      const gear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
      expect(gear).toBeTruthy();
      act(() => gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      const btn = Array.from(container.querySelectorAll('.list-menu-button button')).find(
        (el) => el.textContent === label
      ) as HTMLButtonElement | undefined;
      expect(btn).toBeTruthy();
      act(() => btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    };

    clickMenuItem('Copy comment');
    clickMenuItem('Paste as reply');
    clickMenuItem('Paste at cursor');

    expect(baseProps.onCopyComment).toHaveBeenCalled();
    expect(baseProps.onPasteAsReply).toHaveBeenCalled();
    expect(baseProps.onPasteAtCursor).toHaveBeenCalled();
  });

  it('exposes cursor-position inline comment creation in the mobile edit sheet items', () => {
    const onCreateInlineChild = vi.fn();
    const items = createBlipMenuItems({
      canEdit: true,
      canComment: true,
      isEditing: true,
      areCommentsVisible: true,
      collapseByDefault: false,
      clipboardAvailable: false,
      isUploading: false,
      isSending: false,
      isDeleting: false,
      onFinishEdit: vi.fn(),
      onCreateInlineChild,
    });

    const item = items.find((entry) => 'id' in entry && entry.id === 'insert-inline-comment');
    expect(item && 'label' in item ? item.label : '').toBe('Insert inline comment');
    expect(item && 'disabled' in item ? item.disabled : true).toBe(false);
  });

  it('disables paste actions when clipboard is empty', () => {
    // Re-render with clipboardAvailable: false to simulate empty clipboard
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      clipboardAvailable: false,
    };
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));

    const gear = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(gear).toBeTruthy();
    act(() => gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const pasteAtCursor = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Paste at cursor'
    ) as HTMLButtonElement | undefined;
    const pasteAsReply = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Paste as reply'
    ) as HTMLButtonElement | undefined;

    expect(pasteAtCursor?.disabled).toBe(true);
    expect(pasteAsReply?.disabled).toBe(true);
  });

  it('shows upload progress and disables attachment/image buttons during upload', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      isUploading: true,
      uploadProgress: 42,
    };
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));

    const attachmentBtn = container.querySelector('button[title="Uploading attachment…"]') as HTMLButtonElement | null;
    const imageBtn = container.querySelector('button[title="Uploading image…"]') as HTMLButtonElement | null;
    expect(attachmentBtn?.disabled).toBe(true);
    expect(imageBtn?.disabled).toBe(true);

    const progress = container.querySelector('.menu-upload-progress');
    expect(progress?.textContent).toContain('42%');
  });

  it('disables edit overflow paste-as-reply when inline comments are read-only', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      canComment: false,
      clipboardAvailable: true,
      onPasteAsReply: vi.fn(),
      onPasteAtCursor: vi.fn(),
    };
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));

    const overflowToggle = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(overflowToggle).toBeTruthy();
    act(() => overflowToggle!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const pasteAsReply = Array.from(container.querySelectorAll('.list-menu-button button')).find(
      (btn) => btn.textContent === 'Paste as reply'
    ) as HTMLButtonElement | undefined;
    expect(pasteAsReply).toBeTruthy();
    expect(pasteAsReply?.disabled).toBe(true);
    expect(pasteAsReply?.getAttribute('title')).toContain('read-only');
  });

  it('honors delete button disabled state while deleting', () => {
    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      isEditing: false,
      isDeleting: true,
    };
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));

    // Delete button is in the overflow/gear menu
    const gear = container.querySelector('[data-testid="blip-menu-gear-toggle"]') as HTMLButtonElement | null;
    expect(gear).toBeTruthy();
    act(() => gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const deleteBtn = container.querySelector('[data-testid="blip-menu-delete"]') as HTMLButtonElement | null;
    expect(deleteBtn).toBeTruthy();
    expect(deleteBtn?.disabled).toBe(true);

    act(() => root.unmount());
    container.remove();
    baseProps = {
      ...createBaseProps(),
      isEditing: false,
      isDeleting: false,
    };
    ({ container, root } = renderMenu(<BlipMenu {...baseProps} editor={editor as any} />));

    // Open overflow to find enabled delete button
    const gear2 = container.querySelector('[data-testid="blip-menu-gear-toggle"]') as HTMLButtonElement | null;
    act(() => gear2!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const enabledDelete = container.querySelector('[data-testid="blip-menu-delete"]') as HTMLButtonElement | null;
    expect(enabledDelete).toBeTruthy();
    expect(enabledDelete?.disabled).toBe(false);
    act(() => enabledDelete!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(baseProps.onDelete).toHaveBeenCalled();
  });

  it('toggles collapse state button labels', () => {
    // Collapse-by-default is in the overflow/gear menu
    const overflowToggle = container.querySelector('[data-testid="blip-menu-overflow-toggle"]');
    expect(overflowToggle).toBeTruthy();
    act(() => overflowToggle!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const foldBtn = container.querySelector('[data-testid="blip-menu-collapse-default"]');
    expect(foldBtn).toBeTruthy();
    expect(foldBtn?.getAttribute('title')).toBe('Hide');
    expect(foldBtn?.getAttribute('aria-pressed')).toBe('false');
    act(() => foldBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(baseProps.onToggleCollapseByDefault).toHaveBeenCalled();

    act(() => root.unmount());
    container.remove();
    baseProps = createBaseProps();
    ({ container, root } = renderMenu(
      <BlipMenu
        {...baseProps}
        isEditing={false}
        editor={editor as any}
        collapseByDefault={true}
      />
    ));

    // Open overflow in read mode to find the toggle
    const gear = container.querySelector('[data-testid="blip-menu-gear-toggle"]');
    expect(gear).toBeTruthy();
    act(() => gear!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const expandedTitleBtn = container.querySelector('[data-testid="blip-menu-collapse-default"]');
    expect(expandedTitleBtn).toBeTruthy();
    expect(expandedTitleBtn?.getAttribute('title')).toBe('Hide');
    expect(expandedTitleBtn?.getAttribute('aria-pressed')).toBe('true');
  });
});
