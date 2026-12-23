import { ChevronRight, ChevronUp } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { retryText } from '../../lib/failure';
import type { Item, Subagent, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { checkReceipt, type Stamp } from '../../lib/receipts';
import type { IdentityTone } from '../../lib/subagents';
import {
  completedDuration,
  formatMs,
  isUamCall,
  localToolMs,
  type Entry,
  type SummaryPart,
  type TurnSummary,
} from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { dateTime } from '../common';
import { DetailVisibility, useDisclosure } from '../Details';
import { NoRecord, Receipts, useReceipts } from '../Receipts';
import { useReferenceLedger } from '../References';
import { SubagentChip, useActions, useFusionRoute, useLocateItem } from '../Subagents';
import { TurnWaybill } from '../TurnWaybill';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { UamMark } from '../ui/uam';
import { LiveLine } from './liveLine';
import {
  NO_SUBAGENTS,
  NO_TONES,
  sameEntries,
  sameList,
  sameTones,
  streamingIn,
  type RenderContext,
  type ReplyEnd,
  type TurnChange,
  type TurnEnding,
} from './shared';
import { Timeline } from './timeline';
import { useTurnOutcome } from './turnOutcome';

const NO_STAMPS: Stamp[] = [];

/**
 * One turn: what stands in the answer, then its end line (or, while it runs, its live line). The words and the line
 * are one group: the shell's 12px gap holds them together.
 */
export function TurnShell({
  replyKey,
  live,
  head,
  children,
}: Readonly<{ replyKey: string; live: boolean; head: ReactNode; children: ReactNode }>) {
  return (
    <div data-reply={replyKey} className="group/turn flex flex-col gap-3">
      {children}
      <div
        data-turn-progress={live ? replyKey : undefined}
        className={live ? 'flex min-w-0 flex-col gap-2 empty:hidden' : 'contents'}
      >
        {head}
      </div>
    </div>
  );
}

/** The end line's row (DESIGN.md turn end): one caption row, never wrapped; what does not fit is cut, never moved. */
const END =
  'flex h-6 min-w-0 max-w-full items-center gap-2 pointer-coarse:gap-3.5 text-caption tabular-nums text-muted whitespace-nowrap';
/** A ghost `xs` Button inside the end line, kept to the caption line's 20px; its hit area reaches past the line. */
const LINE_BUTTON =
  '-mx-1 h-5 min-w-0 gap-1 px-1 font-normal text-muted hover:text-ink aria-expanded:text-ink pointer-coarse:after:-inset-y-3 [&_svg]:size-3';

/** The button over the end line's words; on a coarse pointer 44px high, and out to the pane's edge, so a line of only "<1s" is wide enough. */
const LINE_HIT =
  'absolute -inset-x-1 inset-y-0 rounded-sm pointer-coarse:inset-y-[calc(50%-22px)] pointer-coarse:-left-3';

/** A turn's length for its end line: "12s", "4m 10s", then whole minutes from ten minutes on ("28m"). */
export function lineDuration(timing: TurnTiming | undefined): string | null {
  const full = completedDuration(timing);
  if (!full) return null;
  return /^[1-9]\d+m \d+s$/.test(full) ? full.replace(/ \d+s$/, '') : full.replace(/m 0s$/, 'm');
}

/** The word for a turn that ended early, and its tone: the owner's stop, uam's restart, the provider's failure. */
function earlyEnd(timing: TurnTiming | undefined, ending: TurnEnding | undefined) {
  if (ending) return ending;
  if (timing?.state === 'cancelled') return { word: 'Stopped' as const };
  if (timing?.state === 'failed') return { word: 'Failed' as const };
  return undefined;
}
const EARLY_TONE = { Stopped: 'text-ink', Interrupted: 'text-warning', Failed: 'text-error' } as const;

/**
 * Text uam writes for the agent ("uam budget: …", "uam fuse: …") is not an error of the owner's: say what happened in
 * plain words, or nothing.
 */
export function ownerReason(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  if (/^uam budget:/i.test(reason)) return 'the Thread reached its budget, so uam held the call';
  const fuse = /^uam fuse: (\S+) refused (\d{3})\b[^;]*;\s*reopens (.+)$/i.exec(reason);
  if (fuse) return `uam paused calls to ${fuse[1]} after it refused them (${fuse[2]}); they open again at ${fuse[3]}`;
  return /^uam [\w-]+:/i.test(reason) ? undefined : reason;
}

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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A turn's end (DESIGN.md turn end), or while it runs its live line (`LiveLine`). Ended, one row: "28m · 2 files +52 −3 ›".
 * The time, without "Took"; the files only when the turn changed files, opening the turn's changes; then, only because
 * the owner must know, the claims the record contradicts and an early end ("Stopped", "Interrupted", "Failed"). The rest
 * of the line opens the details under it: the activity counts and timeline, the time and token split, the test result,
 * the todos the turn left, the claims, the side questions, the subagents and the links. Copy and the turn's menu end the row on hover, on
 * focus and on touch.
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
    replyKey,
    tones = NO_TONES,
    reply,
    noReply = false,
    caption,
    end,
    edits,
    gitlab,
    stamps = NO_STAMPS,
    ending,
  }: Readonly<{
    /** The reply that ends the turn: the line copies it. */ reply?: Item;
    /** The turn ended without a reply of the main agent's. */ noReply?: boolean;
    /** A visual's short caption stays available in the turn's activity. */ caption?: boolean;
    /** The turn's end, once a reply ends it: its outcome and menu. */ end?: ReplyEnd;
    /** The files the turn's edit calls named. */ edits?: TurnChange;
    /** The turn's items that can name GitLab items. */ gitlab?: Item[];
    /** The final reply's claims against the turn's record. */ stamps?: Stamp[];
    /** How the Thread's last turn ended early, said once: on this line. */ ending?: TurnEnding;
    id: string;
    agentId?: string;
    working: boolean;
    timing?: TurnTiming;
    /** When the turn ended: its recorded end, else its last reply's time. */ at?: string;
    summary: TurnSummary;
    entries: Entry[];
    ctx: RenderContext;
    /** The subagents the reply spawned: a chip in the details that opens their list in the agents sheet. */ subagents?: Subagent[];
    /** The reply's `task` calls, loaded or not. */ calls?: number;
    /** The reply's key (its message's id, "start" before any): the chip opens the sheet's list filtered to it. */ replyKey?: string;
    tones?: ReadonlyMap<string, IdentityTone>;
  }>) {
    // Item IDs are local to their agent; main-turn identities stay unchanged.
    const scope = agentId ? 'agent-turn' : 'turn';
    const scopedId = agentId ? encodeURIComponent(JSON.stringify([agentId, id])) : id;
    const [open, setOpen] = useDisclosure(`${scope}:${scopedId}`);
    const [opened, setOpened] = useState(open);
    const lineRef = useRef<HTMLDivElement>(null);
    const ledger = useReferenceLedger({
      id: `${scope}-${scopedId}`,
      sessionId: agentId ? undefined : ctx.sessionId,
      reply,
      end: end?.at,
    });
    const outcome = useTurnOutcome({ reply, end, edits, gitlab, replyActions: ctx.replyActions, anchorRef: lineRef });
    const { contradicted, unrecorded } = useReceipts(stamps);
    const locate = useLocateItem();
    const showTodos = useActions()?.todos;
    // The todo list the turn left, once it changed one: the work column shows its rows.
    const todo = !working && !agentId && timing?.todo?.total ? timing.todo : undefined;
    const lastCheck =
      !working && end && !agentId ? checkReceipt(entries.flatMap((e) => (e.item ? [e.item] : []))) : null;
    // A failed test run a contradicted claim already stamps is said once, by the stamp, which opens it too.
    const check =
      lastCheck && !(lastCheck.tone === 'error' && contradicted.some((s) => s.itemId === lastCheck.id))
        ? lastCheck
        : null;
    const domId = `${scope}-${scopedId}`;
    // How Fusion runs the turn, while it runs: in its details, which the live line opens.
    const fusion = useFusionRoute();
    const route = working && !agentId ? fusion : undefined;
    const timelineId = `${domId}-timeline`;
    const toggle = () => {
      setOpened(true);
      setOpen((o) => !o);
    };
    const toggleButton = useRef<HTMLButtonElement>(null);
    // The foot of open details folds them too: the line comes back into view, so a long list never has to be
    // scrolled back up to close, and focus returns to the line.
    const collapse = () => {
      toggleButton.current?.scrollIntoView({ block: 'nearest' });
      toggleButton.current?.focus({ preventScroll: true });
      setOpen(false);
    };
    // The live line gives way to the end line when the turn ends: keep keyboard focus with the line when the reader
    // was on it, without moving the viewport.
    const restoreFocus = useRef(false);
    const attach = useCallback((button: HTMLButtonElement | null) => {
      const previous = toggleButton.current;
      toggleButton.current = button;
      if (!button) {
        restoreFocus.current = !!previous && previous.ownerDocument.activeElement === previous;
      } else if (restoreFocus.current) {
        restoreFocus.current = false;
        if (button.ownerDocument.activeElement === button.ownerDocument.body) button.focus({ preventScroll: true });
      }
    }, []);

    const elapsed = working ? null : lineDuration(timing);
    const early = working ? undefined : earlyEnd(timing, ending);
    const details =
      summary.count > 0 ||
      subagents.length > 0 ||
      !!check ||
      !!ledger.summary ||
      contradicted.length + unrecorded.length > 0 ||
      !!outcome.chips ||
      !!todo ||
      !!timing?.output_tokens ||
      !!timing?.budget_wrap_at ||
      !!ending?.detail ||
      // The line cuts a long sentence: its details have all of it.
      !!ending?.sentence;
    const said = [
      early && `${early.word}${early.sentence ? `: ${early.sentence}` : ''}`,
      elapsed,
      outcome.files && outcome.filesLabel,
      contradicted.length > 0 && `${plural(contradicted.length, 'claim')} contradicted`,
      noReply && 'No reply',
    ].filter(Boolean) as string[];

    let line: ReactNode = null;
    if (working) {
      line = (
        <div
          id={domId}
          data-history-anchor={`turn-head-${id}`}
          data-history-items={JSON.stringify(entries.flatMap((entry) => (entry.item ? [entry.item.id] : [])))}
          className="flex min-w-0"
        >
          <LiveLine
            ref={attach}
            timing={timing}
            agent={!!agentId}
            open={open}
            controls={opened ? timelineId : undefined}
            onToggle={toggle}
          />
        </div>
      );
    } else if (said.length > 0 || details || outcome.actions) {
      // A turn with nothing to say still ends in its row when it has actions: copy and the menu show there on hover.
      const parts: ReactNode[] = [
        early && <Early key="early" early={early} />,
        elapsed && (
          <span key="time" className="shrink-0">
            {elapsed}
          </span>
        ),
        outcome.files && (
          <span key="files" className="relative z-[1] flex shrink-0">
            {outcome.files}
          </span>
        ),
        contradicted.length > 0 && (
          <span
            key="claims"
            className="shrink-0 text-error"
          >{`${plural(contradicted.length, 'claim')} contradicted`}</span>
        ),
        noReply && (
          <span key="none" className="shrink-0">
            No reply
          </span>
        ),
      ].filter(Boolean);
      // Nothing to say, but steps to open: a chevron alone would not say what it opens.
      if (!parts.length && details) parts.push(<span key="steps">Steps</span>);
      line = (
        <div
          ref={lineRef}
          id={domId}
          data-turn-end=""
          data-history-anchor={`turn-head-${id}`}
          data-history-items={JSON.stringify(entries.flatMap((entry) => (entry.item ? [entry.item.id] : [])))}
          className={END}
        >
          <span className="group/line relative flex min-w-0 items-center gap-1.5">
            {details && (
              <button
                ref={attach}
                type="button"
                data-turn-steps=""
                aria-expanded={open}
                aria-controls={opened ? timelineId : undefined}
                aria-label={`${said.join(', ')}${said.length ? '. ' : ''}Show this turn's details`}
                // It lies over the line, so the line's tips are its own.
                title={[early?.sentence, at && `Ended ${dateTime(at)}`].filter(Boolean).join('\n') || undefined}
                className={LINE_HIT}
                onClick={toggle}
              />
            )}
            {parts.flatMap((part, i) => [
              i > 0 && (
                <span key={`dot-${i}`} aria-hidden="true" className="pointer-events-none text-faint">
                  ·
                </span>
              ),
              part,
            ])}
            {details && (
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'pointer-events-none size-3 shrink-0 text-faint transition-transform duration-120 ease-app group-hover/line:text-ink',
                  open && 'rotate-z-90',
                )}
              />
            )}
          </span>
          {outcome.actions && (
            <span className="flex shrink-0 opacity-0 transition-opacity duration-100 group-hover/turn:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
              {outcome.actions}
            </span>
          )}
        </div>
      );
    }
    // The open call's step is the timeline's while it runs; the details mount on the first open only.
    const mountSteps = opened;
    return (
      <>
        {line}
        {outcome.reader}
        {mountSteps && (
          <Collapse open={open} appear className="-mt-3" inner="pt-2">
            <DetailVisibility open={open}>
              <div data-turn-details="" className="flex flex-col gap-2 pb-2 text-caption text-muted">
                {route && <p title={route.hint}>{route.text}</p>}
                {/* While the turn runs its files are not on a line yet: they open from here. */}
                {working && outcome.files && <p className="flex items-center gap-1.5">{outcome.files}</p>}
                {ending && (ending.sentence || ending.detail) && (
                  <div className="flex flex-col gap-1">
                    {ending.sentence && (
                      <p className={EARLY_TONE[ending.word]}>
                        {ending.sentence}
                        {ending.retry && <RetryIn retry={ending.retry} />}
                      </p>
                    )}
                    {ending.detail && <p className="m-0 break-words whitespace-pre-wrap">{ending.detail}</p>}
                  </div>
                )}
                <TurnFacts
                  summary={summary}
                  timing={working ? undefined : timing}
                  at={working ? undefined : at}
                  entries={entries}
                  agent={!!agentId}
                />
                {(check || todo || ledger.summary || subagents.length > 0 || outcome.chips) && (
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    {check && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className={cn(LINE_BUTTON, {
                          'text-success': check.tone === 'success',
                          'text-error': check.tone === 'error',
                          'text-warning': check.tone === 'warning',
                        })}
                        onClick={locate ? () => void locate(check.id) : undefined}
                        aria-label={`${check.text}. Show the command`}
                      >
                        {check.text}
                      </Button>
                    )}
                    {todo && showTodos && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className={LINE_BUTTON}
                        onClick={() => showTodos(timing!.id)}
                        aria-label={`Todos ${todo.done ?? 0} of ${todo.total} done in this turn. Show them`}
                      >
                        {`Todos ${todo.done ?? 0} of ${todo.total}`}
                      </Button>
                    )}
                    {subagents.length > 0 && (
                      <SubagentChip subagents={subagents} calls={calls} tones={tones} reply={replyKey} />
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
                        className={LINE_BUTTON}
                        onClick={ledger.toggle}
                      >
                        <span className="min-w-0 truncate">{ledger.summary}</span>
                        <ChevronRight
                          aria-hidden="true"
                          className={cn('size-3 shrink-0 text-faint', ledger.open && 'rotate-z-90')}
                        />
                      </Button>
                    )}
                    {outcome.chips}
                  </div>
                )}
                {ledger.list}
                <Receipts stamps={contradicted} />
                {unrecorded.length > 0 && <NoRecord stamps={unrecorded} />}
              </div>
              <Timeline id={timelineId} entries={entries} ctx={ctx} agentId={agentId} />
              {caption && reply && (
                <p data-history-anchor={reply.id} className="pb-2 text-caption text-muted">
                  {reply.text}
                </p>
              )}
            </DetailVisibility>
            <Button
              variant="ghost"
              size="xs"
              aria-controls={timelineId}
              className="mb-1 -ml-1.5 flex w-fit gap-1 font-normal text-muted pointer-coarse:min-h-11 [&_svg]:size-3"
              onClick={collapse}
            >
              <ChevronUp aria-hidden="true" />
              Collapse
            </Button>
          </Collapse>
        )}
      </>
    );
  },
  (a, b) => {
    // Its counts and its steps follow from its entries and these context fields alone; `summary` is rebuilt every render.
    return (
      a.id === b.id &&
      a.agentId === b.agentId &&
      a.working === b.working &&
      Object.is(a.ctx.liveSince, b.ctx.liveSince) &&
      a.timing === b.timing &&
      a.at === b.at &&
      sameList(a.subagents ?? NO_SUBAGENTS, b.subagents ?? NO_SUBAGENTS) &&
      a.calls === b.calls &&
      a.replyKey === b.replyKey &&
      sameTones(a.tones ?? NO_TONES, b.tones ?? NO_TONES, b.subagents ?? NO_SUBAGENTS) &&
      a.ctx.live === b.ctx.live &&
      a.ctx.sessionId === b.ctx.sessionId &&
      a.ctx.replyActions === b.ctx.replyActions &&
      a.ctx.approvals === b.ctx.approvals &&
      a.ctx.specHooks?.key === b.ctx.specHooks?.key &&
      streamingIn(a.entries, a.ctx.streamingId) === streamingIn(b.entries, b.ctx.streamingId) &&
      sameEntries(a.entries, b.entries) &&
      a.entries.every((e) => !e.item || a.ctx.subagentOf?.(e.item) === b.ctx.subagentOf?.(e.item)) &&
      a.reply === b.reply &&
      a.noReply === b.noReply &&
      a.caption === b.caption &&
      a.end === b.end &&
      a.edits === b.edits &&
      a.gitlab === b.gitlab &&
      a.stamps === b.stamps &&
      a.ending === b.ending
    );
  },
);

