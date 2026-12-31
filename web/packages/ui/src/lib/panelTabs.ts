import { createContext } from 'react';
import type { CommandOutput } from '../components/CommandOutput';
import { keptMap } from './kept';
import type { PreviewTarget } from './previewContext';

/** Where the reader left a panel. The panel writes it while it shows; its tab keeps it, also while another Thread shows. */
export interface PanelPlace {
  top: number;
  /** The place comes from an earlier visit of the Thread: nothing scrolls away from it until the reader does. */
  held?: boolean;
  /** The name of a view that keeps its own place, for example the lines of a file. */
  name?: string;
  /** Changes: the file it had open. */
  file?: string;
  /** Changes: the ask of a turn that it followed, which is followed once. */
  turn?: number;
}

/** The place of the panel around it; none outside a tab. */
export const PlaceContext = createContext<PanelPlace | null>(null);

/** Writes down where the reader is. */
export function markPlace(place: PanelPlace | null, at: Partial<PanelPlace>) {
  if (place) Object.assign(place, at);
}

let names = 0;
/** The name of this place for a view that keeps the place itself. A tab that comes back has the same one. */
export const placeName = (place: PanelPlace): string => (place.name ??= `place ${++names}`);

/** One thing open at the right of a Thread. */
export type PanelTab = { key: string; place: PanelPlace } & (
  | { kind: 'changes' | 'pages' }
  | { kind: 'output'; output: CommandOutput }
  | { kind: 'file'; target: PreviewTarget; opener: HTMLElement | null }
);

/** What is open at the right of a Thread: its tabs, and the one that shows. */
export interface PanelTabs {
  tabs: PanelTab[];
  /** None once the panel closes, when the one that showed last leaves with its tabs, or while Work is in front. */
  active: string | null;
  /** The tab of the work column is in front of them. What opens next goes in front of it. */
  aside?: boolean;
  /** Every tab's key, the one looked at last at the end. */
  seen: string[];
  /** What takes the focus: a panel that opens, or the tab of one that comes to the front. */
  focus?: 'panel' | 'tab';
}

export const NO_PANELS: PanelTabs = { tabs: [], active: null, seen: [] };
/** The key of the work column's tab. It is not one of `tabs`: it takes no place of theirs, and nothing closes it. */
export const WORK = 'work';
/** A sixth takes the place of the one not looked at for the longest time. */
export const MAX_TABS = 5;

const front = (p: PanelTabs, key: string, focus?: 'panel' | 'tab'): PanelTabs => ({
  ...p,
  active: key,
  aside: false,
  seen: [...p.seen.filter((k) => k !== key), key],
  focus,
});

/** What an open tab becomes as `next`, the same thing, opens again: it stays as it is, unless that names a line, another folder, another version of the page or a new run. */
function again(was: PanelTab, next: PanelTab): PanelTab {
  if (was.kind === 'output' && next.kind === 'output') return was.output.id === next.output.id ? was : next;
  if (was.kind !== 'file' || next.kind !== 'file') return was;
  const { folder, url, hash, published } = next.target;
  if (folder !== was.target.folder || published?.version !== was.target.published?.version)
    return { ...next, opener: was.opener };
  // The file goes to the line from where the reader is: its place is new, so that it goes there again too.
  if (hash || url?.includes('#')) return { ...next, opener: was.opener, place: { ...was.place, held: false } };
  return was;
}

/** Opens `tab` in front. One that is open already comes to the front. */
export function openTab(state: PanelTabs, tab: PanelTab): PanelTabs {
  const p = state.active === null && !state.aside ? NO_PANELS : state;
  if (p.tabs.some((t) => t.key === tab.key))
    return front({ ...p, tabs: p.tabs.map((t) => (t.key === tab.key ? again(t, tab) : t)) }, tab.key, 'panel');
  if (p.tabs.length < MAX_TABS) return front({ ...p, tabs: [...p.tabs, tab] }, tab.key, 'panel');
  const [oldest, ...seen] = p.seen;
  return front({ ...p, tabs: p.tabs.map((t) => (t.key === oldest ? tab : t)), seen }, tab.key, 'panel');
}

export function showTab(p: PanelTabs, key: string): PanelTabs {
  if (isClosed(p)) return p;
  return key === WORK ? { ...setAside(p), focus: 'tab' } : front(p, key, 'tab');
}

