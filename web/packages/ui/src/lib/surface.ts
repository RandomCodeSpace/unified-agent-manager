/**
 * The data model of an A2UI v1.0 surface (`uam_surface`): JSON Pointer reads and writes, `@path`
 * bindings (relative inside a list template), template children and the `required` check; the
 * card's title, and the action line a Button sends as the user's message.
 */
import { createContext, createElement, useSyncExternalStore, type ReactNode } from 'react';
import type { Item, Surface, SurfaceComponent } from '../api';
import { keptMap } from './kept.ts';

type Model = Record<string, unknown>;

function tokens(path: string): string[] {
  if (!path || path === '/') return [];
  return path
    .replace(/^\//, '')
    .split('/')
    .map((t) => t.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** The absolute pointer for `path`: one with a leading `/` stands alone, any other is relative to `base` (a template item). */
export function absolute(path: string, base = ''): string {
  if (path.startsWith('/')) return path;
  return path && path !== '.' ? `${base}/${path}` : base || '/';
}

export function get(model: unknown, path: string): unknown {
  let at = model;
  for (const t of tokens(path)) {
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, t)) return undefined;
    at = (at as Model)[t];
  }
  return at;
}

/**
 * A copy of `model` with `value` at `path`; `null` deletes; no path, or `/`, replaces the whole
 * model (A2UI v1.0). In an array the key is an index up to its length (the length or `-`
 * appends); any other write leaves the model as it was, so no array turns sparse.
 */
export function set(model: Model, path: string, value: unknown): Model {
  const keys = tokens(path);
  if (!keys.length) return (value ?? {}) as Model;
  const write = (at: unknown, i: number): unknown => {
    let key = keys[i];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return at;
    const copy: Model | unknown[] = Array.isArray(at)
      ? [...at]
      : at && typeof at === 'object'
        ? { ...(at as Model) }
        : /^\d+$/.test(key)
          ? []
          : {};
    const last = i === keys.length - 1;
    if (Array.isArray(copy)) {
      if (key === '-' && last) key = String(copy.length);
      if (!/^\d+$/.test(key) || Number(key) > copy.length || (Number(key) === copy.length && value === null)) return at;
    }
    const next = last ? value : write((copy as Model)[key], i + 1);
    if (last && value === null) {
      if (Array.isArray(copy)) copy.splice(Number(key), 1);
      else delete copy[key];
    } else (copy as Model)[key] = next;
    return copy;
  };
  return write(model, 0) as Model;
}

const isBinding = (v: unknown): v is { '@path': string } =>
  !!v && typeof v === 'object' && typeof (v as Model)['@path'] === 'string';

/** A dynamic value: a literal, or `{"@path"}` read from the model. `@call` is not supported and reads as nothing. */
export function resolve(value: unknown, model: unknown, base = ''): unknown {
  if (isBinding(value)) return get(model, absolute(value['@path'], base));
  if (value && typeof value === 'object' && '@call' in value) return undefined;
  return value;
}

/** The pointer a two-way bound prop writes to, or null for a literal. */
export function boundPath(value: unknown, base = ''): string | null {
  return isBinding(value) ? absolute(value['@path'], base) : null;
}

export function text(value: unknown, model: unknown, base = ''): string {
  const v = resolve(value, model, base);
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

/** Whether `required` reads a value as filled: blank text, `false`, an empty list and nothing are empty; `0` is filled. */
export const filled = (v: unknown) =>
  !(
    v === undefined ||
    v === null ||
    v === false ||
    (typeof v === 'string' && !v.trim()) ||
    (Array.isArray(v) && v.length === 0)
  );

/**
 * The `@checks` rules of a component that fail, each with the pointer its `required` value is
 * bound to (null for a plain path condition) and the agent's message; only `required` and
 * plain path conditions are understood, others pass.
 */
export function failedChecks(
  component: SurfaceComponent,
  model: unknown,
  base = '',
): { path: string | null; message: string }[] {
  const checks = component['@checks'];
  if (!Array.isArray(checks)) return [];
  return checks.flatMap((rule: { condition?: unknown; message?: unknown }) => {
    const c = rule?.condition as Model | undefined;
    const message = typeof rule?.message === 'string' ? rule.message : '';
    if (isBinding(c)) return resolve(c, model, base) ? [] : [{ path: null, message }];
    if (c?.['@call'] !== 'required') return [];
    const value = (c.args as Model | undefined)?.value;
    return filled(resolve(value, model, base)) ? [] : [{ path: boundPath(value, base), message }];
  });
}

const escapeToken = (t: string) => t.replaceAll('~', '~0').replaceAll('/', '~1');

/** A list item's own `id` (a non-empty string or a finite number), as a string; null for none. */
function itemId(item: unknown): string | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const id = (item as Model).id;
  return (typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id)) ? String(id) : null;
}

