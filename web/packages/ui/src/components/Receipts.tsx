import { useEffect, useId, useRef, useState } from 'react';
import { Row } from '@nodaic/ui';
import { CircleDashed, X } from 'lucide-react';
import { arrive } from '../lib/arrive';
import { cn } from '../lib/cn';
import { useApi } from '../ApiContext';
import type { Receipt, TurnReceipts } from '../api';
import { askReceipts } from '../lib/receipts';
import { useActions, useLocateItem } from './Subagents';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';

// Receipts (DESIGN.md Receipts): the claims of a turn's last reply that its record proves wrong,
// each stamped with what the record shows. Silent otherwise: a claim that holds says nothing. The
// turn's end line counts the contradicted claims in the error tone; the stamps themselves are in the
// turn's details, where a stamp opens the call that is the evidence, or the subagent that made it.
// The first MAX_STAMPS show, the rest on request. One collapsed line in the details counts the claims
// the turn's record does not show (a reply often restates earlier turns' work, so it says "no record",
// never "false").

/** Stamps shown at first; the rest wait behind "Show N more" rather than crowd the reply. */
const MAX_STAMPS = 12;
const NONE: ReadonlyMap<string, TurnReceipts> = new Map();

/**
 * The receipts of the replies that ended turns, by reply, read once they ended and again when `version` of one changes;
 * none until then, nor when the last read failed. Until a next read answers, the marks of the one before it stay.
 */
export function useReceipts(
  session: string,
  replies: readonly { id: string; version: string }[],
): ReadonlyMap<string, TurnReceipts> {
  const api = useApi();
  const [read, setRead] = useState<ReadonlyMap<string, TurnReceipts>>(NONE);
  const asked = useRef(new Map<string, string>());
  // An answer can come after the thread is closed.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => {
    const versions = asked.current;
    for (const { id, version } of replies) {
      if (versions.get(id) === version) continue;
      versions.set(id, version);
      void askReceipts(api, session, id).then((one) =>
        arrive(() => {
          if (!open.current || versions.get(id) !== version) return;
          const some = one && one.contradicted.length + one.unrecorded.length > 0;
          setRead((now) => (some ? new Map(now).set(id, one) : now.has(id) ? without(now, id) : now));
        }),
      );
    }
  }, [api, session, replies]);
  return read;
}
const without = <T,>(map: ReadonlyMap<string, T>, id: string) => new Map([...map].filter(([key]) => key !== id));

/** The contradicted claims, each stamped with what the record shows and opening its evidence; the first MAX_STAMPS, the rest on request. */
export function Receipts({ stamps: shown }: Readonly<{ stamps: readonly Receipt[] }>) {
  const locate = useLocateItem();
  const show = useActions()?.show;
  const [all, setAll] = useState(false);
  if (!shown.length) return null;
  const more = all ? 0 : Math.max(0, shown.length - MAX_STAMPS);
  return (
    <ul aria-label="Receipts" className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {(more ? shown.slice(0, MAX_STAMPS) : shown).map((s) => {
        const note = s.agent_id ? `${s.note} · by ${s.agent_name}` : s.note;
        // A test claim's stamp says what the record shows ("1 failed of 404 · exit 1"), not the reply's words beside a cross.
        const body =
          s.kind === 'tests' ? (
            <>
              <X aria-hidden="true" className="size-3 shrink-0 text-error" strokeWidth={2.5} />
              <span className="min-w-0 truncate">{note}</span>
            </>
          ) : (
            <>
              <X aria-hidden="true" className="size-3 shrink-0 text-error" strokeWidth={2.5} />
              <span className="min-w-0 truncate font-mono text-caption">{s.claim}</span>
              <span className="shrink-0 text-muted">{note}</span>
            </>
          );
        const className = 'flex h-6 max-w-full items-center gap-1.5 text-meta tabular-nums text-error';
        return (
          <li key={`${s.kind}:${s.claim}`} className="min-w-0 max-w-full">
            {s.agent_id && show ? (
              <Tip label="Contradicted by the record. Show the subagent.">
                <Button
                  variant="danger"
                  size="xs"
                  className={cn(className, 'justify-start')}
                  onClick={() => show(s.agent_id!)}
                >
                  {body}
                </Button>
              </Tip>
            ) : s.item_id && locate ? (
              <Tip label="Contradicted by the record. Show the call.">
                <Button
                  variant="danger"
                  size="xs"
                  className={cn(className, 'justify-start')}
                  onClick={() => void locate(s.item_id!)}
                >
                  {body}
                </Button>
              </Tip>
            ) : (
              // Nothing to open: a press only shows the reason, so it reaches a touch screen and the keyboard too.
              <Tip label="Contradicted by the record" openOnClick>
                <Button variant="danger" size="xs" className={cn(className, 'justify-start')}>
                  {body}
                </Button>
              </Tip>
            )}
          </li>
        );
      })}
      {more > 0 && (
        <li>
          <Button variant="link" tone="neutral" quiet onClick={() => setAll(true)}>
            {`Show ${more} more`}
          </Button>
        </li>
      )}
    </ul>
  );
}

/** The claims the turn's record does not show, behind one closed line. */
export function NoRecord({ stamps, className }: Readonly<{ stamps: readonly Receipt[]; className?: string }>) {
  const locate = useLocateItem();
  const [open, setOpen] = useState(false);
  const id = useId();
  const n = stamps.length;
  const glyph = <CircleDashed aria-hidden="true" className="size-3 shrink-0 text-faint" />;
  return (
    <div className={cn('text-caption text-muted', className)}>
      <Row
        size="tiny"
        look="quiet"
        className="w-fit max-w-full"
        aria-controls={open ? id : undefined}
        expanded={open}
        onExpandedChange={setOpen}
        foldPlace="end"
        mark={glyph}
      >
        {`${n} ${n === 1 ? 'claim has' : 'claims have'} no record in this turn`}
      </Row>
      {open && (
        <ul id={id} aria-label="Claims with no record in this turn" className="order-last basis-full">
          {stamps.map((s) => {
            const words = (
              <>
                <span className={cn('text-ink', s.kind === 'tests' ? '' : 'font-mono text-caption')}>{s.claim}</span>
                <span className="text-muted">{` · ${s.note}`}</span>
              </>
            );
            return (
              <li key={`${s.kind}:${s.claim}`} className="min-w-0 max-w-full">
                {s.item_id && locate ? (
                  <Row size="tiny" className="w-fit max-w-full" mark={glyph} onClick={() => void locate(s.item_id!)}>
                    {words}
                  </Row>
                ) : (
                  <Row size="tiny" className="w-fit max-w-full" mark={glyph}>
                    {words}
                  </Row>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
