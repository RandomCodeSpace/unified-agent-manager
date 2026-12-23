/**
 * A `uam_surface` call's card: the A2UI v1.0 surface the call created, drawn with uam's own
 * components and kept live by the `surface` event. Inputs write to a local copy of the data
 * model; a newer version from the server replaces it but keeps the owner's unsent edits where
 * the agent left that value alone. Text is always plain text; an unknown component draws
 * nothing. The renderer keeps the card designed (DESIGN.md Cards): one house card,
 * nested Cards flat, a title line, packed short
 * rows, template rows as one grid, media at the column's width.
 */
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import {
  ApiError,
  describeError,
  isStatus,
  newRequestId,
  type Surface,
  type Submission,
  type SurfaceAction,
  type SurfaceComponent,
} from '../api';
import { cn } from '../lib/cn';
import {
  actionContext,
  boundPath,
  cardTitle,
  drawnCount,
  failedChecks,
  isHeading,
  keyPath,
  rememberSurface,
  set,
  stableKey,
  SurfaceRefresh,
  SurfaceVersions,
} from '../lib/surface';
import { Note, Skeleton } from './common';
import { useConnectedLists } from './ConnectedSurfaceList';
import { Button } from './ui/button';
import { type Model, type Reads, type Shared, type Ctx, instance, KEPT } from './surface/shared';
import { NONE, NO_BLOCKS, type Local, CLEAN, merge, ownReads } from './surface/useSurface';
import { Node } from './surface/node';

/** A card the renderer stops drawing past this many components (a shared child counts per reference, a template per item). */
export const NODE_BUDGET = 2000;

/** A card per Thread and creating call: another call or Thread is another card, so nothing of this one's state carries over. */
export const SurfaceCard = memo(function SurfaceCard(props: Readonly<{ sessionId: string; callId: string }>) {
  return <LoadedCard key={`${props.sessionId}\n${props.callId}`} {...props} />;
});

/** The newer of two reads of one card: a lower version, or a card again after its tombstone, is a late answer and loses. */
const newer = (old: Surface | null, s: Surface) =>
  !old || (!old.deleted && (s.version > old.version || (s.version === old.version && s.deleted))) ? s : old;

function LoadedCard({ sessionId, callId }: Readonly<{ sessionId: string; callId: string }>) {
  const api = useApi();
  const version = useContext(SurfaceVersions)[callId];
  const refresh = useContext(SurfaceRefresh);
  const [surface, setSurface] = useState<Surface | null>(null);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.surface(sessionId, callId, controller.signal).then(
      (s) => {
        // A read the next one replaced answers nothing, even when it arrives after it.
        if (controller.signal.aborted) return;
        // The same version again (a reconnect's check) keeps the card as drawn: nothing redraws, nothing moves.
        setSurface((old) => newer(old, s));
        setError('');
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        setMissing(isStatus(err, 404));
        setError(describeError(err));
      },
    );
    return () => controller.abort();
  }, [sessionId, callId, api, version, refresh, attempt]);
  // Action captions must see the same accepted version as the card, including a deletion.
  useEffect(() => {
    if (surface) rememberSurface(sessionId, surface);
  }, [sessionId, surface]);
  const onAction = useCallback(
    (body: SurfaceAction) =>
      api.surfaceAction(sessionId, body).catch((err: unknown) => {
        // The card changed since it was drawn: fetch it, so the owner sees what they would press now.
        if (isStatus(err, 409)) setAttempt((n) => n + 1);
        throw err;
      }),
    [api, sessionId],
  );
  const media = useCallback((path: string) => api.rawFileUrl(sessionId, path), [api, sessionId]);
  const retry = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        setError('');
        setAttempt((n) => n + 1);
      }}
    >
      Retry
    </Button>
  );
  // Only a tombstone says the agent removed the card; a surface the server does not know draws nothing.
  if (missing && !surface) return null;
  if (error && !surface)
    return (
      <Note tone="error" role="alert">
        Could not load this card: {error} {retry}
      </Note>
    );
  if (!surface)
    return <Skeleton label="Loading the card…" rows={3} className="rounded-lg bg-raised p-4 shadow-raised" />;
  if (surface.deleted) return <Note>Removed by the agent</Note>;
  // One shape with or without the note, so a failed refresh never remounts the card and loses its unsent edits.
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <SurfaceView surface={surface} onAction={onAction} media={media} sessionId={sessionId} />
      {/* A failed refresh keeps the card it has and says it may be behind. */}
      {error && (
        <Note role="status" className="flex flex-wrap items-center gap-x-2 px-1">
          May be out of date · {error} {retry}
        </Note>
      )}
    </div>
  );
}

/** The surface itself, with its local data model; exported for the DOM test. */
export function SurfaceView({
  surface,
  onAction,
  media,
  sessionId = '',
}: Readonly<{
  surface: Surface;
  onAction: (body: SurfaceAction) => Promise<Submission | undefined | void>;
  media: (path: string) => string;
  /** The Thread, so a connected list's view and selection are remembered per Thread. */
  sessionId?: string;
}>) {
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
  const reads = useMemo(() => {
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
  }, [byId]);
  const count = useMemo(() => drawnCount(byId, model, NODE_BUDGET), [byId, model]);
  const title = cardTitle({ components: surface.components, data_model: model });
  const titleId = title && !isHeading(byId.get(title.id)) ? title.id : null;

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
  const shared = useMemo<Shared>(
    () => ({ byId, title: titleId, write, act, media, sending, sent, invalid, blocked, updated: local.updated, reads }),
    [byId, titleId, write, act, media, sending, sent, invalid, blocked, local.updated, reads],
  );
  const connected = useConnectedLists(surface.components, model);
  const ctx: Ctx = { ...shared, shared, model, connected, sessionId, callId: surface.call_id };
  return (
    // An untitled card is no landmark: two of them in a Thread would share one name.
    <section
      aria-label={title?.text || undefined}
      data-surface={surface.surface_id}
      className={cn(
        'flex min-w-0 max-w-full flex-col gap-3 rounded-lg bg-raised p-4 text-ui text-body tabular-nums shadow-raised sm:px-5',
        connected.size ? 'w-full' : 'w-fit',
      )}
    >
      {count > NODE_BUDGET ? (
        <Note>This card is too large to show</Note>
      ) : (
        <Node ctx={ctx} id="root" base="" depth={0} />
      )}
      {failed && (
        <Note tone="error" role="alert">
          Could not send: {failed}
        </Note>
      )}
      {changed && (
        <Note role="status" className="first-letter:uppercase">
          {changed}
        </Note>
      )}
      {/* Mounted with the card, so a screen reader hears when the agent changes a value the owner had edited. */}
      <p role="status" className="sr-only">
        {local.updated.size ? 'Updated by the agent' : ''}
      </p>
    </section>
  );
}
