import { useEffect, useEffectEvent, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { decodePath } from './filePaths';
import { readJSON, writeJSON } from './storage';

export const HASH_PREFIX = '#task=';
export const USAGE_HASH = '#usage';
/** `#settings/<page>`; without a page, the one that was open last. */
export const SETTINGS_HASH = '#settings';
/** Every Project's routines: `#routines` (or `#routines=all`); one Project's: `#routines=<project id>`. */
export const ROUTINES_HASH = '#routines';
export const ROUTINES_PREFIX = '#routines=';
export const ALL_ROUTINES = 'all';
/** A new Thread draft for a Project: `#new=<project id>`. */
export const NEW_PREFIX = '#new=';
/** The page that adds a Project, and the one that edits a Project: `#project=<project id>`. */
export const ADD_PROJECT_HASH = '#add-project';
export const PROJECT_PREFIX = '#project=';
/** What stands in the place of a Project's id for the page that adds one. */
export const ADD_PROJECT = 'add';

/** The view last shown in this browser, as its fragment ('' for Home). */
export const LAST_VIEW_KEY = 'uam.lastView';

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

/** The page of Settings the fragment shows, '' where it names none, or null for another view. */
export function hashSettings(path = window.location.hash): string | null {
  const h = path.split('&')[0];
  if (h === SETTINGS_HASH) return '';
  return h.startsWith(`${SETTINGS_HASH}/`) ? decodePath(h.slice(SETTINGS_HASH.length + 1)) : null;
}

/** The routines the fragment shows: a Project id, `all`, or null for another view. */
export function hashRoutines(path = window.location.hash): string | null {
  const h = path.split('&')[0];
  if (h === ROUTINES_HASH) return ALL_ROUTINES;
  return h.startsWith(ROUTINES_PREFIX) ? decodePath(h.slice(ROUTINES_PREFIX.length)) || ALL_ROUTINES : null;
}

/** The Project whose new Thread draft the fragment shows, or null for another view. */
export function hashNewTask(path = window.location.hash): string | null {
  const h = path.split('&')[0];
  return h.startsWith(NEW_PREFIX) ? decodePath(h.slice(NEW_PREFIX.length)) || null : null;
}

/** The Project whose page the fragment shows, `ADD_PROJECT`, or null for another view. */
export function hashProject(path = window.location.hash): string | null {
  const h = path.split('&')[0];
  if (h === ADD_PROJECT_HASH) return ADD_PROJECT;
  return h.startsWith(PROJECT_PREFIX) ? decodePath(h.slice(PROJECT_PREFIX.length)) || null : null;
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
  settingsPage,
  usageOpen,
  routinesFor,
  projectPage,
  newTaskFor,
  select,
  showSettings,
  openUsage,
  showRoutines,
  showProject,
  startTask,
  setAgentView,
}: {
  /** Set by a move between views; named as a ref inside, which is what lets the lint rules allow writing it. */
  pushView: RefObject<boolean>;
  selectedId: string | null;
  shownAgent: string | null;
  /** The page of Settings on screen, '' for the list of them on a phone; null while another view shows. */
  settingsPage: string | null;
  usageOpen?: boolean;
  routinesFor: string | null;
  /** The Project whose page is open, or `ADD_PROJECT`. */
  projectPage: string | null;
  /** The Project of the new Thread draft on screen. */
  newTaskFor: string | null;
  select: (id: string | null) => void;
  showSettings: (page: string) => void;
  openUsage?: () => void;
  showRoutines: (projectId: string) => void;
  showProject: (page: string) => void;
  startTask: (projectId: string) => void;
  setAgentView: Dispatch<SetStateAction<{ task: string; agent: string } | null>>;
}) {
  // Keep the view in the URL fragment so a reload lands on it: `#settings/…`, `#routines…`, `#project=…`, `#new=…`, else the selected task.
  let viewHash = '';
  if (settingsPage !== null)
    viewHash = settingsPage ? `${SETTINGS_HASH}/${encodeURIComponent(settingsPage)}` : SETTINGS_HASH;
  else if (usageOpen) viewHash = USAGE_HASH;
  else if (routinesFor)
    viewHash = routinesFor === ALL_ROUTINES ? ROUTINES_HASH : `${ROUTINES_PREFIX}${encodeURIComponent(routinesFor)}`;
  else if (projectPage)
    viewHash = projectPage === ADD_PROJECT ? ADD_PROJECT_HASH : `${PROJECT_PREFIX}${encodeURIComponent(projectPage)}`;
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
    if (writtenHash.current === viewHash) return;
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
  // `force`: a click on the view already shown still runs its navigation (it closes the drawer).
  const followHash = useEffectEvent((h: string, force = false) => {
    if (!force && h === viewHash) return;
    const settings = hashSettings(h);
    const routines = hashRoutines(h);
    const project = hashProject(h);
    const draft = hashNewTask(h);
    if (settings !== null) showSettings(settings);
    else if (h === USAGE_HASH) openUsage?.();
    else if (routines) showRoutines(routines);
    else if (project) showProject(project);
    else if (draft) startTask(draft);
    else {
      // Back from a subagent to its Thread (or Forward again) keeps the Thread selected.
      const id = hashSelection(h);
      if (id !== selectedId || settingsPage !== null || usageOpen || routinesFor || projectPage || newTaskFor)
        select(id);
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
