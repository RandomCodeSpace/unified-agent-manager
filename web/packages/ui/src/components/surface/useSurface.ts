// A surface card's state: its local data model over the server's versions, and the action it sends.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  describeError,
  isStatus,
  newRequestId,
  type Submission,
  type Surface,
  type SurfaceAction,
  type SurfaceComponent,
} from '../../api';
import { actionContext, boundPath, failedChecks, get, keyPath, rebasePath, set, stableKey } from '../../lib/surface';
import { instance, KEPT, type Model, type Reads } from './shared';

const NONE: ReadonlySet<string> = new Set();
const NO_BLOCKS: ReadonlyMap<string, string> = new Map();

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The local copy: the model shown, the pointers edited since the last send with the edit count
 * at each one's last edit (`edits` counts every edit), the agent's changes over them, and the
 * server's model and version it came from.
 */
interface Local {
  model: Model;
  dirty: ReadonlyMap<string, number>;
  edits: number;
  updated: ReadonlySet<string>;
  server: Model;
  seen: number;
}
const CLEAN: ReadonlyMap<string, number> = new Map();

/**
 * A newer server version, keeping each unsent edit whose value the agent left alone; where the agent changed it too, the agent
 * wins and the field says so. An edit in a list item with a unique `id` follows the item to its new index; one whose item the
 * agent removed has no place left and goes with it.
 */
