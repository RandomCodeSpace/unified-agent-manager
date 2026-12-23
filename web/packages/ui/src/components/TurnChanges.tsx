import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type TurnChanges, type TurnTiming } from '../api';
import { LineCounts, SessionContext, WorkdirContext } from './common';
import { Button } from './ui/button';
import { PanelFoot, PanelHead } from './ui/panel';
import { AnchoredReader } from './ui/reader';

const REASON = {
  unknown: 'The provider could not prove this turn’s captured changes before another activity began.',
  busy: 'Native captures were still busy when this turn ended. No historical counts were guessed.',
  unsupported: 'Native file captures were unavailable for this turn.',
};

/** A captured path as the Thread sees it: relative to its folder when inside it, able to wrap only after a `/` (wbr:
 * copied text stays the path). */
function shownPath(path: string, workdir: string | undefined): ReactNode[] {
  const base = workdir?.replace(/\/+$/, '');
  const rel = base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
  return rel.split(/(?<=\/)/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
}

/** Historical captured metadata only. Current patches belong to the Thread's Changes;
 * exact individual edit patches belong to their tool rows. This reader never
 * polls or resumes a closed conversation and retains only its bounded rows. */
export function TurnChangesReader({
  timing,
  anchor,
  phone,
  open,
  onClose,
  onClosed,
  onThreadChanges,
}: Readonly<{
  timing: TurnTiming;
  anchor: HTMLElement | null;
  phone: boolean;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onThreadChanges?: () => void;
}>) {
  const api = useApi();
  const sessionId = useContext(SessionContext);
  const workdir = useContext(WorkdirContext);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const [read, setRead] = useState<TurnChanges | { error: string } | null>(null);
  useEffect(() => {
    if (!open || !sessionId || timing.changes?.status !== 'available') return;
    const controller = new AbortController();
    api.turnChanges(sessionId, timing.id, controller.signal).then(
      (rows) => {
        if (controller.signal.aborted) return;
        if (
          rows.timing_id !== timing.id ||
          rows.counts.event_id !== timing.changes?.event_id ||
          rows.ended_at !== timing.ended_at
        ) {
          setRead({ error: 'The thread changed. Close this reader and open it again.' });
        } else setRead(rows);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setRead({ error: Array.from(describeError(error).slice(0, 512)).join('') });
      },
    );
    return () => controller.abort();
  }, [api, open, sessionId, timing.id, timing.ended_at, timing.changes?.event_id, timing.changes?.status]);
  const counts = timing.changes;
  const rows = read && 'files' in read ? read.files : null;
  const body = (close: ReactNode) => (
    <>
      <PanelHead className="px-4 pt-3 pb-2">
        <div className="flex items-center gap-2">
          <h2 ref={heading} tabIndex={-1} className="flex-1 text-title text-ink outline-hidden">
            This turn’s changes
          </h2>
          {close}
        </div>
        <p className="text-caption text-muted">
          As this turn left it. Native captured changes kept when the turn ended.
        </p>
        {counts?.status === 'available' && (
          <p className="mt-1 text-ui tabular-nums text-body">
            {counts.files ?? 0} {(counts.files ?? 0) === 1 ? 'file' : 'files'}{' '}
            <LineCounts additions={counts.additions ?? 0} deletions={counts.deletions ?? 0} />
          </p>
        )}
      </PanelHead>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-2">
        {counts?.status !== 'available' ? (
          <p className="text-ui text-muted">{REASON[counts?.status ?? 'unknown']}</p>
        ) : read && 'error' in read ? (
          <p role="alert" className="text-ui text-error">
            {read.error}
          </p>
        ) : !rows ? (
          <p role="status" className="text-ui text-muted">
            Loading captured files…
          </p>
        ) : rows.length === 0 ? (
          <p className="text-ui text-muted">No captured file changes.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {rows.map((file) => (
              <li key={file.path} className="flex flex-wrap items-baseline gap-x-2 text-ui">
                <span title={file.path} className="min-w-0 flex-1 font-mono text-body [overflow-wrap:anywhere]">
                  {shownPath(file.path, workdir)}
                </span>
                <span className="text-caption text-muted">{file.kind}</span>
                <span className="whitespace-nowrap text-caption tabular-nums">
                  <LineCounts additions={file.additions ?? 0} deletions={file.deletions ?? 0} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {!!counts?.omitted && (
          <p className="mt-2 text-caption text-muted">{counts.omitted} more captured files not shown.</p>
        )}
        <p className="mt-3 text-caption text-muted">
          These are historical facts. The files may have changed since. Individual edit patches are available from their
          tool rows when recorded.
        </p>
      </div>
      {onThreadChanges && (
        <PanelFoot>
          <span className="flex-1" />
          <Button
            variant="link"
            onClick={() => {
              onClose();
              onThreadChanges();
            }}
          >
            Open current changes
          </Button>
        </PanelFoot>
      )}
    </>
  );
  return (
    <AnchoredReader
      id={id}
      open={open}
      sheet={phone}
      anchor={anchor}
      label="This turn's changes"
      className="w-[520px]"
      initialFocus={heading}
      finalFocus={() => anchor}
      onClose={onClose}
      onClosed={onClosed}
    >
      {body}
    </AnchoredReader>
  );
}