/** How often each item id occurs in a list; models are copied on write, never changed in place, so a list's counts stay true. */
const idCounts = new WeakMap<readonly unknown[], ReadonlyMap<string, number>>();

/** The id that follows `list[i]` wherever the agent moves it: its own `id` when no other item of the list shares it, else null. */
export function uniqueItemId(list: readonly unknown[], i: number): string | null {
  const id = itemId(list[i]);
  if (id === null) return null;
  let counts = idCounts.get(list);
  if (!counts) {
    const n = new Map<string, number>();
    for (const x of list) {
      const k = itemId(x);
      if (k !== null) n.set(k, (n.get(k) ?? 0) + 1);
    }
    idCounts.set(list, (counts = n));
  }
  return counts.get(id) === 1 ? id : null;
}

/** A pointer's steps, each list index of an item with a unique `id` replaced by that id. */
type Step = string | { item: string };
function steps(model: unknown, path: string): Step[] {
  let at = model;
  return tokens(path).map((t) => {
    const here = at;
    at = here !== null && typeof here === 'object' && Object.hasOwn(here, t) ? (here as Model)[t] : undefined;
    const id = Array.isArray(here) && /^\d+$/.test(t) ? uniqueItemId(here, Number(t)) : null;
    return id === null ? t : { item: id };
  });
}

/** The pointer of `walk` in `model`: an id step finds its item's index now; null once the item has left the list. */
function place(model: unknown, walk: readonly Step[]): string | null {
  let at = model;
  const out: string[] = [];
  for (const s of walk) {
    let t = s as string;
    if (typeof s !== 'string') {
      const list = at;
      if (!Array.isArray(list)) return null;
      const i = list.findIndex((_, k) => uniqueItemId(list, k) === s.item);
      if (i < 0) return null;
      t = String(i);
    }
    out.push(t);
    at = at !== null && typeof at === 'object' && Object.hasOwn(at, t) ? (at as Model)[t] : undefined;
  }
  return `/${out.map(escapeToken).join('/')}`;
}

/**
 * A key for a place in the model that stays the same when the agent inserts, removes or reorders
 * list items with unique ids: the press state of a Button in a template row follows its item.
 */
export function stableKey(model: unknown, path: string): string {
  return JSON.stringify(steps(model, path));
}

/** The pointer `stableKey` named in `model` now, or null once its item has left the list. */
export function keyPath(model: unknown, key: string): string | null {
  let walk: unknown;
  try {
    walk = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(walk)) return null;
  return walk.length ? place(model, walk as Step[]) : '';
}

/**
 * Where the value at `path` of `from` sits in `to`: list items with a unique `id` are followed to
 * their new index, others keep theirs; null when the item left the list. "" and "/" stay as they are.
 */
export function rebasePath(from: unknown, to: unknown, path: string): string | null {
  return tokens(path).length ? place(to, steps(from, path)) : path;
}

/**
 * The children of a container: an id list (same base), or a template, one child per item of the
 * list at `path`. `key` names a template child for React: an item with a unique `id` keeps its
 * key wherever it moves, so its row keeps its focus, typing and local state; others go by index.
 */
export function children(
  spec: unknown,
  model: unknown,
  base = '',
  limit = Infinity,
): { id: string; base: string; key: string }[] {
  if (Array.isArray(spec))
    return spec.filter((id): id is string => typeof id === 'string').map((id) => ({ id, base, key: id }));
  if (!spec || typeof spec !== 'object') return [];
  const { componentId, path } = spec as { componentId?: unknown; path?: unknown };
  if (typeof componentId !== 'string' || typeof path !== 'string') return [];
  const at = absolute(path, base);
  const list = get(model, at);
  const prefix = at === '/' ? '' : at;
  if (Array.isArray(list))
    return Array.from({ length: Math.min(list.length, limit) }, (_, i) => {
      const id = uniqueItemId(list, i);
      return { id: componentId, base: `${prefix}/${i}`, key: id === null ? `at:${i}` : `id:${id}` };
    });
  const keys = list && typeof list === 'object' ? Object.keys(list).slice(0, limit) : [];
  return keys.map((k) => ({ id: componentId, base: `${prefix}/${escapeToken(k)}`, key: `key:${k}` }));
}

