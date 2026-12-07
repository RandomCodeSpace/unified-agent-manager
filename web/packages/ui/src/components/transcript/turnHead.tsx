import { ChevronRight, ChevronUp } from 'lucide-react';
import { Fragment, Suspense, lazy, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Item, Subagent, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { formatCount } from '../../lib/cost';
import type { IdentityTone } from '../../lib/subagents';
import {
  completedDuration,
  formatMs,
  localToolMs,
  turnElapsed,
  type Entry,
  type TurnSummary,
} from '../../lib/transcript';
import { clockTime, dateTime } from '../common';
import { DetailVisibility, useDisclosure } from '../Details';
import { NoRecordSlot } from '../Receipts';
import { useReferenceLedger } from '../References';
import { SubagentChip, useFusionRoute } from '../Subagents';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { PHONE } from '../ui/dialog';
import {
  NO_SUBAGENTS,
  NO_TONES,
  NoRecordSlotRef,
  SignOffSlot,
  SignOffSlotRef,
  dotted,
  sameEntries,
  sameList,
  sameTones,
  streamingIn,
  type RenderContext,
  type ReplyEnd,
  type TurnChange,
} from './shared';
import { Timeline } from './timeline';
import { useTurnOutcome } from './turnOutcome';

const TurnWaybill = lazy(() => import('../TurnWaybill').then((m) => ({ default: m.TurnWaybill })));

/**
 * One turn: what stands in the answer, then its sign-off. The reply that ends the turn holds the
 * sign-off's slot after its last words; the sign-off holds the slot for the reply's "no record" line (Receipts).
 */
export function TurnShell({
  replyKey,
  head,
  children,
}: Readonly<{ replyKey: string; head: ReactNode; children: ReactNode }>) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [sign, setSign] = useState<HTMLElement | null>(null);
  return (
    <div data-reply={replyKey} className="group/turn flex flex-col gap-3">
      <SignOffSlotRef.Provider value={setSign}>
        <NoRecordSlot.Provider value={slot}>{children}</NoRecordSlot.Provider>
      </SignOffSlotRef.Provider>
      <NoRecordSlotRef.Provider value={setSlot}>
        <SignOffSlot.Provider value={sign}>{head}</SignOffSlot.Provider>
      </NoRecordSlotRef.Provider>
    </div>
  );
}

/** The turn sign-off (DESIGN.md turn sign-off): one caption line that wraps whole onto the next line, then within itself on a narrow screen. */
const SIGN =
  'inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 align-baseline text-caption tabular-nums text-muted select-none';
/** A ghost `xs` Button on the sign-off, kept to the caption line's 20px: its hit area reaches past the line. Its width may pass the line's by the 8px its margins take back, or a button alone on the line is clipped. */
const SIGN_BUTTON =
  '-mx-1 flex h-5 min-w-0 max-w-[calc(100%+--spacing(2))] justify-start gap-1 px-1 text-left font-normal pointer-coarse:after:-inset-y-3 [&_svg]:size-3';
/** The status row a turn shows before any of it lands: "Working 8s", then "Took 12s" when it ends without one. */
const HEAD = 'flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5 text-ui tabular-nums text-muted';

/** The tip on a turn's duration slot: whether the time shown was recorded. */
const durationTitle = (elapsed: string | null) =>
  elapsed ? 'Recorded foreground turn duration' : 'Turn duration was not recorded.';

