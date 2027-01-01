// A composer draft kept per Task in localStorage (`uam.draft.<id>`), so switching Tasks or
// reloading keeps what was typed; a new Task's, which has no id until its first Send, by its
// place: the first of a Project (`uam.draft.new.<projectId>`) and the ones beside it
// (`uam.new.<projectId>/2`, which an older page does not sweep away). Rules, the storage calls, the Tasks deleted while this
// page is open and the messages on their way.

import type { Model, PromptSettings, SessionSummary, SpecKitChoice, TaskSettings } from '../api';
import type { Kind } from './attachments';

export const DRAFT_PREFIX = 'uam.draft.';
const NEW_PREFIX = `${DRAFT_PREFIX}new.`;
const MORE_PREFIX = 'uam.new.';
/** What was chosen for a new Thread of a Project (lib/startChoices.ts). */
export const START_PREFIX = 'uam.start.';

export const draftKey = (taskId: string): string => `${DRAFT_PREFIX}${taskId}`;
/** `place`: the Project's id for its first draft, then `<project id>/2` and so on. */
export const newTaskKey = (place: string): string => `${place.includes('/') ? MORE_PREFIX : NEW_PREFIX}${place}`;
/** The place of a new Thread's draft by its key; none for the draft of a Thread. */
const placeOf = (key: string): string | undefined => {
  const prefix = [NEW_PREFIX, MORE_PREFIX].find((one) => key.startsWith(one));
  return prefix && key.slice(prefix.length);
};
export const projectOfDraft = (place: string): string => place.split('/')[0];

// A composer still open on a deleted Task, or on a new one of a removed Project, writes its draft
// as it closes; that write must not bring the draft back.
const forgotten = new Set<string>();
export function forgetDraft(key: string): void {
  forgotten.add(key);
  unstored.delete(key);
}
export const draftForgotten = (key: string): boolean => forgotten.has(key);

/** A finished upload: its stored id is enough to send it again after a reload. */
export interface DraftAttachment {
  id: string;
  name: string;
  size: number;
  kind: Kind;
}

/** A file that is not stored: the page had it alone, so after a reload only this tells of it (lib/draftFiles.ts). */
type NotStored = Omit<DraftAttachment, 'id'>;

export interface Draft {
  text: string;
  files: string[];
  attachments: DraftAttachment[];
  notStored?: NotStored[];
  settings?: PromptSettings;
  /** The message is to be built with Spec Kit. */
  specKit?: SpecKitChoice;
  /** The message was sent under this request ID, and may have arrived: unchanged, it goes under the same one. */
  sentAs?: string;
  /** What went with its text then (`sentWith`); absent in a draft of an older version. */
  sentWith?: string;
}

/** A message that was sent and may have arrived: the request it went under, its text and what went with it. */
export interface SentMessage {
  id: string;
  text: string;
  with?: string;
}

/**
 * What makes a message with the same text another one: its files, and its settings or the command it runs. Not Compact
 * first or Spec Kit: the service does not offer them any more once it has the message.
 */
export const sentWith = (files: readonly string[], attachments: readonly string[], how: PromptSettings | string) =>
  JSON.stringify([files, attachments, typeof how === 'string' ? how : [how.model, how.effort, how.context_size]]);

export const sameMessage = (sent: SentMessage | undefined, text: string, what: string): sent is SentMessage =>
  sent?.text === text && (sent.with ?? what) === what;

/** The message of a kept draft, if it was sent. */
export const sentOf = (d: Draft | null): SentMessage | undefined =>
  d?.sentAs ? { id: d.sentAs, text: d.text.trim(), with: d.sentWith } : undefined;

/** The draft as a message that was not sent: it goes under an ID of its own. */
const asNew = ({ sentAs: _id, sentWith: _with, ...draft }: Draft): Draft => draft;

const KINDS: ReadonlySet<string> = new Set(['image', 'pdf', 'text', 'file']);

const draftEmpty = (d: Draft): boolean =>
  !d.text.trim() && d.files.length === 0 && d.attachments.length === 0 && !d.notStored?.length && !d.settings;

/** The stored form, or null when there is nothing worth keeping (the key goes). */
export function serializeDraft(d: Draft): string | null {
  return draftEmpty(d) ? null : JSON.stringify(d);
}

