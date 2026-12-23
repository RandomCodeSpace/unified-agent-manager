// A surface card's state: its local data model over the server's versions.
import type { Surface } from '../../api';
import { get, rebasePath, set } from '../../lib/surface';
import type { Model, Reads } from './shared';

export const NONE: ReadonlySet<string> = new Set();
export const NO_BLOCKS: ReadonlyMap<string, string> = new Map();

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The local copy: the model shown, the pointers edited since the last send with the edit count
 * at each one's last edit (`edits` counts every edit), the agent's changes over them, and the
 * server's model and version it came from.
 */
export interface Local {
  model: Model;
  dirty: ReadonlyMap<string, number>;
  edits: number;
  updated: ReadonlySet<string>;
  server: Model;
  seen: number;
}
export const CLEAN: ReadonlyMap<string, number> = new Map();

/**
 * A newer server version, keeping each unsent edit whose value the agent left alone; where the agent changed it too, the agent
 * wins and the field says so. An edit in a list item with a unique `id` follows the item to its new index; one whose item the
 * agent removed has no place left and goes with it.
 */
export function merge(local: Local, surface: Surface): Local {
  let model = surface.data_model;
  const dirty = new Map<string, number>();
  const updated = new Set<string>();
  for (const p of local.updated) {
    const q = rebasePath(local.server, model, p);
    if (q !== null) updated.add(q);
  }
  for (const [p, at] of local.dirty) {
    const q = rebasePath(local.server, model, p);
    if (q === null) continue;
    const mine = get(local.model, p);
    if (same(get(model, q), mine)) continue;
    if (same(get(local.server, p), get(model, q))) {
      model = set(model, q, mine ?? null);
      dirty.set(q, at);
    } else updated.add(q);
  }
  return { model, dirty, edits: local.edits, updated, server: surface.data_model, seen: surface.version };
}

/** Every binding in a component's own props: none, only relative ones, or an absolute one. */
export function ownReads(value: unknown, depth = 0): Reads {
  if (!value || typeof value !== 'object') return 'none';
  // The server refuses deeper literals; past this, read the whole model rather than walk on.
  if (depth > 32) return 'absolute';
  const path =
    (value as { '@path'?: unknown; path?: unknown })['@path'] ??
    (value as { componentId?: unknown; path?: unknown }).path;
  if (typeof path === 'string') return path.startsWith('/') ? 'absolute' : 'relative';
  let found: Reads = 'none';
  for (const v of Object.values(value)) {
    const r = ownReads(v, depth + 1);
    if (r === 'absolute') return r;
    if (r === 'relative') found = r;
  }
  return found;
}
