import { useEffect, useEffectEvent, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { decodePath } from './filePaths';
import { readJSON, writeJSON } from './storage';
import type { OpenPage } from './useViewState';

const HASH_PREFIX = '#task=';
export const USAGE_HASH = '#usage';
/** `#settings/<page>`; without a page, the one that was open last. */
const SETTINGS_HASH = '#settings';
/** Every Project's routines: `#routines` (or `#routines=all`); one Project's: `#routines=<project id>`. */
const ROUTINES_HASH = '#routines';
const ROUTINES_PREFIX = '#routines=';
export const ALL_ROUTINES = 'all';
/** A new Thread draft for a Project: `#new=<project id>`. */
const NEW_PREFIX = '#new=';
/** The page that adds a Project, and the one that edits a Project: `#project=<project id>`. */
const ADD_PROJECT_HASH = '#add-project';
const PROJECT_PREFIX = '#project=';
/** What stands in the place of a Project's id for the page that adds one. */
export const ADD_PROJECT = 'add';

/** The view last shown in this browser, as its fragment ('' for Home). */
const LAST_VIEW_KEY = 'uam.lastView';

/**
 * Puts the last view's fragment in the URL when the URL names no view, so opening UAM at its start address (the
 * installed app, a bookmark, a new tab) comes back to the Thread or page left open. Runs before anything reads the
 * fragment; a URL that names a view keeps it.
 */
export function restoreLastView() {
  if (window.location.hash) return;
  const last = readJSON<unknown>(LAST_VIEW_KEY, '');
  if (typeof last !== 'string' || !last.startsWith('#')) return;
  history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}${last}`);
}

/** The page the fragment shows, or null for another view. */
export function hashPage(path = window.location.hash): OpenPage | null {
  if (path === USAGE_HASH) return { kind: 'usage' };
  const h = path.split('&')[0];
  const after = (start: string) => (h.startsWith(start) ? decodePath(h.slice(start.length)) : null);
  const settings = h === SETTINGS_HASH ? '' : after(`${SETTINGS_HASH}/`);
  if (settings !== null) return { kind: 'settings', at: { page: settings } };
  const routines = h === ROUTINES_HASH ? ALL_ROUTINES : after(ROUTINES_PREFIX);
  if (routines !== null) return { kind: 'routines', project: routines || ALL_ROUTINES, request: 0 };
  const project = h === ADD_PROJECT_HASH ? ADD_PROJECT : after(PROJECT_PREFIX);
  return project ? { kind: 'project', project } : null;
}

/** The fragment of a page: what `hashPage` reads. */
function pageHash(page: OpenPage): string {
  switch (page.kind) {
    case 'settings':
      return page.at.page ? `${SETTINGS_HASH}/${encodeURIComponent(page.at.page)}` : SETTINGS_HASH;
    case 'usage':
      return USAGE_HASH;
    case 'routines':
      return page.project === ALL_ROUTINES ? ROUTINES_HASH : `${ROUTINES_PREFIX}${encodeURIComponent(page.project)}`;
    case 'project':
      return page.project === ADD_PROJECT ? ADD_PROJECT_HASH : `${PROJECT_PREFIX}${encodeURIComponent(page.project)}`;
  }
}

/** The Project whose new Thread draft the fragment shows, or null for another view. */
export function hashNewTask(path = window.location.hash): string | null {
  const h = path.split('&')[0];
  return h.startsWith(NEW_PREFIX) ? decodePath(h.slice(NEW_PREFIX.length)) || null : null;
}

export function hashSelection(path = window.location.hash): string | null {
  const h = path.split('&')[0];
  return h.startsWith(HASH_PREFIX) ? new URLSearchParams(h.slice(1)).get('task') || null : null;
}

/** A subagent open in its Thread's Conversation pane: `#task=<id>&agent=<agent id>`. */
export function hashAgent(path = window.location.hash): { task: string; agent: string } | null {
  const task = hashSelection(path);
  const agent = new URLSearchParams(path.replace(/^#/, '')).get('agent');
  return task && agent ? { task, agent } : null;
}

/**
 * The view and the URL fragment, kept in step both ways: the view on screen is written to the fragment (a move
 * between views adds a history entry, flagged in `pushView`), and a fragment the user navigates to shows its view.
 */
export function useHashRoute({
  pushView: pushViewRef,
  selectedId,
  shownAgent,
  page,
  newTaskFor,
  select,
  showPage,
  startTask,
  setAgentView,
}: {
  /** Set by a move between views; named as a ref inside, which is what lets the lint rules allow writing it. */
  pushView: RefObject<boolean>;
  selectedId: string | null;
  shownAgent: string | null;
  page: OpenPage | null;
  /** The Project of the new Thread draft on screen. */
  newTaskFor: string | null;
  select: (id: string | null) => void;
  showPage: (page: OpenPage) => void;
  startTask: (projectId: string) => void;
  setAgentView: Dispatch<SetStateAction<{ task: string; agent: string } | null>>;
}) {
  // Keep the view in the URL fragment so a reload lands on it: `#settings/…`, `#routines…`, `#project=…`, `#new=…`, else the selected task.
  let viewHash = '';
  if (page) viewHash = pageHash(page);
  else if (newTaskFor) viewHash = `${NEW_PREFIX}${encodeURIComponent(newTaskFor)}`;
  else if (selectedId)
    viewHash = `${HASH_PREFIX}${encodeURIComponent(selectedId)}${shownAgent ? `&agent=${encodeURIComponent(shownAgent)}` : ''}`;
  // Written when the view changes, never over a fragment the user just navigated to (its event may come
  // after another render). Checked after every render, so the flag a navigation set is spent on the render that shows it:
  // an earlier render's effect that lands after the click (a blur the press caused) leaves it alone.
  const writtenHash = useRef<string | null>(null);
  // The fragment the first view was read from. One that came before the listeners below were there is followed, not
  // written over: a link opened while the page still starts.
  const [startHash] = useState(() => window.location.hash);
  useEffect(() => {
    // `#settings` alone is completed, also when the page that it opens is the one that was written last.
    const bare = window.location.hash === SETTINGS_HASH && viewHash.startsWith(SETTINGS_HASH);
    if (writtenHash.current === viewHash && !bare) return;
    if (writtenHash.current === null && window.location.hash !== startHash) {
      writtenHash.current = viewHash;
      return;
    }
    const push = pushViewRef.current;
    pushViewRef.current = false;
    writtenHash.current = viewHash;
    writeJSON(LAST_VIEW_KEY, viewHash);
    if (window.location.hash === viewHash) return;
    const url = `${window.location.pathname}${window.location.search}${viewHash}`;
    if (push) history.pushState(null, '', url);
    else history.replaceState(null, '', url);
  });
  // Every tab writes the same last view: a tab that takes focus makes its view the last one again.
  const rememberView = useEffectEvent(() => writeJSON(LAST_VIEW_KEY, viewHash));
  useEffect(() => {
    const onFocus = () => rememberView();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  // A fragment the user navigates to (Back/Forward, a pasted or edited URL) shows its view; the writes
  // above fire neither event. Traversing history fires both, so a fragment already on screen is skipped.
  const followHash = useEffectEvent((h: string) => {
    if (h === viewHash) return;
    const next = hashPage(h);
    const draft = hashNewTask(h);
    if (next) showPage(next);
    else if (draft) startTask(draft);
    else {
      // Back from a subagent to its Thread (or Forward again) keeps the Thread selected.
      const id = hashSelection(h);
      if (id !== selectedId || page || newTaskFor) select(id);
      setAgentView(hashAgent(h));
    }
    // The entry is already in history.
    pushViewRef.current = false;
  });
  useEffect(() => {
    const onHash = () => followHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    if (window.location.hash !== startHash) onHash();
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, [startHash]);
}