/** The well-formed files in a stored list; one that is not stored has no ID. */
const filesIn = (list: unknown): DraftAttachment[] =>
  (Array.isArray(list) ? (list as (Partial<DraftAttachment> | null)[]) : []).flatMap((a) =>
    typeof a?.name === 'string' && KINDS.has(String(a.kind))
      ? [{ id: String(a.id ?? ''), name: a.name, size: Number(a.size) || 0, kind: a.kind! }]
      : [],
  );

/** A draft read back from storage; anything malformed reads as no draft. */
export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const text = typeof o.text === 'string' ? o.text : '';
    const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string' && !!f) : [];
    const attachments = filesIn(o.attachments).filter((a) => a.id);
    const notStored = filesIn(o.notStored).map(({ id: _id, ...file }) => file);
    const settings = o.settings && typeof o.settings === 'object' ? (o.settings as Record<string, unknown>) : null;
    const d: Draft = { text, files, attachments, ...(notStored.length && { notStored }) };
    if (
      settings &&
      typeof settings.model === 'string' &&
      typeof settings.effort === 'string' &&
      typeof settings.context_size === 'string'
    ) {
      d.settings = { model: settings.model, effort: settings.effort, context_size: settings.context_size };
    }
    if (o.specKit === 'all' || o.specKit === 'plan') d.specKit = o.specKit;
    if (typeof o.sentAs === 'string' && o.sentAs) {
      d.sentAs = o.sentAs;
      if (typeof o.sentWith === 'string') d.sentWith = o.sentWith;
    }
    return draftEmpty(d) ? null : d;
  } catch {
    return null;
  }
}

export const NO_DRAFT: Draft = { text: '', files: [], attachments: [] };

/** Messages sent and not answered yet, by draft key: a composer that opens meanwhile starts without them. */
const sending = new Map<string, Draft>();
/** Takes back a message that did not go, by draft key: the composer open there, which did not send it itself. */
const takers = new Map<string, (sent: Draft, why: string) => void>();

/** What the storage has. It may be unavailable (private mode, quota): there is nothing then. */
function rawOf(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A draft as the storage gives it back, to compare two. */
const form = (d: Draft | null) => JSON.stringify(parseDraft(d && serializeDraft(d)));
/** Whether it is the message that is on its way: with its ID, as a draft can say the same. */
const isSent = (d: Draft | null, sent: Draft | undefined) => !!d && !!sent && form(d) === form(sent);

/**
 * Drafts that the storage did not take, by key: until it does, only this page has them. What the storage has is never
 * joined to one here, as another window can take it back. `over`: the older one in the storage, whose place it takes.
 */
const unstored = new Map<string, { draft: Draft; over: string | null | undefined }>();
/** Whether a reload would lose a draft. */
export const draftsWait = (): boolean => unstored.size > 0;

/** The draft as it is now: what only this page has, then what the storage has. Without `sent`, which is on its way. */
function draftAt(key: string, sent = sending.get(key)): Draft | null {
  const raw = rawOf(key);
  const held = unstored.get(key);
  const [own, other] = [held?.draft ?? null, held?.over === raw ? null : parseDraft(raw)];
  if (!own || isSent(own, sent)) return isSent(other, sent) ? null : other;
  return holds(other) && !isSent(other, sent) ? joinDrafts(own, other) : own;
}

/**
 * What this window knows of each key: the storage as it last read or wrote it, where a later one is from another window,
 * and the draft that its composer showed then.
 */
const seen = new Map<string, { raw: string | null; shown: string }>();

/** The draft for a composer that opens on it. */
export function readDraft(key: string): Draft | null {
  const draft = draftAt(key);
  seen.set(key, { raw: rawOf(key), shown: form(draft) });
  return draft;
}

/** The first words that each key holds unsent, for the sidebar: read from the storage once, then kept, only while watched. */
const unsent = new Map<string, string>();
const watchers = new Set<() => void>();
/** `draftWords` and `newDrafts` as one value, which is a new one each time that they changed, while somebody watches. */
let drafts = { words: draftWords, fresh: newDrafts };
export const knownDrafts = () => drafts;
const holds = (d: Draft | null): d is Draft => !!d && !draftEmpty({ ...d, settings: undefined });
/** As much of a draft as a row can show; the names of its files when it has no words; '' for no draft. */
const wordsOf = (d: Draft | null) =>
  holds(d)
    ? d.text.trim().slice(0, 120).replace(/\s+/g, ' ') ||
      [...d.files, ...[...d.attachments, ...(d.notStored ?? [])].map((a) => a.name)].join(', ')
    : '';
/** Tells the watchers when the first words of `key` change, not on each write. */
function note(key: string) {
  // Without a watcher nobody hears of another tab's writes either.
  if (!watchers.size) return;
  const words = wordsOf(draftAt(key));
  if (unsent.get(key) === words) return;
  unsent.set(key, words);
  listed = null;
  drafts = { words: draftWords, fresh: newDrafts };
  for (const changed of watchers) changed();
}

/** What was typed in the Thread and not sent, in a few words, or ''; a message on its way is no draft. */
export function draftWords(taskId: string): string {
  return wordsAt(draftKey(taskId));
}
/** Whether a new Thread's draft has something at `place`. */
export const hasNewDraft = (place: string): boolean => !!wordsAt(newTaskKey(place));
function wordsAt(key: string): string {
  const kept = unsent.get(key);
  if (kept !== undefined) return kept;
  const words = wordsOf(draftAt(key));
  if (watchers.size) unsent.set(key, words);
  return words;
}

/** The draft of a new Thread, as a list shows it. */
export interface NewDraft {
  place: string;
  words: string;
  /** When it was written, in ms; 0 for one of an older version. */
  saved: number;
}

/** The keys of all drafts of new Threads, or of those of one Project, also of an empty one that is open. */
export function newDraftKeys(projectId?: string): string[] {
  let stored: string[] = [];
  try {
    stored = Object.keys(localStorage);
  } catch {
    // Storage unavailable: only this page has some.
  }
  return [...new Set([...stored, ...unstored.keys(), ...open.keys()])].filter((key) => {
    const place = placeOf(key);
    return place !== undefined && (!projectId || projectOfDraft(place) === projectId);
  });
}

let listed: NewDraft[] | null = null;
/** The drafts of new Threads that were not sent, the newest first: read from the storage once, as `unsent` is. */
export function newDrafts(): NewDraft[] {
  if (listed && watchers.size) return listed;
  listed = newDraftKeys()
    .flatMap((key) => {
      const words = wordsAt(key);
      return words ? [{ place: placeOf(key)!, words, saved: savedAt(rawOf(key)) }] : [];
    })
    .sort((a, b) => b.saved - a.saved);
  return listed;
}
/** `put` writes the time last. */
const savedAt = (raw: string | null) => Number(/"saved":(\d+)}$/.exec(raw ?? '')?.[1] ?? 0);

