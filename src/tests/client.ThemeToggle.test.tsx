import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ThemeToggle, THEME_STORAGE_KEY } from '../client/components/ThemeToggle';

describe('client: ThemeToggle (sun/moon, SDS 17 Dec 2026)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    document.documentElement.setAttribute('data-theme', 'light');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.documentElement.removeAttribute('data-theme');
  });

  const button = () => container.querySelector<HTMLButtonElement>('[data-testid="theme-toggle"]')!;

  it('is a labelled icon button that offers the mode a click switches to', () => {
    act(() => root.render(<ThemeToggle />));
    const b = button();
    expect(b.tagName).toBe('BUTTON');
    expect(b.getAttribute('type')).toBe('button');
    expect(b.getAttribute('aria-label')).toBe('Switch to dark mode');
    expect(b.title).toBe('Switch to dark mode');
    expect(b.textContent).toBe(''); // icon only, no text label
    expect(b.querySelector('.ico-moon')).not.toBeNull();
    expect(b.querySelector('.ico-sun')).not.toBeNull();
  });

  it('switches the page theme, remembers it, and switches back', () => {
    act(() => root.render(<ThemeToggle />));
    act(() => button().click());
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(button().getAttribute('aria-label')).toBe('Switch to light mode');

    act(() => button().click());
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(button().getAttribute('aria-label')).toBe('Switch to dark mode');
  });

  it('starts from the theme the page already has (set before first paint)', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    act(() => root.render(<ThemeToggle />));
    expect(button().getAttribute('aria-label')).toBe('Switch to light mode');
  });

  it('follows a choice made in another tab', () => {
    act(() => root.render(<ThemeToggle />));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(button().getAttribute('aria-label')).toBe('Switch to light mode');
  });
});