/**
 * How many components the card would draw, counting a shared child once per reference and a
 * template once per item; stops counting past `budget`, so a graph that would blow up costs at
 * most `budget` steps. Follows what the renderer draws (Modal content and every tab included).
 */
export function drawnCount(byId: ReadonlyMap<string, SurfaceComponent>, model: unknown, budget: number): number {
  let n = 0;
  const visit = (id: string, base: string, depth: number) => {
    const c = byId.get(id);
    if (!c || depth > MAX_DEPTH || ++n > budget) return;
    const next = [
      ...children(c.children, model, base, budget - n + 1),
      ...[c.child, c.trigger, c.content]
        .filter((k): k is string => typeof k === 'string')
        .map((k) => ({ id: k, base })),
      ...(Array.isArray(c.tabs) ? c.tabs : []).map((t: { child?: unknown }) => ({ id: String(t?.child), base })),
    ];
    for (const k of next) {
      if (n > budget) return;
      visit(k.id, k.base, depth + 1);
    }
  };
  visit('root', '', 0);
  return n;
}

/** The depth past which a cycle or a runaway tree draws nothing. */
export const MAX_DEPTH = 24;

/** The text that names a row's unlabelled input: the first Text with words in the row, nearest first. */
export function rowName(byId: ReadonlyMap<string, SurfaceComponent>, model: unknown, ids: unknown, base = ''): string {
  let level = Array.isArray(ids) ? ids.map(String) : [];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next: string[] = [];
    for (const id of level) {
      const c = byId.get(id);
      const words = c?.component === 'Text' ? text(c.text, model, base).trim() : '';
      if (words) return words;
      if (Array.isArray(c?.children)) next.push(...c.children.map(String));
      if (typeof c?.child === 'string') next.push(c.child);
    }
    level = next;
  }
  return '';
}

/** The action context with every binding resolved against the model. */
export function actionContext(context: unknown, model: unknown, base = ''): Model {
  if (!context || typeof context !== 'object') return {};
  return Object.fromEntries(Object.entries(context).map(([k, v]) => [k, resolve(v, model, base) ?? null]));
}

type Message = { createSurface?: Model; updateComponents?: Model; updateDataModel?: Model; deleteSurface?: Model };

/**
 * Applies one agent-to-renderer message to a surface, as the server does; the mock uses it to
 * stand in for the server. Returns the surface unchanged for a message about another surface.
 */
export function applyMessage(surface: Surface | null, message: Message, callId = ''): Surface | null {
  const create = message.createSurface;
  if (create) {
    return {
      surface_id: String(create.surfaceId),
      call_id: callId,
      catalog_id: String(create.catalogId),
      version: 1,
      deleted: false,
      components: (create.components as SurfaceComponent[] | undefined) ?? [],
      data_model: (create.dataModel as Model | undefined) ?? {},
    };
  }
  if (!surface) return surface;
  const body = message.updateComponents ?? message.updateDataModel ?? message.deleteSurface;
  if (!body || body.surfaceId !== surface.surface_id) return surface;
  const next = { ...surface, version: surface.version + 1 };
  if (message.updateComponents) {
    const byId = new Map(surface.components.map((c) => [c.id, c]));
    for (const c of body.components as SurfaceComponent[]) byId.set(c.id, c);
    return { ...next, components: [...byId.values()] };
  }
  if (message.updateDataModel)
    return { ...next, data_model: set(surface.data_model, typeof body.path === 'string' ? body.path : '', body.value) };
  return { ...next, deleted: true };
}

/** The latest `surface` event's version by creating call id, for the open cards (provided by the Thread view). */
export const SurfaceVersions = createContext<Readonly<Record<string, number>>>({});

/**
 * Changes when the Thread's view was rebuilt from a new snapshot (a reconnect, a reopened stream): a `surface` event
 * sent while the page was away is not replayed, so each open card fetches once and shows any version it missed.
 */
export const SurfaceRefresh = createContext<string | number>(0);

/** The Thread view's cards: each one's latest version, and the key of the view's last rebuild (`SurfaceRefresh`). */
export function SurfaceScope({
  versions,
  refresh,
  children: body,
}: Readonly<{ versions: Readonly<Record<string, number>>; refresh: string | number; children?: ReactNode }>) {
  return createElement(SurfaceVersions, { value: versions }, createElement(SurfaceRefresh, { value: refresh }, body));
}

