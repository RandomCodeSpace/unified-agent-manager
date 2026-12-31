import { TurnLine } from '@nodaic/chat';
import { Text } from '@nodaic/ui';
import { ChevronRight, ChevronUp } from 'lucide-react';
import { memo, use, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Item, Subagent, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { checkReceipt } from '../../lib/receipts';
import { endsOf, type Entry, type TurnSummary } from '../../lib/transcript';
import { beganWords, threadName, threadWords, type ThreadNews } from '../../lib/transcript/news';
import {
  earlyEnd,
  inLine,
  lineDuration,
  sameEntries,
  sameList,
  streamingIn,
  type ReplyEnd,
  type StepContext,
  type TurnChange,
  type TurnEnding,
} from '../../lib/transcript/turns';
import { sameData, sameProps } from '../../lib/sameProps';
import { plural } from '../../lib/plural';
import { dateTime } from '../common';
import { useDisclosure } from '../Details';
import { NoRecord, Receipts, useReceipts } from '../Receipts';
import { useReferenceLedger } from '../References';
import { SubagentChip, useActions, useFusionRoute, useLocateItem } from '../Subagents';
import { TaskList } from '../taskActions';
import { TurnWaybill } from '../TurnWaybill';
import { Button } from '../ui/button';
import { uamText } from '../ui/uam';
import { Early, earlyState } from './earlyEnd';
import { LiveDetail, LiveDoing, LivePlace, LiveTime, useLiveState } from './liveLine';
import { NO_SUBAGENTS } from './shared';
import { Timeline } from './timeline';
import { TurnFacts, hasFacts } from './turnFacts';
import { FilesPart, useTurnOutcome } from './turnOutcome';

/**
 * One block: what of its turns stands in the answer, then its end line (or, while it runs, its live line). The words
 * and the line are one group: the shell's 12px gap holds them together.
 */
export function TurnShell({
  replyKey,
  live,
  head,
  children,
}: Readonly<{ replyKey: string; live: boolean; head: ReactNode; children: ReactNode }>) {
  return (
    <div data-reply={replyKey} className="flex flex-col gap-3">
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

/** A ghost Button in the details: its words start where the lines above and below it start. */
const LINE_BUTTON = { variant: 'ghost', size: 'xs', flush: true, className: 'min-w-0' } as const;

/** The words of a turn's line: the first is its time. `opens`: what its details are, so it says something in each case. */
function lineWords(parts: ReactNode[], opens: string | false): { time: ReactNode; more: ReactNode } {
  const said = parts.filter(Boolean);
  if (opens && !said.length) said.push(opens);
  const [time, ...rest] = said;
  return {
    time,
    more: rest.length > 0 && rest.flatMap((part, i) => (i ? [' · ', part] : [part])),
  };
}

const focusLine = (line: RefObject<HTMLElement | null>) =>
  line.current?.querySelector('button')?.focus({ preventScroll: true });

/** The live line leaves its place when the turn ends: the focus it had goes to the line that takes over in the conversation. */
function KeepsFocus({ line, children }: Readonly<{ line: RefObject<HTMLElement | null>; children: ReactNode }>) {
  useLayoutEffect(() => {
    const live = line.current;
    return () => {
      if (!live?.contains(document.activeElement)) return;
      requestAnimationFrame(() => focusLine(line));
    };
  }, [line]);
  return children;
}

/** What a press on the line does, for a screen reader: the button that the line is has no other name. */
const pressWords = (open: boolean, what: string) => `${open ? 'Hide' : 'Show'} ${what}`;

const NO_THREADS: readonly ThreadNews[] = [];
const NO_REPLIES: readonly string[] = [];

/** The items the turn's line stands for: its folded rows are found by them. */
const itemIds = (entries: Entry[]) =>
  JSON.stringify(entries.flatMap(({ item }) => (item ? endsOf(item).map((one) => one.id) : [])));

/**
 * A block's end (DESIGN.md turn end), or while it runs its live line, which stands over the message field (`LivePlace`). Ended, one row: "28m · 2 files +52 −3 ›".
 * The time its turns worked, without "Took"; the files only when they changed files, opening the changes; then, only because
 * the owner must know, the claims the record contradicts and an early end ("Stopped", "Interrupted", "Failed"); last, cut
 * where it does not fit, what news the details have: "6 subagents, 1 failed · 4 threads". An answer to another Thread is this
 * line alone: "Answered Write the preview docs · 18s ›". The rest of the line opens the details under it: the activity counts
 * and timeline, the time and token split, the test result, the todos the turn left, the claims, the side questions, the
 * subagents and the links. A block of several turns has a head of its own there for each (`inner`), which says when and why
 * it began, with its details open. Copy and the turn's menu end the row on hover, on focus and on touch.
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
    reply,
    noReply = false,
    caption,
    end,
    edits,
    changed,
    gitlab,
    early,
    ending,
    answered = false,
    threads = NO_THREADS,
    subagentsEnded = '',
    replies,
    away = 0,
    inner = false,
    children,
  }: Readonly<{
    /** The reply that ends the turn: the line copies it. */ reply?: Item;
    /** The turn ended without a reply of the main agent's. */ noReply?: boolean;
    /** A visual's short caption stays available in the turn's activity. */ caption?: boolean;
    /** The turn's end, once a reply ends it: its outcome and menu. */ end?: ReplyEnd;
    /** The files the turn's edit calls named. */ edits?: TurnChange;
    /** The turn whose captured changes the line tells of, when it is not the one of `end`; null for none. */ changed?: TurnTiming | null;
    /** The turn's items that can name GitLab items. */ gitlab?: Item[];
    /** How it ended early, said on this line. */ early?: TurnEnding;
    /** How the Thread's last turn ended early: the cause is in the details. */ ending?: TurnEnding;
    /** It answered other Threads, and nothing of it stands in the conversation. */ answered?: boolean;
    /** The other Threads that had news in it. */ threads?: readonly ThreadNews[];
    /** How many subagents ended in it, in words. */ subagentsEnded?: string;
    /** The replies whose claims it counts: that of `end`, without them. */ replies?: readonly string[];
    /** How many of its turns are on pages that are not loaded. */ away?: number;
    /** One turn in the details of its block: its details are open. */ inner?: boolean;
    /** The heads of its turns, when it has several: they are its details. */ children?: ReactNode;
    id: string;
    agentId?: string;
    working: boolean;
    timing?: TurnTiming;
    /** When the turn ended: its recorded end, else its last reply's time. */ at?: string;
    summary: TurnSummary;
    entries: Entry[];
    ctx: StepContext;
    /** The subagents the reply spawned: a chip in the details that opens their list in the agents sheet. */ subagents?: Subagent[];
    /** The reply's `task` calls, loaded or not. */ calls?: number;
    /** The reply's key (its message's id, "start" before any): the chip opens the sheet's list filtered to it. */ replyKey?: string;
  }>) {
    // Item IDs are local to their agent; main-turn identities stay unchanged.
    const scope = agentId ? 'agent-turn' : inner ? 'block-turn' : 'turn';
    const scopedId = agentId ? encodeURIComponent(JSON.stringify([agentId, id])) : id;
    const [open, setOpen] = useDisclosure(`${scope}:${scopedId}`);
    const liveState = useLiveState();
    const lineRef = useRef<HTMLDivElement>(null);
    // While the turn runs its line stands over the message field, and its steps open here, at the end of the conversation.
    const place = use(LivePlace);
    const docked = working && !inner ? place : null;
    const stepsRef = useRef<HTMLDivElement>(null);
    const ledger = useReferenceLedger({
      id: `${scope}-${scopedId}`,
      sessionId: agentId ? undefined : ctx.sessionId,
      reply,
      end: end?.at,
    });
    // In the details of a block the step that tells why a turn began is the head of that turn. Without one, words are.
    const first = !inner
      ? undefined
      : entries.find(({ item }) => item && item.id === ctx.began?.id && ctx.notes?.has(item));
    const outcome = useTurnOutcome({
      reply,
      end,
      edits,
      changed,
      gitlab,
      replyActions: ctx.replyActions,
      // On a phone the row of another thread has its words and its time alone.
      copyClass: first && 'max-sm:hidden',
      anchorRef: lineRef,
    });
    // Judged again when the turn's end moves or a subagent of it ends: its calls are part of the record.
    const { contradicted, unrecorded } = useReceipts(
      ctx.sessionId,
      working || agentId ? NO_REPLIES : (replies ?? (end && reply?.text ? [reply.id] : NO_REPLIES)),
      `${at}:${entries.length}:${subagents.map((s) => s.status).join()}`,
    );
    const locate = useLocateItem();
    const showTodos = useActions()?.todos;
    // The todo list the turn left, once it changed one: the work column shows its rows.
    const todo = !working && !agentId && timing?.todo?.total ? timing.todo : undefined;
    const lastCheck =
      !working && end && !agentId ? checkReceipt(entries.flatMap((e) => (e.item ? [e.item] : []))) : null;
    // A failed test run a contradicted claim already stamps is said once, by the stamp, which opens it too.
    const check =
      lastCheck && !(lastCheck.tone === 'error' && contradicted.some((s) => s.item_id === lastCheck.id))
        ? lastCheck
        : null;
    const domId = `${scope}-${scopedId}`;
    // How Fusion runs the turn, while it runs: in its details, which the live line opens.
    const fusion = useFusionRoute();
    const route = working && !agentId ? fusion : undefined;
    const timelineId = `${domId}-timeline`;
    // The foot of open details folds them too: the line comes back into view, so a long list never has to be
    // scrolled back up to close, and focus returns to the line.
    const collapse = () => {
      const line = lineRef.current?.querySelector('button');
      line?.scrollIntoView({ block: 'nearest' });
      line?.focus({ preventScroll: true });
      setOpen(false);
    };
    // The steps open right over the line, at the end of the conversation: a reader further up is taken there.
    const openAtEnd = (next: boolean) => {
      setOpen(next);
      if (next) requestAnimationFrame(() => stepsRef.current?.scrollIntoView({ block: 'end' }));
    };

    const elapsed = working ? null : lineDuration(timing);
    // Only a line that names another Thread follows the names in the list.
    const [thread, ...more] = threads;
    const sessions = (thread && !more.length) || (inner && ctx.began) ? use(TaskList).sessions : [];
    const counted = thread && more.length > 0 && `${threads.length} threads`;
    const asked = answered && thread && (counted || threadName(sessions, thread.id, thread.name));
    const reason =
      inner && !first && (ctx.began ? beganWords(ctx.began, sessions) : replyKey !== 'start' && 'Your message');
    const news = !asked && thread && (counted || threadWords(thread, sessions));
    const details =
      !!children ||
      summary.count > 0 ||
      subagents.length > 0 ||
      !!check ||
      !!ledger.summary ||
      contradicted.length + unrecorded.length > 0 ||
      !!outcome.chips ||
      !!todo ||
      !!timing?.output_tokens ||
      !!timing?.budget_wrap_at ||
      !!ending?.detail;
    // An early end says enough.
    const silent = noReply && !early;
    // Its own details are always open: no button.
    const opens = details && !inner;
    const parts = [
      early?.sentence && inLine(early) && (
        <Text key="cause" as="span" size="s" tone="danger">
          Failed: <span role={early.alert ? 'alert' : undefined}>{early.sentence}</span>
        </Text>
      ),
      asked && `Answered ${asked}`,
      reason && uamText(reason),
      !first && elapsed,
      contradicted.length > 0 && (
        <Text key="claims" as="span" size="s" tone="danger">
          {`${plural(contradicted.length, 'claim')} contradicted`}
        </Text>
      ),
      silent && 'No reply',
      subagentsEnded,
      news,
    ];
    const says = parts.some(Boolean);
    const words = lineWords(parts, opens && 'Steps');
    const cause = early?.sentence && !inLine(early) && <Early early={early} />;
    // A turn with nothing to say still ends in its line when it has actions: copy and the menu show there on hover.
    const shows = first
      ? early || outcome.files || contradicted.length > 0 || silent
      : says || early || outcome.files || details || outcome.actions;
    const told = {
      summary,
      timing: working ? undefined : timing,
      at: working || inner ? undefined : at,
      entries,
      agent: !!agentId,
    };
    const left = !!check || !!todo || !!ledger.summary || subagents.length > 0 || !!outcome.chips;
    const facts = (left || contradicted.length + unrecorded.length > 0 || hasFacts(told) || !inner) && (
      <div data-turn-details="" className="flex flex-col gap-2 pb-2 text-caption text-muted empty:hidden">
        {route && <p title={route.hint}>{route.text}</p>}
        {/* While the turn runs its files are not on a line yet: they open from here. */}
        {working && !children && outcome.files && (
          <p className="flex items-center">
            <FilesPart {...outcome.files} />
          </p>
        )}
        {ending?.detail && <p className="break-words whitespace-pre-wrap">{ending.detail}</p>}
        {children ? (
          <>
            {!working && timing?.output_tokens ? <TurnWaybill timing={timing} /> : null}
            {away > 0 && <p>{`${plural(away, 'more turn')} not loaded yet.`}</p>}
          </>
        ) : (
          <>
            <TurnFacts {...told} />
            {left && (
              <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
                {check && (
                  <Button
                    {...LINE_BUTTON}
                    tone={check.tone === 'error' ? 'danger' : check.tone === 'muted' ? 'neutral' : check.tone}
                    onClick={locate ? () => void locate(check.id) : undefined}
                    aria-label={`${check.text}. Show the command`}
                  >
                    {check.text}
                  </Button>
                )}
                {todo && showTodos && (
                  <Button
                    {...LINE_BUTTON}
                    tone="neutral"
                    onClick={() => showTodos(timing!.id)}
                    aria-label={`Todos ${todo.done ?? 0} of ${todo.total} done in this turn. Show them`}
                  >
                    {`Todos ${todo.done ?? 0} of ${todo.total}`}
                  </Button>
                )}
                {subagents.length > 0 && <SubagentChip subagents={subagents} calls={calls} reply={replyKey} />}
                {ledger.summary && (
                  <Button
                    {...LINE_BUTTON}
                    data-turn-references=""
                    aria-expanded={ledger.open}
                    aria-controls={ledger.opened ? ledger.listId : undefined}
                    title={ledger.summary}
                    aria-label={`${ledger.summary.replaceAll(' · ', ', ')}. Show the references this reply cites`}
                    tone="neutral"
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
            {unrecorded.length > 0 && <NoRecord stamps={unrecorded} className="-mx-1.5" />}
          </>
        )}
      </div>
    );
    const where = {
      id: domId,
      'data-turn-steps': working || opens ? '' : undefined,
      'data-history-anchor': inner ? undefined : `turn-head-${id}`,
      'data-history-items': inner ? undefined : itemIds(entries),
    };
    const detail = () => (
      <>
        {facts}
        {steps}
        {children && (
          <div id={timelineId} className="flex flex-col">
            {children}
          </div>
        )}
        <Button {...LINE_BUTTON} tone="neutral" onClick={collapse}>
          <ChevronUp aria-hidden="true" />
          Collapse
        </Button>
      </>
    );
    const live = {
      ref: lineRef,
      'data-live-line': '',
      ...liveState,
      doing: <LiveDoing agent={!!agentId} />,
      pressLabel: pressWords(open, 'the steps so far'),
      time: <LiveTime timing={timing} />,
      open,
      onOpenChange: setOpen,
      children: liveState.state === 'waiting' && <LiveDetail />,
    };
    let line: ReactNode;
    if (working) line = docked ? null : <TurnLine {...where} {...live} detail={detail} />;
    else if (shows)
      line = (
        <TurnLine
          ref={lineRef}
          {...where}
          data-turn-end={inner ? undefined : ''}
          title={opens && at ? `Ended ${dateTime(at)}` : undefined}
          {...earlyState(early)}
          pressLabel={pressWords(open, "this turn's details")}
          time={words.time}
          changes={outcome.files}
          actions={!first && outcome.actions}
          open={open}
          onOpenChange={setOpen}
          detail={opens && detail}
        >
          {words.more}
        </TurnLine>
      );
    const steps = !children && (
      <>
        <Timeline
          id={timelineId}
          entries={first ? [first, ...entries.filter((entry) => entry !== first)] : entries}
          ctx={ctx}
          agentId={agentId}
          head={
            first && {
              time: elapsed,
              actions: outcome.actions,
              below: (line || facts) && (
                <>
                  {line}
                  {facts}
                </>
              ),
            }
          }
        />
        {caption && reply && (
          <p data-history-anchor={reply.id} className="pb-2 text-caption text-muted">
            {reply.text}
          </p>
        )}
      </>
    );
    // Its steps are drawn here, not by the line, so it comes after them.
    if (docked)
      line = (
        <>
          <div ref={stepsRef} {...where}>
            {open && detail()}
          </div>
          {createPortal(
            <KeepsFocus line={lineRef}>
              <TurnLine {...live} data-steps-in={domId} detailPlace="elsewhere" onOpenChange={openAtEnd} />
            </KeepsFocus>,
            docked,
          )}
        </>
      );
    if (inner)
      return (
        <div
          ref={first ? lineRef : undefined}
          data-turn-inner={replyKey}
          data-history-anchor={`turn-part-${id}`}
          data-history-items={itemIds(entries)}
          className="flex flex-col gap-1"
        >
          {!first && line}
          {outcome.reader}
          {!first && facts}
          {steps}
        </div>
      );
    return (
      <>
        {/* The cause and the way to the steps belong together. */}
        {(cause || line) && (
          <div className="flex flex-col">
            {cause}
            {line}
          </div>
        )}
        {outcome.reader}
      </>
    );
  },
  (a, b) =>
    sameProps(a, b, {
      entries: sameEntries,
      // What it says, whatever it was counted from.
      summary: sameData,
      subagents: (x = NO_SUBAGENTS, y = NO_SUBAGENTS) => sameList(x, y),
      early: sameData,
      threads: sameData,
      ctx: (x, y) =>
        sameProps(x, y, {
          began: sameData,
          peers: (m, n) => a.entries.every(({ item }) => item?.kind !== 'user' || m?.get(item.id) === n?.get(item.id)),
          streamingId: (m, n) => streamingIn(a.entries, m) === streamingIn(b.entries, n),
          subagentOf: (m, n) => a.entries.every((e) => !e.item || m?.(e.item) === n?.(e.item)),
          notes: (m, n) => sameList([...(m ?? [])], [...(n ?? [])]),
        }),
    }),
);

/**
 * The line of a turn with nothing in it (DESIGN.md turn end): while it runs what it does now ("Working" for a subagent);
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
  const liveState = useLiveState();
  const place = use(LivePlace);
  if (working) {
    const line = (
      <TurnLine
        data-live-line=""
        {...liveState}
        doing={<LiveDoing agent={!main} />}
        time={<LiveTime timing={timing} />}
      >
        {liveState.state === 'waiting' && <LiveDetail />}
      </TurnLine>
    );
    return place ? createPortal(line, place) : line;
  }
  const early = earlyEnd(timing, ending);
  const elapsed = lineDuration(timing);
  if (!elapsed && !early && !empty) return null;
  const { time, more } = lineWords([elapsed, empty && !early && 'No reply'], !!ending?.detail && 'Details');
  return (
    <div className="flex flex-col">
      {early?.sentence && <Early early={early} />}
      {(elapsed || !early?.sentence || ending?.detail) && (
        <TurnLine
          data-turn-end=""
          {...earlyState(early)}
          time={time}
          pressLabel={pressWords(open, "this turn's details")}
          open={open}
          onOpenChange={setOpen}
          detail={!!ending?.detail && (() => <p className="break-words whitespace-pre-wrap">{ending.detail}</p>)}
        >
          {more}
        </TurnLine>
      )}
    </div>
  );
}
