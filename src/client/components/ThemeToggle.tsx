import { useCallback, useEffect, useState } from 'react';

export type ThemeName = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'rizzoma-theme';

/** The theme on the page now. public/theme-init.js sets it before the first paint. */
export function currentTheme(): ThemeName {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

/** Puts a theme on the page and, when asked, remembers it for the next visit. */
export function applyTheme(theme: ThemeName, remember: boolean): void {
  document.documentElement.setAttribute('data-theme', theme);
  if (!remember) return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // storage blocked (private mode): the choice lasts for this page only
  }
}

/**
 * The round sun/moon button (house standard RUBASE_WEB_STANDARD H6): the icon shows the mode a click
 * switches TO (moon in light mode, sun in dark mode), no text label, keyboard focusable. Sits in the
 * topic toolbar, immediately left of the topic gear.
 */
export function ThemeToggle({ className = '' }: { className?: string }) {
  const [theme, setTheme] = useState<ThemeName>(() => currentTheme());

  // Keep in step when another tab changes the stored choice.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== THEME_STORAGE_KEY || (e.newValue !== 'dark' && e.newValue !== 'light')) return;
      applyTheme(e.newValue, false);
      setTheme(e.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggle = useCallback(() => {
    const next: ThemeName = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
    setTheme(next);
  }, []);

  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <button
      type="button"
      className={`collab-btn theme-toggle-btn ${className}`.trim()}
      data-testid="theme-toggle"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <svg className="ico-moon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" fill="currentColor" />
      </svg>
      <svg className="ico-sun" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="4.2" fill="currentColor" />
        <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M5.3 18.7L7 17M17 7l1.7-1.7" />
        </g>
      </svg>
    </button>
  );
}