/** Brings Work to the front; the focus stays where it is. */
export const setAside = (p: PanelTabs): PanelTabs =>
  p.active === null ? p : { ...p, active: null, aside: true, focus: undefined };

/** The tabs again, as they were; the focus stays on what brought them back. */
export const bringBack = (p: PanelTabs): PanelTabs => (p.aside ? front(p, p.seen.at(-1)!) : p);

/** Closes one: its neighbour takes the front from it, and Work stays there. The last one closes the panel. */
export function closeTab(p: PanelTabs, key: string): PanelTabs {
  const at = p.tabs.findIndex((t) => t.key === key);
  if (at < 0 || (p.active === null && !p.aside)) return p;
  if (p.tabs.length === 1) return p.aside ? NO_PANELS : closeTabs(p);
  const tabs = p.tabs.filter((t) => t.key !== key);
  const seen = p.seen.filter((k) => k !== key);
  if (p.aside) return { ...p, tabs, seen, focus: 'tab' };
  return front(
    { tabs, active: p.active, seen },
    p.active && p.active !== key ? p.active : (tabs[at] ?? tabs[at - 1]).key,
    'tab',
  );
}

/** Closes them all. Behind Work none of them has an exit to run. */
export const closeTabs = (p: PanelTabs): PanelTabs =>
  p.aside ? NO_PANELS : p.active === null ? p : { ...p, active: null };

/** Whether nothing is open; its tabs stay until the panel's exit has run. */
export const isClosed = (p: PanelTabs): boolean => p.active === null && !p.aside;

/** What each of the 32 Threads shown last has open at its right, for this browser tab: it is there again when the Thread is. */
export const rememberedTabs = keptMap<PanelTabs>(32);

/** Keeps them, without the elements of the page that opened them. */
export function rememberTabs(sessionId: string, p: PanelTabs) {
  if (isClosed(p)) rememberedTabs.delete(sessionId);
  else
    rememberedTabs.set(sessionId, {
      ...p,
      tabs: p.tabs.map((t) => (t.kind === 'file' ? { ...t, opener: null } : t)),
    });
}

/** What a narrow window shows of them: the one in front, as a sheet. It has no tabs; the others stay for a wide one. */
export const onlyFront = (p: PanelTabs): PanelTabs =>
  p.active === null ? NO_PANELS : { ...p, tabs: p.tabs.filter((t) => t.key === p.active), seen: [p.active] };

/** A narrow window closed the sheet it showed last, `closed`: that tab goes, and no other. */
export function forgetTab(sessionId: string, closed: PanelTabs) {
  const was = rememberedTabs.get(sessionId);
  const key = closed.seen.at(-1);
  if (was && key !== undefined) rememberTabs(sessionId, closeTab(was, key));
}

/** What a window that grows wide shows: the tabs it had before it was narrow, with what shows now in front. */
export function joinTabs(now: PanelTabs, was: PanelTabs): PanelTabs {
  const { tabs, active, focus } = onlyFront(now);
  if (active === null) return was;
  const behind = was.seen.filter((key) => key !== active).slice(1 - MAX_TABS);
  const kept = was.tabs.filter((t) => t.key === active || behind.includes(t.key));
  return {
    tabs: kept.some((t) => t.key === active) ? kept.map((t) => (t.key === active ? tabs[0] : t)) : [...kept, ...tabs],
    active,
    seen: [...behind, active],
    focus,
  };
}

/** The tabs of a Thread that comes back, each held at the place where the reader left it. */
export function recallTabs(sessionId: string): PanelTabs {
  const was = rememberedTabs.get(sessionId) ?? NO_PANELS;
  return {
    ...was,
    tabs: was.tabs.map((t) => ({ ...t, place: { ...t.place, held: t.place.top > 0 } })),
    focus: undefined,
  };
}

/** A file's key: the file, whatever line of it a link names. The folders share one tab, which browses them, as the versions of a published page do. */
export function fileKey(target: PreviewTarget): string {
  if (target.folder !== undefined) return 'files';
  if (target.published) return `page:${target.published.artifact}`;
  return `file:${target.path ?? target.tempPath ?? target.url?.replace(/#.*$/, '')}`;
}