/** The ended turn's time split, "model 41s · local 3s · waiting on you 5m", each part only when recorded. */
function timeSplit(timing: TurnTiming, entries: Entry[]): string {
  const paused = timing.paused_ms ?? 0;
  const local = localToolMs(entries, paused);
  return [
    timing.generation_ms ? `model ${formatMs(timing.generation_ms)}` : '',
    local > 0 ? `local ${formatMs(local)}` : '',
    paused > 0 ? `waiting on you ${formatMs(paused)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The running turn's foreground time, waits for the user left out; only these digits re-render each second. */
function LiveClock({ timing }: Readonly<{ timing?: TurnTiming }>) {
  const [now, setNow] = useState(Date.now);
  const ticking = timing?.state === 'working' && !timing.paused_at;
  useEffect(() => {
    if (!ticking) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [ticking]);
  const elapsed = timing ? turnElapsed(timing, now) : null;
  return elapsed ? <span className="font-medium text-ink">{elapsed}</span> : null;
}

/** A working turn's tokens out so far and, when the calls reported their duration, tokens per second of generation; the tooltip holds the whole count. */
function TurnTokens({ timing }: Readonly<{ timing: TurnTiming }>) {
  const out = timing.output_tokens ?? 0;
  if (!out) return null;
  const rate = timing.generation_ms ? Math.round(out / (timing.generation_ms / 1000)) : 0;
  const title = `${(timing.input_tokens ?? 0).toLocaleString()} tokens in · ${out.toLocaleString()} out${timing.generation_ms ? ` · ${Math.round(timing.generation_ms / 1000)}s generating` : ''}`;
  return (
    <span title={title} className="whitespace-nowrap">
      {formatCount(out)} tokens
      {rate > 0 && (
        <>
          <span aria-hidden="true" className="mx-1.5 text-faint">
            ·
          </span>
          {rate} tok/s
        </>
      )}
    </span>
  );
}

/** A working turn's facts, on its status row and then its sign-off: "Working 8m", Copilot Fusion's route, then the tokens and speed so far, which stay live. */
function workingFacts(timing?: TurnTiming, route?: { text: string; hint?: string }): ReactNode[] {
  return [
    <span key="working" className="whitespace-nowrap">
      <span className="font-medium text-ink">Working</span> <LiveClock timing={timing} />
    </span>,
    route ? (
      <span className="whitespace-nowrap" title={route.hint}>
        {route.text}
      </span>
    ) : null,
    timing?.output_tokens ? <TurnTokens timing={timing} /> : null,
  ];
}

/**
 * The sign-off's time: "Took 6s", a button to the turn's waybill once its tokens were counted.
 * When the turn ended and how its time split are its tip; with no recorded duration it says when the turn ended.
 */
function TurnTook({ timing, at, entries }: Readonly<{ timing?: TurnTiming; at?: string; entries: Entry[] }>) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [reader, setReader] = useState<{ open: boolean; phone: boolean } | null>(null);
  const elapsed = completedDuration(timing);
  if (!elapsed && !at) return null;
  const split = elapsed && timing ? timeSplit(timing, entries) : '';
  const title = [at ? `Ended ${dateTime(at)}` : '', elapsed ? split : durationTitle(null)].filter(Boolean).join(' · ');
  const words = elapsed ? (
    <>
      Took <span className="font-medium text-muted">{elapsed}</span>
    </>
  ) : (
    <time dateTime={at}>{clockTime(at!)}</time>
  );
  if (!elapsed || !timing?.output_tokens)
    return (
      <span title={title} className="whitespace-nowrap">
        {words}
      </span>
    );
  return (
    <>
      <Button
        ref={setButton}
        data-turn-waybill=""
        variant="ghost"
        size="xs"
        aria-haspopup="dialog"
        aria-expanded={!!reader?.open}
        aria-label={`Took ${elapsed}. Show this turn's waybill`}
        title={title}
        className={cn(SIGN_BUTTON, 'text-muted aria-expanded:bg-fill-strong aria-expanded:text-ink')}
        onClick={() => setReader({ open: true, phone: window.matchMedia(PHONE).matches })}
      >
        {words}
      </Button>
      {reader && (
        <Suspense fallback={null}>
          <TurnWaybill
            timing={timing}
            anchor={button}
            phone={reader.phone}
            open={reader.open}
            onClose={() => setReader((r) => r && { ...r, open: false })}
            onClosed={() => setReader(null)}
          />
        </Suspense>
      )}
    </>
  );
}

/**
 * A turn's sign-off (DESIGN.md turn sign-off): after the last words of the reply that ends the turn,
 * else on its own line at the turn's foot. Ended: "Took 6s" (`TurnTook`), the failures in `error`,
 * the counts, "1 thought · 2 commands ›", a button that opens the turn's steps under the line
 * (mounted on the first open only), the subagent chip, the outcome chips and, on hover or focus,
 * copy and the turn's menu. Running: "Working 8m" and the tokens so far, live, then the counts and
 * the edits so far, updating in place as items append; never the running step, which the live step
 * at the transcript's foot shows. The counts turn `attention` while a call waits for the user.
 */