/** The composers on screen, by draft key: each writes its draft now, before the pause of typing. */
const open = new Map<string, () => void>();
export function keepOpen(key: string, write: () => void): () => void {
  open.set(key, write);
  return () => {
    if (open.get(key) === write) open.delete(key);
  };
}

/**
 * The place for another new Thread of the Project: the first one that holds nothing and has no message on its way.
 * `beside`: not the one on the screen either, as its message box would not show what comes there.
 */
export function freePlace(projectId: string, beside = false): string {
  for (const write of open.values()) write();
  for (let n = 1; ; n++) {
    const place = n === 1 ? projectId : `${projectId}/${n}`;
    const key = newTaskKey(place);
    const taken = sending.has(key) || unstored.has(key) || holds(parseDraft(rawOf(key))) || (beside && open.has(key));
    if (!taken) return place;
  }
}

/** Calls `changed` when `knownDrafts` does, also by another tab, until the returned call. */
export function watchDrafts(changed: () => void): () => void {
  if (!watchers.size) globalThis.addEventListener?.('storage', otherTab);
  watchers.add(changed);
  return () => {
    watchers.delete(changed);
    if (watchers.size) return;
    globalThis.removeEventListener?.('storage', otherTab);
    unsent.clear();
    listed = null;
  };
}

function otherTab({ key }: StorageEvent) {
  // No key: the other tab cleared the whole storage.
  if (key === null) for (const one of unsent.keys()) note(one);
  else if (key.startsWith(DRAFT_PREFIX) || key.startsWith(MORE_PREFIX)) note(key);
}

/** What another window stored since this one last read or wrote the draft, if it holds text or files. */
function fromOther(key: string): Draft | null {
  const raw = rawOf(key);
  const draft = raw === (seen.get(key)?.raw ?? null) ? null : parseDraft(raw);
  return holds(draft) ? draft : null;
}

/** Writes the draft over what the storage has; false when that does not take it. `shown`: what the composer has. */
function put(key: string, draft: Draft, shown = form(draft)): boolean {
  const stored = serializeDraft(draft);
  // A list of drafts says how old each is.
  const raw = stored && placeOf(key) !== undefined ? JSON.stringify({ ...draft, saved: Date.now() }) : stored;
  try {
    if (raw) localStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  } catch {
    return false;
  }
  seen.set(key, { raw, shown });
  unstored.delete(key);
  note(key);
  return true;
}