/** A `uam_surface` call that created a surface shows its card; update-only and failed calls carry no `surface_id` and stay activity rows. */
export function isSurfaceCall(item: Item): boolean {
  return item.kind === 'tool' && item.tool?.name === 'uam_surface' && !!item.tool.surface_id;
}

const HEADINGS = new Set(['title', 'h1', 'h2', 'h3', 'h4', 'h5']);
export const isHeading = (c: SurfaceComponent | undefined) =>
  c?.component === 'Text' && HEADINGS.has(String(c.variant));

/** The first child of a Column at `id` (Cards unwrapped; bindings read under the template item `base`) when it is a Text that reads as a title: a heading, or one short line with no sentence stop. */
export function leadTitle(
  byId: ReadonlyMap<string, SurfaceComponent>,
  model: unknown,
  id: string,
  base = '',
): { id: string; text: string } | null {
  let at = byId.get(id);
  for (let i = 0; at?.component === 'Card' && i < 8; i++) at = byId.get(String(at.child));
  const first = at?.component === 'Column' && Array.isArray(at.children) ? byId.get(String(at.children[0])) : undefined;
  if (first?.component !== 'Text' || !(first.variant === undefined || first.variant === 'body' || isHeading(first)))
    return null;
  const line = text(first.text, model, base).trim();
  return line && (isHeading(first) || (line.length <= 80 && !line.includes('\n') && !/[.:;?!]$/.test(line)))
    ? { id: first.id, text: line }
    : null;
}

/** The Text that titles the card: the first one the agent marked `title` (or a heading), else the root column's lead line when it reads as a title, which the card then styles as one. */
export function cardTitle(surface: Pick<Surface, 'components' | 'data_model'>): { id: string; text: string } | null {
  const marked = surface.components.find(isHeading);
  if (marked) return { id: marked.id, text: text(marked.text, surface.data_model) };
  return leadTitle(new Map(surface.components.map((c) => [c.id, c])), surface.data_model, 'root');
}

/** The surfaces the open cards loaded, by Thread and surface id, so an action line can name its button and card. */
const known = keptMap<Surface>(200);
const listeners = new Set<() => void>();
export function rememberSurface(sessionId: string, surface: Surface) {
  known.set(`${sessionId} ${surface.surface_id}`, surface);
  for (const l of listeners) l();
}
export function useKnownSurface(sessionId: string | undefined, surfaceId: string): Surface | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => known.get(`${sessionId} ${surfaceId}`),
  );
}

export const ACTION_PREFIX = '[uam_surface action] ';
/** The action line; uam adds the pressed Button's words (`label`) and the card's title (`title`) as they read at the press. */
export interface SurfaceActionLine {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  timestamp?: string;
  label?: string;
  title?: string;
  context: Model;
  /** Each context key's input label, as it read at the press. */ fields: Record<string, string>;
}

/** The action a user message carries when a card's Button sent it (the server's one line), or null for any other text. */
export function parseActionLine(line: string): SurfaceActionLine | null {
  if (!line.startsWith(ACTION_PREFIX)) return null;
  try {
    const action = (JSON.parse(line.slice(ACTION_PREFIX.length)) as { action?: Partial<SurfaceActionLine> }).action;
    if (typeof action?.name !== 'string' || typeof action.surfaceId !== 'string') return null;
    const context =
      action.context && typeof action.context === 'object' && !Array.isArray(action.context) ? action.context : {};
    const words = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const fields = Object.fromEntries(
      Object.entries(action.fields && typeof action.fields === 'object' ? action.fields : {}).filter(
        (e): e is [string, string] => !!words(e[1]),
      ),
    );
    return {
      name: action.name,
      surfaceId: action.surfaceId,
      sourceComponentId: String(action.sourceComponentId ?? ''),
      timestamp: action.timestamp,
      label: words(action.label),
      title: words(action.title),
      context,
      fields,
    };
  } catch {
    return null;
  }
}

/** What an action line shows: the words it carries from the press, else the pressed Button's text and the card's title from the known surface, else the action's name alone. */
export function actionLabel(action: SurfaceActionLine, surface: Surface | undefined): { button: string; card: string } {
  const source = surface?.components.find((c) => c.id === action.sourceComponentId);
  const label = surface?.components.find((c) => c.id === source?.child);
  const button = action.label ?? (label?.component === 'Text' ? text(label.text, surface?.data_model).trim() : '');
  return { button: button || action.name, card: action.title ?? (surface ? (cardTitle(surface)?.text ?? '') : '') };
}