/**
 * The details' facts: what the turn did ("1 thought · 4 commands · 1 question answered", the failures in plain words),
 * then its time split and its waybill (tokens, model, cost, steps).
 */
function TurnFacts({
  summary,
  timing,
  at,
  entries,
  agent,
}: Readonly<{ summary: TurnSummary; timing?: TurnTiming; at?: string; entries: Entry[]; agent: boolean }>) {
  const uam = entries.some(({ item }) => item?.tool && !openCall(item.tool.status) && isUamCall(item.tool));
  const split = timing && completedDuration(timing) ? timeSplit(timing, entries) : '';
  const time = [split, at ? `ended ${dateTime(at)}` : ''].filter(Boolean).join(' · ');
  return (
    <>
      {summary.parts.length > 0 && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          {uam && <UamMark mono className="size-3.5" />}
          {summary.parts.map((p: SummaryPart, k) => {
            const reason = p.tone === 'error' ? ownerReason(p.reason) : undefined;
            return (
              <span key={k} className={cn(p.tone === 'error' && 'text-error')}>
                {k > 0 && (
                  <span aria-hidden="true" className="mr-1.5 text-faint">
                    ·
                  </span>
                )}
                {reason ? `${p.text}: ${reason}` : p.text}
              </span>
            );
          })}
        </p>
      )}
      {time && <p className="tabular-nums">{time[0].toUpperCase() + time.slice(1)}</p>}
      {/* The agent was told to wrap up near the budget: the reply's early stop has its reason here. */}
      {!agent && timing?.budget_wrap_at && (
        <p
          className="text-warning"
          title="uam told the agent to wrap up near the Thread's budget. Change it in Tools > Usage."
        >
          {`Budget: wrap-up at ${timing.budget_wrap_at}%`}
        </p>
      )}
      {!agent && timing?.output_tokens ? <TurnWaybill timing={timing} /> : null}
    </>
  );
}

