/**
 * A `uam_surface` call's card: the A2UI v1.0 surface the call created, drawn with uam's own
 * components and kept live by the `surface` event. Inputs write to a local copy of the data
 * model; a newer version from the server replaces it but keeps the owner's unsent edits where
 * the agent left that value alone. Text is always plain text; an unknown component draws
 * nothing. The renderer keeps the card designed (DESIGN.md Cards): one house card,
 * nested Cards flat, a title line, packed short
 * rows, template rows as one grid, media at the column's width.
 */
import { memo, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, isStatus, type Surface, type Submission, type SurfaceAction } from '../api';
import { cn } from '../lib/cn';
import { cardTitle, drawnCount, isHeading, rememberSurface, SurfaceRefresh, SurfaceVersions } from '../lib/surface';
import { Note, Skeleton } from './common';
import { useConnectedLists } from './ConnectedSurfaceList';
import { Button } from './ui/button';
import { type Shared, type Ctx } from './surface/shared';
import { useSurface } from './surface/useSurface';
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
  const { model, updated, byId, reads, write, act, unsent, sending, sent, failed, changed, invalid, blocked } =
    useSurface(surface, onAction);
  const count = useMemo(() => drawnCount(byId, model, NODE_BUDGET), [byId, model]);
  const title = cardTitle({ components: surface.components, data_model: model });
  const titleId = title && !isHeading(byId.get(title.id)) ? title.id : null;

  const shared = useMemo<Shared>(
    () => ({ byId, title: titleId, write, act, media, sending, sent, invalid, blocked, updated, reads }),
    [byId, titleId, write, act, media, sending, sent, invalid, blocked, updated, reads],
  );
  const connected = useConnectedLists(surface.components, model);
  const ctx: Ctx = { ...shared, shared, model, connected, sessionId, callId: surface.call_id };
  return (
    // An untitled card is no landmark: two of them in a Thread would share one name.
    <section
      aria-label={title?.text || undefined}
      data-surface={surface.surface_id}
      data-draft={unsent ? '' : undefined}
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
        {updated.size ? 'Updated by the agent' : ''}
      </p>
    </section>
  );
}
