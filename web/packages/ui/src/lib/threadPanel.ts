// What a Thread has at its right: a panel with four tabs, which are always there. Files and Terminal keep what was opened
// in them under the name at their top: some files and pages, some outputs.
import { createContext } from 'react';
import { outputKey, type CommandOutput } from './commandOutput';
import { keptMap } from './kept';
import type { PreviewTarget } from './previewContext';

/** Where the reader left a part of the panel. It writes it while it shows; it is there again also when another Thread was on screen. */
export interface PanelPlace {
  top: number;
  /** The place comes from an earlier visit of the Thread: nothing scrolls away from it until the reader does. */
  held?: boolean;
  /** The name of a view that keeps its own place, for example the lines of a file. */
  name?: string;
  /** Changes: the ask of a turn that it followed, which is followed once. */
  turn?: number;
}

/** The place of the part around it; none outside the panel. */
export const PlaceContext = createContext<PanelPlace | null>(null);

/** Writes down where the reader is. */
export function markPlace(place: PanelPlace | null, at: Partial<PanelPlace>) {
  if (place) Object.assign(place, at);
}

let names = 0;
/** The name of this place for a view that keeps the place itself. One that comes back has the same one. */
export const placeName = (place: PanelPlace): string => (place.name ??= `place ${++names}`);

export const PANEL_TABS = ['work', 'changes', 'files', 'terminal'] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

/** A folder is no open file: the list of the files shows it. */
export type FileTarget = Exclude<PreviewTarget, { folder: string }>;

/** A file or a published page that is open in Files. */
export interface OpenFile {
  key: string;
  place: PanelPlace;
  target: FileTarget;
  opener: HTMLElement | null;
}
/** The output of a command that is open in Terminal. */
export interface OpenOutput {
  key: string;
  place: PanelPlace;
  output: CommandOutput;
}

/** What is open in one tab, of which one shows. */
export interface Opened<Doc extends { key: string }> {
  /** Their order does not change: a page that moves in the document would load again. */
  docs: Doc[];
  /** None at the start of the tab: the list of the files, or the owner's own terminal. */
  shown: string | null;
  /** The key of each, the one looked at last at the end. */
  seen: string[];
}

export interface ThreadPanel {
  /** The tab in front; none while the panel is closed. */
  front: PanelTab | null;
  /** The tabs that were in front since the panel opened, the last one at the end. They stay drawn behind the one in front, and a closed panel until it is out of view. */
  drawn: PanelTab[];
  changes: PanelPlace;
  files: Opened<OpenFile>;
  /** The folder that the list of the files shows, "" for the first one, and the place in it. */
  folder: { dir: string; place: PanelPlace };
  outputs: Opened<OpenOutput>;
  /** What takes the focus: a panel that opens, or the tab that comes to the front. */
  focus?: 'panel' | 'tab';
}

const NOTHING = { docs: [], shown: null, seen: [] };
export const newPanel = (): ThreadPanel => ({
  front: null,
  drawn: [],
  changes: { top: 0 },
  files: NOTHING,
  folder: { dir: '', place: { top: 0 } },
  outputs: NOTHING,
});

/** So many stay open in one tab. One more takes the place of the one not looked at for the longest time. */
export const MAX_OPEN = 5;

const last = (list: readonly string[], key: string) => [...list.filter((k) => k !== key), key];

/** Brings a tab to the front. */
export const showTab = (p: ThreadPanel, tab: PanelTab, focus?: ThreadPanel['focus']): ThreadPanel => ({
  ...p,
  front: tab,
  drawn: last(p.drawn, tab) as PanelTab[],
  focus,
});

/** The tab before Work, which its button brings back; none was in front since the panel opened. */
export const beforeWork = (p: ThreadPanel): PanelTab | undefined => p.drawn.filter((tab) => tab !== 'work').at(-1);

export const closePanel = (p: ThreadPanel): ThreadPanel => (p.front === null ? p : { ...p, front: null });

const held = (place: PanelPlace): PanelPlace => ({ ...place, held: place.top > 0 });
/** What is drawn again later, each part held at the place where the reader left it. */
const holdPlaces = (p: ThreadPanel): ThreadPanel => ({
  ...p,
  changes: held(p.changes),
  files: { ...p.files, docs: p.files.docs.map((file) => ({ ...file, place: held(file.place) })) },
  outputs: { ...p.outputs, docs: p.outputs.docs.map((doc) => ({ ...doc, place: held(doc.place) })) },
});

/** A closed panel is out of view. What was open is there again when its tab is. */
export const leavePanel = (p: ThreadPanel): ThreadPanel =>
  p.front === null && p.drawn.length ? { ...holdPlaces(p), drawn: [] } : p;