/** An early end on the end line, in its tone: "Failed: <the cause and what to do>". A failure that is not retried is announced. */
function Early({ early }: Readonly<{ early: TurnEnding }>) {
  return (
    <span className={cn('min-w-0 truncate', EARLY_TONE[early.word])} title={early.sentence}>
      {early.word}
      {early.sentence && (
        <>
          {': '}
          <span role={early.alert ? 'alert' : undefined}>{early.sentence}</span>
          {early.retry && <RetryIn retry={early.retry} />}
        </>
      )}
    </span>
  );
}

/** " Retrying in 28s (1 of 3).", counted down each second on its own, so nothing around it draws again. */
function RetryIn({ retry }: Readonly<{ retry: NonNullable<TurnEnding['retry']> }>) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return ` ${retryText(retry, now)}.`;
}

/**
 * The line of a turn with nothing in it (DESIGN.md turn end): while it runs its live line ("Working" for a subagent);
 * ended, its time and, when it ended without a reply, "No reply". An early end says so, and what the provider said
 * waits in its details. Without a recorded duration it says "No reply" alone, or nothing.
 */
export function TurnStatus({
  working = false,
  main = false,
  timing,
  empty = false,
  ending,
}: Readonly<{
  working?: boolean;
  /** The Thread's own running turn, before anything of it landed: its live line, with the live step. */ main?: boolean;
  timing?: TurnTiming;
  /** The turn ended without a reply, a thought or a call. */ empty?: boolean;
  ending?: TurnEnding;
}>) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (working) return <LiveLine timing={timing} agent={!main} open={false} />;
  const elapsed = lineDuration(timing);
  const early = earlyEnd(timing, ending);
  const parts = [
    early && <Early key="early" early={early} />,
    elapsed && (
      <span key="time" className="shrink-0">
        {elapsed}
      </span>
    ),
    empty && (
      <span key="none" className="shrink-0">
        No reply
      </span>
    ),
  ].filter(Boolean);
  if (!parts.length) return null;
  const said = [early && `${early.word}${early.sentence ? `: ${early.sentence}` : ''}`, elapsed, empty && 'No reply']
    .filter(Boolean)
    .join(', ');
  const detail = [ending?.sentence, ending?.detail].filter(Boolean).join('\n');
  return (
    <div className="flex min-w-0 flex-col">
      <div data-turn-end="" className={cn(END, 'animate-fade-in')}>
        <span className="group/line relative flex min-w-0 items-center gap-1.5">
          {detail && (
            <button
              type="button"
              data-turn-steps=""
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              aria-label={`${said}. Show this turn's details`}
              className={LINE_HIT}
              onClick={() => setOpen((o) => !o)}
            />
          )}
          {parts.flatMap((part, i) => [
            i > 0 && (
              <span key={`dot-${i}`} aria-hidden="true" className="pointer-events-none text-faint">
                ·
              </span>
            ),
            part,
          ])}
          {detail && (
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'pointer-events-none size-3 shrink-0 text-faint transition-transform duration-120 ease-app group-hover/line:text-ink',
                open && 'rotate-z-90',
              )}
            />
          )}
        </span>
      </div>
      {open && (
        <p id={id} className="m-0 pt-1 text-caption break-words whitespace-pre-wrap text-muted">
          {detail}
        </p>
      )}
    </div>
  );
}
