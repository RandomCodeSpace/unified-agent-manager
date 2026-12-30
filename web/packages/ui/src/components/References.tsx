import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Dot, Row, Separator, type Tone, flash } from '@nodaic/ui';
import { CircleDashed } from 'lucide-react';
import { useApi } from '../ApiContext';
import type { Item, Reference } from '../api';
import { cn } from '../lib/cn';
import { citesReferences, mismatched, referenceName, referenceSummary, referenceWords } from '../lib/references';
import { useDisclosure } from './Details';
import { held, put, useHeld } from './ReferenceCite';
import { useLocateItem } from './Subagents';
import { Blocks, type Block, type BlockTone } from './ui/blocks';
import { Collapse, EXIT_MS } from './ui/collapse';

// References ledger (DESIGN.md turn outcome): the numbered items the reply that ends a turn cites
// ("issues 4, 8 and 17"), each resolved by the service to where the Thread itself defined it.
// One disclosure on the sign-off counts them by recorded state; open, a row per item in the reply's
// order jumps to its definition. Each cited number in the reply's prose opens the list on its row.

/* ---------- the ledger on the sign-off ---------- */

export interface Ledger {
  /** "6 issues · 4 open · 2 closed · 1 unknown"; undefined when the reply cites nothing resolved. */
  summary?: string;
  open: boolean;
  /** Whether the list was ever opened (it mounts on the first open). */
  opened: boolean;
  toggle: () => void;
  listId: string;
  /** The list, for under the sign-off. */
  list: ReactNode;
}

/**
 * The references of `reply`, the main agent's reply that ends its turn (undefined otherwise), read
 * when its text cites a numbered item and again when that text or the turn's end changes. A failed
 * read shows nothing.
 */
export function useReferenceLedger({
  id,
  sessionId,
  reply,
  end,
}: Readonly<{
  /** The sign-off's DOM id: the list's is made from it. */ id: string;
  sessionId?: string;
  reply?: Item;
  end?: string;
}>): Ledger {
  const api = useApi();
  const replyId = reply && !reply.agent_id ? reply.id : undefined;
  const text = reply?.text ?? '';
  const ended = end ?? '';
  const want = !!replyId && citesReferences(text);
  const [key, entry] = useHeld(sessionId, replyId);
  useEffect(() => {
    if (!want || !key || !sessionId || !replyId) return;
    const before = held.get(key);
    if (before && before.text === text && before.end === ended) return;
    const controller = new AbortController();
    api.references(sessionId, replyId, controller.signal).then(
      (answer) => put(key, { text, end: ended, refs: answer.references ?? [], pick: held.get(key)?.pick }),
      () => {
        if (!controller.signal.aborted) put(key, { text, end: ended, refs: [], pick: held.get(key)?.pick });
      },
    );
    return () => controller.abort();
  }, [api, key, want, sessionId, replyId, text, ended]);
  const answered = entry?.refs;
  const refs = useMemo(() => (want ? (answered ?? []) : []), [want, answered]);

  const [open, setOpen] = useDisclosure(`references:${key}`);
  const [opened, setOpened] = useState(open);
  const listId = `${id}-references`;
  // A number in the prose opens the list on its row; a pick from before this mounted is not a new one.
  const pick = entry?.pick;
  const [handled, setHandled] = useState(pick?.seq ?? 0);
  const [lit, setLit] = useState<{ index: number; seq: number } | null>(null);
  if (pick && pick.seq !== handled) {
    setHandled(pick.seq);
    setOpened(true);
    setOpen(true);
    setLit(pick);
  }
  useEffect(() => {
    if (!lit) return;
    // The list may be opening: the row lands where it ends up.
    const timer = window.setTimeout(() => {
      const row = document.getElementById(`${listId}-${lit.index}`);
      if (!row) return;
      row.scrollIntoView({ block: 'nearest' });
      flash(row);
    }, EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [lit, listId]);

  const toggle = () => {
    setOpened(true);
    setOpen((o) => !o);
  };
  const list = opened && refs.length > 0 && (
    <Collapse open={open} appear className="-mt-3" inner="pt-3">
      <Separator />
      <ul id={listId} aria-label="References this reply cites" className="flex flex-col py-1 text-caption">
        {refs.map((r, i) => (
          <ReferenceRow key={`${r.label}:${i}`} id={`${listId}-${i}`} r={r} />
        ))}
      </ul>
    </Collapse>
  );
  return { summary: refs.length ? referenceSummary(refs) : undefined, open, opened, toggle, listId, list };
}

/** A recorded state's tone: open is `success`, a closed or finished one `accent`, the rest neutral. */
function stateTone(state: string): BlockTone {
  const s = state.toLowerCase();
  if (s === 'open' || s === 'opened') return 'success';
  if (s === 'closed' || s === 'merged' || s === 'done' || s === 'fixed' || s === 'resolved') return 'accent';
  return 'none';
}
const DOT: Record<BlockTone, Tone> = {
  success: 'success',
  accent: 'info',
  warning: 'warning',
  error: 'danger',
  attention: 'attention',
  none: 'neutral',
};

/** One cited item: state dot · "#4" · title · state; a mismatch with the reply's own state word in `error`. */
function ReferenceRow({ id, r }: Readonly<{ id: string; r: Reference }>) {
  const locate = useLocateItem();
  const bad = mismatched(r);
  const tone: BlockTone = bad ? 'error' : stateTone(r.state ?? '');
  const state = r.state ?? '';
  const chip: Block[] = state
    ? [
        {
          key: 'state',
          tone,
          label: state.charAt(0).toUpperCase() + state.slice(1),
          title: bad ? `${state}, the reply says ${r.claimed}` : state,
        },
      ]
    : [];
  const resolved = r.status === 'resolved';
  const words = referenceWords(r);
  const target = r.source?.item_id;
  const jump = target && locate && r.status !== 'ambiguous';
  return (
    <li id={id} className={cn('min-w-0', bad && 'text-error')}>
      <Row
        size="small"
        title={jump ? 'Show where this thread defined it' : undefined}
        onClick={jump ? () => locate(target) : undefined}
        mark={resolved ? <Dot tone={DOT[tone]} /> : <CircleDashed aria-hidden="true" className="size-2.5 text-faint" />}
        end={state ? <Blocks items={chip} /> : undefined}
      >
        <span className="flex gap-2 whitespace-normal">
          <span className="shrink-0 font-semibold tabular-nums text-ink">{referenceName(r)}</span>{' '}
          <span
            className={cn('min-w-0 flex-1 break-words', !resolved ? 'text-muted' : bad ? 'text-error' : 'text-body')}
          >
            {words}
            {bad && <span className="whitespace-nowrap"> · reply says {r.claimed}</span>}
          </span>
        </span>{' '}
      </Row>
      {r.status === 'ambiguous' && !!r.candidates?.length && (
        <ul aria-label={`Matches for ${referenceName(r)}`} className="flex flex-col pl-7">
          {r.candidates.map((c, k) => {
            const jumpTo = c.item_id && locate ? () => locate(c.item_id!) : undefined;
            return (
              <li key={`${c.item_id ?? ''}:${k}`} className="min-w-0">
                <Row size="small" title={jumpTo ? 'Show where this thread defined it' : undefined} onClick={jumpTo}>
                  <span className="block break-words whitespace-normal text-body">
                    {c.noun ? <span className="text-muted">{c.noun} · </span> : null}
                    {c.title}
                  </span>
                </Row>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