function merge(local: Local, surface: Surface): Local {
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
function ownReads(value: unknown, depth = 0): Reads {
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

/** What each component and everything it draws read from the data model, worked out once per component. */
function readsOf(byId: ReadonlyMap<string, SurfaceComponent>): (id: string) => Reads {
  const known = new Map<string, Reads>();
  const of = (id: string): Reads => {
    const hit = known.get(id);
    if (hit) return hit;
    // A cycle reads as anything until it resolves, which only re-renders more.
    known.set(id, 'absolute');
    const c = byId.get(id);
    let r: Reads = c ? ownReads(c) : 'none';
    const next = c
      ? [
          c.children,
          c.child,
          c.trigger,
          c.content,
          ...(Array.isArray(c.tabs) ? c.tabs.map((t: { child?: unknown }) => t?.child) : []),
        ]
      : [];
    const ids = next.flatMap((k) =>
      typeof k === 'string'
        ? [k]
        : Array.isArray(k)
          ? k.map(String)
          : k && typeof k === 'object' && typeof (k as { componentId?: unknown }).componentId === 'string'
            ? [String((k as { componentId: string }).componentId)]
            : [],
    );
    for (const k of ids) {
      if (r === 'absolute') break;
      const child = of(k);
      if (child !== 'none') r = child;
    }
    known.set(id, r);
    return r;
  };
  return of;
}

/**
 * What a card holds while it is open: the owner's local copy of the data over the server's versions, the action in
 * flight and how the last one ended, and what a blocked press left to fill in.
 */
export function useSurface(
  surface: Surface,
  onAction: (body: SurfaceAction) => Promise<Submission | undefined | void>,
) {
  const [local, setLocal] = useState<Local>(() => ({
    model: surface.data_model,
    dirty: CLEAN,
    edits: 0,
    updated: NONE,
    server: surface.data_model,
    seen: surface.version,
  }));
  const [sending, setSending] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [failed, setFailed] = useState('');
  // The server's word on a press of a card that had changed since it was drawn.
  const [changed, setChanged] = useState('');
  // The Button instances whose press a check blocked, each with its item's stable key; their failures mark fields until they pass.
  const [pressed, setPressed] = useState<ReadonlyMap<string, { id: string; at: string }>>(new Map());
  if (local.seen !== surface.version) setLocal(merge(local, surface));
  const { model } = local;
  // Read by the action at press time, after the render that showed it.
  const latest = useRef(local);
  const shown = useRef(surface.components);
  useLayoutEffect(() => {
    latest.current = local;
    shown.current = surface.components;
  });
  // One action in flight per card, taken before the request so a second press in the same tick finds it.
  const busy = useRef(false);
  // The last press and its request id, kept until the server answers it, so pressing again retries it under the same id.
  const retry = useRef<{ key: string; sent: string; body: SurfaceAction } | null>(null);

  const byId = useMemo(() => new Map(surface.components.map((c) => [c.id, c])), [surface.components]);
  const reads = useMemo(() => readsOf(byId), [byId]);

  const write = useCallback(
    (path: string, value: unknown) =>
      setLocal((s) => {
        const updated = s.updated.has(path) ? new Set([...s.updated].filter((p) => p !== path)) : s.updated;
        return {
          ...s,
          model: set(s.model, path, value),
          dirty: new Map(s.dirty).set(path, s.edits + 1),
          edits: s.edits + 1,
          updated,
        };
      }),
    [],
  );
  const act = useCallback(
    (component: SurfaceComponent, base: string) => {
      const event = (component.action as { event?: { name?: string; context?: unknown } } | undefined)?.event;
      if (!event?.name || busy.current) return;
      const now = latest.current;
      const components = shown.current;
      // The pressed row by its item's id where it has one, so the press state stays with it when the agent reorders the list.
      const at = stableKey(now.model, base);
      const key = instance(component.id, at);
      if (failedChecks(component, now.model, base).length) {
        setPressed((m) => new Map(m).set(key, { id: component.id, at }));
        return;
      }
      busy.current = true;
      setSending(key);
      setFailed('');
      setChanged('');
      const press = {
        surface_id: surface.surface_id,
        name: event.name,
        source_component_id: component.id,
        context: actionContext(event.context, now.model, base),
        base_path: base,
      };
      // The same press again after a lost answer is sent as it was, id and version included, so the server
      // answers it once even if the card moved on since; different words or values make it a new press.
      // The same row is the same item, wherever the agent moved it.
      const sent = JSON.stringify({ ...press, base_path: at });
      const body =
        retry.current?.key === key && retry.current.sent === sent
          ? retry.current.body
          : { ...press, version: now.seen, request_id: newRequestId() };
      retry.current = { key, sent, body };
      onAction(body)
        .then(
          (sub) => {
            if (sub && sub.status !== 'accepted' && sub.status !== 'queued') {
              // Not taken: the owner's values stay as they are; only an uncertain outcome is worth the same id again.
              if (sub.status !== 'uncertain') retry.current = null;
              // This Button's earlier taken press no longer stands for its latest one.
              setSent((s) => (s === key ? null : s));
              setFailed(
                sub.status === 'uncertain'
                  ? 'it is not known whether the agent got it; check the conversation before pressing again'
                  : sub.error || 'the thread did not take it',
              );
              return;
            }
            retry.current = null;
            setSent(key);
            setPressed(new Map());
            // An edit made while the press was in flight is not in what was sent, so it stays protected.
            // The server keeps a sent value at its path, without a new version, when the card is still at the
            // version pressed and the first component bound at that path is an input. The next version then
            // counts as the agent's change there only where it differs from the value sent.
            setLocal((s) => {
              let server = s.server;
              if (s.seen === body.version)
                for (const [k, v] of Object.entries(body.context)) {
                  const p = boundPath((event.context as Model)[k], base);
                  if (!p) continue;
                  const first = components.find((c) => boundPath(c.value, base) === p);
                  if (first && KEPT.has(first.component)) server = set(server, p, v);
                }
              // An edit is known by its count, which stays the same when a newer version moved it to another index.
              const sentEdits = new Set(now.dirty.values());
              return { ...s, dirty: new Map([...s.dirty].filter(([, n]) => !sentEdits.has(n))), server };
            });
          },
          (err: unknown) => {
            // A refusal is final, so the next press is a new one; a lost answer may have queued it, so that id is kept.
            // A status of 0 is a request that got no answer at all.
            if (err instanceof ApiError && err.status > 0 && err.status < 500) retry.current = null;
            setSent((s) => (s === key ? null : s));
            if (isStatus(err, 409)) setChanged(describeError(err));
            else setFailed(describeError(err));
          },
        )
        .finally(() => {
          busy.current = false;
          setSending(null);
        });
    },
    [onAction, surface.surface_id],
  );

  // The failures of the blocked presses, as a key, so the sets below change only when the failures do.
  const failures = JSON.stringify(
    [...pressed].map(([key, { id, at }]) => {
      const c = byId.get(id);
      // A row the agent removed has nothing left to mark.
      const base = keyPath(model, at);
      const failed = c && base !== null ? failedChecks(c, model, base) : [];
      return [
        key,
        failed.flatMap((f) => (f.path ? [f.path] : [])),
        failed.length ? failed.find((f) => f.message)?.message || 'Fill in the required fields' : '',
      ] as const;
    }),
  );
  const { invalid, blocked } = useMemo(() => {
    const list = JSON.parse(failures) as [string, string[], string][];
    if (!list.length) return { invalid: NONE, blocked: NO_BLOCKS };
    return {
      invalid: new Set(list.flatMap(([, paths]) => paths)),
      blocked: new Map(list.filter(([, , m]) => m).map(([key, , m]) => [key, m])),
    };
  }, [failures]);
  return {
    model,
    updated: local.updated,
    byId,
    reads,
    write,
    act,
    /** Values the owner put in and has not sent. */
    unsent: local.dirty.size > 0,
    sending,
    sent,
    failed,
    changed,
    invalid,
    blocked,
  };
}
