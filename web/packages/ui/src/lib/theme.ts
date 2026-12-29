// The Theme setting, kept per browser (`uam.theme`): Light, Dark, or Match system (the default),
// which follows the OS colour scheme as it changes. The page's scheme is `data-theme="light|dark"`
// on <html>, and `data-nd-scheme` for Nodaic, whose look gives the colours. src/theme.ts sets them before the
// first paint with the same rule, so a dark page never flashes light; this module keeps them current.

import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark' | 'system';
export type Scheme = 'light' | 'dark';

export const THEME_KEY = 'uam.theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** A stored value as a setting: anything but "light" or "dark" (nothing stored, or garbage) matches the system. */
export function parseTheme(raw: string | null): Theme {
  return raw === 'light' || raw === 'dark' ? raw : 'system';
}

/** The scheme a setting shows: Match system takes the OS's. */
export function resolveTheme(theme: Theme, systemDark: boolean): Scheme {
  if (theme === 'system') return systemDark ? 'dark' : 'light';
  return theme;
}

export function loadTheme(): Theme {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

/** The look of Nodaic (`uam.look`, per browser): Paper, or Transit, whose styles load when it is chosen. */
export type Look = 'paper' | 'transit';

export const LOOK_KEY = 'uam.look';

export function parseLook(raw: string | null): Look {
  return raw === 'transit' ? raw : 'paper';
}

export function loadLook(): Look {
  try {
    return parseLook(localStorage.getItem(LOOK_KEY));
  } catch {
    return 'paper';
  }
}

const listeners = new Set<() => void>();

/** The scheme on screen. */
export function currentScheme(): Scheme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** The look on screen. */
export function currentLook(): Look {
  return parseLook(document.documentElement.dataset.ndLook ?? null);
}

/** The scheme and the look on screen in one text: what is drawn with token values changes with both. */
export function currentPalette(): string {
  return typeof document === 'undefined' ? '' : `${currentScheme()} ${currentLook()}`;
}

/** Calls `listener` whenever the scheme or the look on screen changes; returns the unsubscribe. */
export function subscribeScheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The scheme on screen, for a view that takes only light or dark. */
export function useScheme(): Scheme {
  return useSyncExternalStore(subscribeScheme, currentScheme, currentScheme);
}

/** The scheme and the look on screen, for views that draw with token values (charts, diagrams, pages in a frame). */
export function usePalette(): string {
  return useSyncExternalStore(subscribeScheme, currentPalette, currentPalette);
}

/** Changes what the page shows and tells those that draw with it. */
export function show(set: (page: DOMStringMap) => void): void {
  const root = document.documentElement;
  const before = currentPalette();
  set(root.dataset);
  // The browser chrome (Android's address bar, an installed app's title bar) takes the canvas.
  const canvas = getComputedStyle(root).getPropertyValue('--color-canvas').trim();
  if (canvas) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
  if (currentPalette() !== before) for (const listener of listeners) listener();
}

export function applyTheme(theme: Theme): void {
  const scheme = resolveTheme(theme, matchMedia(DARK_QUERY).matches);
  show((page) => {
    page.theme = page.ndScheme = scheme;
  });
}

export function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a full quota: the page still follows the choice until it reloads.
  }
}

/** Stores the choice and applies it at once; storage that refuses still changes this page. */
export function saveTheme(theme: Theme): void {
  store(THEME_KEY, theme);
  applyTheme(theme);
}

/** Applies the stored setting and follows OS scheme changes while it is Match system; returns the stop. */
export function startTheme(): () => void {
  applyTheme(loadTheme());
  const query = matchMedia(DARK_QUERY);
  const follow = () => applyTheme(loadTheme());
  query.addEventListener('change', follow);
  return () => query.removeEventListener('change', follow);
}