/**
 * Stores the draft; false when it is not stored, for one that has another place (`storeDraft` for one that has none).
 * What another window stored meanwhile stays instead: only `keepDraft` puts the two together.
 */
export function writeDraft(key: string, draft: Draft): boolean {
  const sent = sending.get(key);
  if (draftEmpty(draft)) {
    if (!isSent(unstored.get(key)?.draft ?? null, sent)) unstored.delete(key);
    // A message on its way stays stored until its answer, or until something is typed: a reload brings it back.
    if (isSent(parseDraft(rawOf(key)), sent)) return false;
  }
  return !draftForgotten(key) && !fromOther(key) && put(key, draft);
}

/** Keeps the draft in this page, in the place of the one that the storage has as `over`. */
function hold(key: string, draft: Draft, over: string | null | undefined) {
  unstored.set(key, { draft, over });
  note(key);
}

/** Stores the draft, or keeps it in this page while the storage does not take it. */
export function storeDraft(key: string, draft: Draft): void {
  if (writeDraft(key, draft) || draftForgotten(key) || draftEmpty(draft)) return;
  const raw = seen.get(key)?.raw ?? null;
  hold(key, draft, raw);
  seen.set(key, { raw, shown: form(draft) });
}

/** Whether the finished upload `id` is among the files. */
export const hasFile = (files: readonly { id?: string }[], id: string | undefined) =>
  !!id && files.some((file) => file.id === id);

/**
 * A message that did not go and what was typed since, as one draft: the message first. Without anything typed it stays
 * the message it was. The same for the drafts of two windows.
 */
export const joinDrafts = (sent: Draft, typed: Draft | null): Draft =>
  typed
    ? {
        ...asNew(typed),
        text: [sent.text, typed.text].filter((text) => text.trim()).join('\n\n'),
        files: [...new Set([...sent.files, ...typed.files])],
        attachments: [...sent.attachments, ...typed.attachments.filter((a) => !hasFile(sent.attachments, a.id))],
        ...((sent.notStored || typed.notStored) && {
          notStored: [...(sent.notStored ?? []), ...(typed.notStored ?? [])],
        }),
      }
    : sent;

/**
 * Keeps what the composer of this window has, if it changed here since the draft was read or written: a window that
 * only shows a draft writes nothing. What another window stored meanwhile goes first in the draft, and is returned
 * for the box.
 */
export function keepDraft(key: string, draft: Draft): Draft | null {
  if (draftForgotten(key) || isSent(draft, sending.get(key))) return null;
  const was = seen.get(key);
  const other = fromOther(key);
  if (form(draft) === (was?.shown ?? 'null')) {
    // The storage can have room by now. It takes what is there at this time: another window can have taken its part back.
    const now = unstored.has(key) && !other && draftAt(key);
    if (now) put(key, now, was?.shown);
    return null;
  }
  if (draftEmpty(draft)) {
    // It takes nothing away from the other window.
    writeDraft(key, draft);
    return null;
  }
  const both = other ? joinDrafts(other, draft) : draft;
  if (!put(key, both)) {
    hold(key, draft, was?.raw ?? null);
    seen.set(key, { raw: rawOf(key), shown: form(both) });
  }
  return other;
}

/**
 * Copy the open field before it closes. The saved draft can belong to another window.
 * The files named with `@` belong to the first Project, so they stay as words.
 */
export function copyDraft(to: string, draft: Draft): 'stay' | 'copied' | 'failed' {
  if (draftEmpty(draft) || holds(readDraft(to))) return 'stay';
  return writeDraft(to, { ...asNew(draft), files: [] }) ? 'copied' : 'failed';
}

/**
 * `sent` is on its way to the service. The returned call says how that ended: the message went and leaves `left`, or
 * it did not (`why`; `refused`: it surely did not arrive). With the composer that sent it `gone`, what was typed on
 * `key` since stays: it is stored instead of `left`, and joins a message that did not go. A composer still open holds
 * its own text.
 */