/** Shows one of what is open in a tab, or (null) the start of the tab. */
export function showOpened<Doc extends { key: string }>(opened: Opened<Doc>, key: string | null): Opened<Doc> {
  if (key === null) return { ...opened, shown: null };
  return opened.docs.some((doc) => doc.key === key)
    ? { ...opened, shown: key, seen: last(opened.seen, key) }
    : { ...opened, shown: null };
}

function add<Doc extends { key: string }>(
  opened: Opened<Doc>,
  doc: Doc,
  again: (was: Doc, now: Doc) => Doc,
): Opened<Doc> {
  const { docs, seen } = opened;
  let next: Doc[];
  if (docs.some(({ key }) => key === doc.key)) next = docs.map((was) => (was.key === doc.key ? again(was, doc) : was));
  else if (docs.length < MAX_OPEN) next = [...docs, doc];
  else next = docs.map((was) => (was.key === seen[0] ? doc : was));
  const kept = next.length === docs.length && !docs.some(({ key }) => key === doc.key) ? seen.slice(1) : seen;
  return { docs: next, shown: doc.key, seen: last(kept, doc.key) };
}

/** Takes one away; the start of its tab shows then, if it was the one that showed. */
export const drop = <Doc extends { key: string }>(opened: Opened<Doc>, key: string): Opened<Doc> => ({
  docs: opened.docs.filter((doc) => doc.key !== key),
  shown: opened.shown === key ? null : opened.shown,
  seen: opened.seen.filter((k) => k !== key),
});

/** What an open file becomes as it opens again: it stays as it is, unless that names a line or another version of the page. */
function fileAgain(was: OpenFile, now: OpenFile): OpenFile {
  const { opener } = now;
  const { url, hash, published, fromChanges } = now.target;
  if (published?.version !== was.target.published?.version) return now;
  // The file goes to the line from where the reader is: its place is new, so that it goes there again too.
  if (hash || url?.includes('#')) return { ...now, place: { ...was.place, held: false } };
  // The way back leads to where it was opened now.
  const target = fromChanges === was.target.fromChanges ? was.target : { ...was.target, fromChanges };
  return { ...was, opener, target };
}

/** Shows a folder in the list of the files, in front. */
export const openFolder = (p: ThreadPanel, dir: string): ThreadPanel =>
  showTab(
    {
      ...p,
      files: showOpened(p.files, null),
      folder: dir === p.folder.dir ? p.folder : { dir, place: { top: 0 } },
    },
    'files',
    'panel',
  );

/** Opens a file in Files, in front. One that is open already shows again. */
export const openFile = (p: ThreadPanel, file: Omit<OpenFile, 'key' | 'place'>): ThreadPanel =>
  showTab(
    { ...p, files: add(p.files, { ...file, key: fileKey(file.target), place: { top: 0 } }, fileAgain) },
    'files',
    'panel',
  );

/** Opens an output in Terminal, in front. A new run of the same command takes the place of the one before it. */
export const openOutput = (p: ThreadPanel, output: CommandOutput): ThreadPanel =>
  showTab(
    {
      ...p,
      outputs: add(p.outputs, { key: outputKey(output), output, place: { top: 0 } }, (was, now) =>
        was.output.id === now.output.id ? was : now,
      ),
    },
    'terminal',
    'panel',
  );

/** What each of the 32 Threads shown last has at its right, for this browser tab: it is there again when the Thread is. */
export const rememberedPanels = keptMap<ThreadPanel>(32);

/** Keeps it, without the elements of the page that opened the files. */
export function rememberPanel(sessionId: string, p: ThreadPanel) {
  const files = p.files.docs.some((file) => file.opener)
    ? { ...p.files, docs: p.files.docs.map((file) => ({ ...file, opener: null })) }
    : p.files;
  rememberedPanels.set(sessionId, { ...p, files });
}

/** The panel of a Thread that comes back, each part held at the place where the reader left it. */
export function recallPanel(sessionId: string, open: boolean): ThreadPanel {
  const was = holdPlaces(rememberedPanels.get(sessionId) ?? newPanel());
  return {
    ...was,
    // Only the tab in front is drawn, and none where the panel would cover the Thread.
    front: open ? was.front : null,
    drawn: open && was.front ? [was.front] : [],
    focus: undefined,
  };
}

/** A file's key: the file, whatever line of it a link names. The versions of a published page are one. */
export function fileKey(target: FileTarget): string {
  if (target.published) return `page:${target.published.artifact}`;
  return `file:${target.path ?? target.tempPath ?? target.url?.replace(/#.*$/, '')}`;
}