export const TurnHead = memo(
  function TurnHead({
    id,
    agentId,
    working,
    timing,
    at,
    summary,
    entries,
    ctx,
    subagents = NO_SUBAGENTS,
    calls = subagents.length,
    chip = true,
    replyKey,
    tones = NO_TONES,
    reply,
    end,
    edits,
    gitlab,
  }: Readonly<{
    /** The reply that ends the turn: the sign-off copies it. */ reply?: Item;
    /** The turn's end, once a reply ends it: its outcome and menu. */ end?: ReplyEnd;
    /** The files the turn's edit calls named. */ edits?: TurnChange;
    /** The turn's items that can name GitLab items. */ gitlab?: Item[];
    id: string;
    agentId?: string;
    working: boolean;
    timing?: TurnTiming;
    /** When the turn ended: its recorded end, else its last reply's time. */ at?: string;
    summary: TurnSummary;
    entries: Entry[];
    ctx: RenderContext;
    /** The subagents the reply spawned: a chip beside the counts that opens their list in the strip's sheet. */ subagents?: Subagent[];
    /** The reply's `task` calls, loaded or not. */ calls?: number;
    /** False while the live rows at the foot show the same subagents under their own chip. */ chip?: boolean;
    /** The reply's key (its message's id, "start" before any): the chip opens the sheet's list filtered to it. */ replyKey?: string;
    tones?: ReadonlyMap<string, IdentityTone>;
  }>) {
    // Item IDs are local to their agent; main-turn identities stay unchanged.
    const scope = agentId ? 'agent-turn' : 'turn';
    const scopedId = agentId ? encodeURIComponent(JSON.stringify([agentId, id])) : id;
    const [open, setOpen] = useDisclosure(`${scope}:${scopedId}`);
    const [opened, setOpened] = useState(open);
    const cardRef = useRef<HTMLSpanElement>(null);
    const ledger = useReferenceLedger({
      id: `${scope}-${scopedId}`,
      sessionId: agentId ? undefined : ctx.sessionId,
      reply,
      end: end?.at,
    });
    const outcome = useTurnOutcome({ reply, end, edits, gitlab, replyActions: ctx.replyActions, anchorRef: cardRef });
    const noRecord = useContext(NoRecordSlotRef);
    const slot = useContext(SignOffSlot);
    const failures = summary.parts.filter((p) => p.tone === 'error');
    // The change chip states the files changed, with their lines: the counts leave them out then, unless nothing else would open the steps.
    const others = summary.parts.filter((p) => p.tone !== 'error' && !(outcome.changed && p.kind === 'changed'));
    const counts = others.length ? others : summary.parts.filter((p) => p.tone !== 'error');
    const text = summary.parts
      .filter((p) => counts.includes(p) || p.tone === 'error')
      .map((p) => p.text)
      .join(' · ');
    const domId = `${scope}-${scopedId}`;
    const timelineId = `${domId}-timeline`;
    const toggle = () => {
      setOpened(true);
      setOpen((o) => !o);
    };
    const headButton = useRef<HTMLButtonElement>(null);
    // The foot of open steps folds them too: the sign-off comes back into view, so a long list
    // never has to be scrolled back up to close, and focus returns to the counts.
    const collapse = () => {
      headButton.current?.scrollIntoView({ block: 'nearest' });
      headButton.current?.focus({ preventScroll: true });
      setOpen(false);
    };
    // A failure says what broke beside its count; the whole line is its tooltip.
    // Only the main agent's turn runs through Fusion.
    const fusionRoute = useFusionRoute();
    const route = agentId ? undefined : fusionRoute;
    const took = !working && !!(completedDuration(timing) || at);
    const facts = [
      ...(working ? workingFacts(timing, route) : [took && <TurnTook timing={timing} at={at} entries={entries} />]),
      ...failures.map((p) => (
        <span className="min-w-0 max-w-full truncate whitespace-nowrap text-error" title={p.reason}>
          {p.reason ? `${p.text}: ${p.reason}` : p.text}
        </span>
      )),
    ].filter(Boolean);
    const line = (
      <span
        ref={cardRef}
        id={domId}
        data-history-anchor={`turn-head-${id}`}
        data-history-items={JSON.stringify(entries.flatMap((entry) => (entry.item ? [entry.item.id] : [])))}
        className={SIGN}
      >
        {dotted(facts)}
        {facts.length > 0 && counts.length > 0 && (
          <span aria-hidden="true" className="text-faint">
            ·
          </span>
        )}
        {counts.length + failures.length > 0 && (
          <Button
            ref={headButton}
            data-turn-steps=""
            variant="ghost"
            size="xs"
            aria-expanded={open}
            aria-controls={opened ? timelineId : undefined}
            title={text}
            aria-label={`${[...counts, ...failures].map((p) => p.text).join(', ')}. Show the activity of this turn`}
            className={cn(SIGN_BUTTON, 'text-muted', summary.tone === 'attention' && 'text-attention')}
            onClick={toggle}
          >
            {counts.length > 0 && (
              <span className="min-w-0 truncate">
                {counts.map((p, k) => (
                  <Fragment key={k}>
                    {k > 0 && (
                      <span aria-hidden="true" className="mx-1.5 text-faint">
                        ·
                      </span>
                    )}
                    {p.text}
                  </Fragment>
                ))}
              </span>
            )}
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'size-3 shrink-0 text-faint transition-transform duration-120 ease-app',
                open && 'rotate-z-90',
              )}
            />
          </Button>
        )}
        {ledger.summary && (
          <Button
            data-turn-references=""
            variant="ghost"
            size="xs"
            aria-expanded={ledger.open}
            aria-controls={ledger.opened ? ledger.listId : undefined}
            title={ledger.summary}
            aria-label={`${ledger.summary.replaceAll(' · ', ', ')}. Show the references this reply cites`}
            className={cn(SIGN_BUTTON, 'text-muted')}
            onClick={ledger.toggle}
          >
            <span className="min-w-0 truncate">{ledger.summary}</span>
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'size-3 shrink-0 text-faint transition-transform duration-120 ease-app',
                ledger.open && 'rotate-z-90',
              )}
            />
          </Button>
        )}
        {subagents.length > 0 && chip && (
          <SubagentChip subagents={subagents} calls={calls} tones={tones} reply={replyKey} />
        )}
        {/* What the turn left follows the counts; the reply's "no record" line (Receipts) lands in its slot once the turn ended. */}
        <span data-outcome="" className="contents">
          {outcome.chips}
        </span>
        {!working && <span ref={noRecord} data-no-record="" className="contents" />}
        {outcome.actions && (
          <span className="opacity-0 transition-opacity duration-100 group-hover/turn:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
            {outcome.actions}
          </span>
        )}
      </span>
    );
    return (
      <>
        {slot ? createPortal(line, slot) : <div className="not-first:-mt-2 [[aria-label=Question]+&]:mt-0">{line}</div>}
        {outcome.reader}
        {opened && (
          <Collapse open={open} appear className="-mt-3" inner="pt-3">
            <div aria-hidden="true" className="fade-rule" />
            <DetailVisibility open={open}>
              <Timeline id={timelineId} entries={entries} ctx={ctx} agentId={agentId} />
            </DetailVisibility>
            <Button
              variant="ghost"
              size="xs"
              aria-controls={timelineId}
              className="mb-1.5 ml-1.5 flex w-fit gap-1 font-normal text-muted pointer-coarse:min-h-11 [&_svg]:size-3"
              onClick={collapse}
            >
              <ChevronUp aria-hidden="true" />
              Collapse
            </Button>
          </Collapse>
        )}
        {ledger.list}
      </>
    );
  },
  (a, b) => {
    // Its counts and its steps follow from its entries and these context fields alone; `summary` is rebuilt every render.
    return (
      a.id === b.id &&
      a.agentId === b.agentId &&
      a.working === b.working &&
      a.timing === b.timing &&
      a.at === b.at &&
      sameList(a.subagents ?? NO_SUBAGENTS, b.subagents ?? NO_SUBAGENTS) &&
      a.calls === b.calls &&
      a.chip === b.chip &&
      a.replyKey === b.replyKey &&
      sameTones(a.tones ?? NO_TONES, b.tones ?? NO_TONES, b.subagents ?? NO_SUBAGENTS) &&
      a.ctx.live === b.ctx.live &&
      a.ctx.sessionId === b.ctx.sessionId &&
      a.ctx.replyActions === b.ctx.replyActions &&
      a.ctx.approvals === b.ctx.approvals &&
      streamingIn(a.entries, a.ctx.streamingId) === streamingIn(b.entries, b.ctx.streamingId) &&
      sameEntries(a.entries, b.entries) &&
      a.entries.every((e) => !e.item || a.ctx.subagentOf?.(e.item) === b.ctx.subagentOf?.(e.item)) &&
      a.reply === b.reply &&
      a.end === b.end &&
      a.edits === b.edits &&
      a.gitlab === b.gitlab
    );
  },
);

/**
 * The status row of a turn with nothing in it yet (DESIGN.md turn status), gone once its first
 * entry lands: "Working 3s" and its tokens while it starts, "Took 12s" once it
 * ended, "Took 3s · No reply" when it ended with no reply, thought or call. Without a recorded
 * duration an ended turn keeps its slot, blank, with no card.
 */
export function TurnStatus({
  working = false,
  timing,
  empty = false,
}: Readonly<{
  working?: boolean;
  timing?: TurnTiming;
  /** The turn ended without a reply, a thought or a call: say so after its duration. */ empty?: boolean;
}>) {
  const route = useFusionRoute();
  const elapsed = working ? null : completedDuration(timing);
  if (!working && !elapsed) return <div className="min-h-7" title={durationTitle(null)} />;
  return (
    <div className="flex flex-col">
      <div className={HEAD} title={working ? undefined : durationTitle(elapsed)}>
        {working ? (
          dotted(workingFacts(timing, route))
        ) : (
          <span className="animate-fade-in">
            Took {elapsed}
            {empty && ' · No reply'}
          </span>
        )}
      </div>
    </div>
  );
}