export function draftSent(key: string, sent: Draft) {
  sending.set(key, sent);
  note(key);
  return (gone: boolean, end: { left: Draft } | { why: string; refused?: boolean }) => {
    if (sending.get(key) === sent) sending.delete(key);
    const own = unstored.get(key);
    if ('left' in end) {
      // What was typed since stays.
      if (!gone || !draftAt(key, sent)) storeDraft(key, end.left);
      else if (isSent(own?.draft ?? null, sent)) unstored.delete(key);
      return;
    }
    if (!gone) return note(key);
    const back = end.refused ? asNew(sent) : sent;
    const take = takers.get(key);
    if (take) return take(back, end.why);
    if (draftForgotten(key)) return;
    const raw = rawOf(key);
    const typed = own && !isSent(own.draft, sent) ? own.draft : null;
    hold(key, joinDrafts(back, typed), isSent(parseDraft(raw), sent) ? raw : own?.over);
    put(key, draftAt(key)!);
  };
}

/** The composer open on `key` takes back a message that an earlier one sent there and that did not go, until the returned call. */
export function takeBack(key: string, take: (sent: Draft, why: string) => void): () => void {
  takers.set(key, take);
  return () => {
    if (takers.get(key) === take) takers.delete(key);
  };
}

/**
 * Whether a snapshot may drop this browser's drafts, review keys, cached archives and marks of
 * Tasks it does not list: not while the service cannot save, as then its list may be an empty
 * state started after the saved one was set aside, nor while it keeps entries that it cannot
 * read, as a Project among them has its Tasks still.
 */
export function sweepsStale(snapshot: { save_error?: string; unreadable?: string }): boolean {
  return !snapshot.save_error && !snapshot.unreadable;
}

/** Draft keys whose Task (or, for a new Task's, Project) is gone, from every storage key and the ids that still exist. */
export function staleDraftKeys(
  keys: readonly string[],
  liveIds: Iterable<string>,
  liveProjects: Iterable<string>,
): string[] {
  const live = new Set(liveIds);
  const projects = new Set(liveProjects);
  return keys.filter((k) => {
    const place = k.startsWith(START_PREFIX) ? k.slice(START_PREFIX.length) : placeOf(k);
    if (place !== undefined) return !projects.has(projectOfDraft(place));
    return k.startsWith(DRAFT_PREFIX) && !live.has(k.slice(DRAFT_PREFIX.length));
  });
}

/** Drops the drafts of what is gone, by `staleDraftKeys`. Throws where there is no storage, after those in this page. */
export function sweepDrafts(liveIds: readonly string[], liveProjects: readonly string[]): void {
  for (const key of staleDraftKeys([...unstored.keys()], liveIds, liveProjects)) unstored.delete(key);
  for (const key of staleDraftKeys(Object.keys(localStorage), liveIds, liveProjects)) localStorage.removeItem(key);
}

/** A Task's own settings, as its next message takes them. */
export const ownSettings = (s: Pick<SessionSummary, 'model' | 'effort' | 'context_size'>): PromptSettings => ({
  model: s.model,
  effort: s.effort ?? '',
  context_size: s.context_size || 'default',
});

/**
 * A new Task's settings after a picker change, by the service's rule for a Task's: an effort
 * or context size not given survives a model change only where the new model offers it.
 */
export function changeSettings(
  s: TaskSettings,
  body: Partial<Omit<TaskSettings, 'provider'>>,
  next?: Pick<Model, 'efforts' | 'context_sizes'>,
): TaskSettings {
  const out = { ...s, ...body };
  if (body.model !== undefined && body.model !== s.model) {
    if (body.effort === undefined && !next?.efforts?.includes(out.effort)) out.effort = '';
    if (body.context_size === undefined && !next?.context_sizes?.some((c) => c.id === out.context_size))
      out.context_size = 'default';
  }
  return out;
}

/** The create request for a new Task's first Send: its settings and custom agent, no prompt (the message follows once it exists). */
export function createRequest(
  projectId: string,
  s: TaskSettings & {
    agent?: string;
    output_style?: string;
    skills?: string[];
    budget?: { credits: number; quota_percent: number };
    autopilot?: boolean;
  },
  requestId: string,
) {
  return {
    project_id: projectId,
    provider: s.provider,
    model: s.model || undefined,
    effort: s.effort,
    context_size: s.context_size,
    mode: s.mode,
    ...(s.agent ? { agent: s.agent } : {}),
    ...(s.output_style ? { output_style: s.output_style } : {}),
    ...(s.skills ? { skills: s.skills } : {}),
    ...(s.budget ? { budget: s.budget } : {}),
    ...(s.autopilot ? { autopilot: true } : {}),
    request_id: requestId,
  };
}
