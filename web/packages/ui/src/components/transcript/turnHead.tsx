import { ChevronRight, ChevronUp } from 'lucide-react';
import { memo, use, useCallback, useId, useRef, useState, type ReactNode } from 'react';
import type { Item, Subagent, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { checkReceipt } from '../../lib/receipts';
import { endsOf, type Entry, type TurnSummary } from '../../lib/transcript';
import { sameData, sameProps } from '../../lib/sameProps';
import { plural } from '../../lib/plural';
import { dateTime } from '../common';
import { DetailVisibility, useDisclosure } from '../Details';
import { NoRecord, Receipts, useReceipts } from '../Receipts';
import { useReferenceLedger } from '../References';
import { SubagentChip, useActions, useFusionRoute, useLocateItem } from '../Subagents';
import { TaskList } from '../taskActions';
import { TurnWaybill } from '../TurnWaybill';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { uamText } from '../ui/uam';
import { threadName } from './arrivals';
import { EARLY_TONE, Early, RetryIn, earlyEnd } from './earlyEnd';
import { LiveLine } from './liveLine';
import { beganWords, threadWords, type ThreadNews } from './news';
import {
  NO_SUBAGENTS,
  sameEntries,
  sameList,
  streamingIn,
  type ReplyEnd,
  type StepContext,
  type TurnChange,
  type TurnEnding,
} from './shared';
import { Timeline } from './timeline';
import { TurnFacts, lineDuration } from './turnFacts';
import { useTurnOutcome } from './turnOutcome';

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
  'flex h-6 min-w-0 max-w-full items-center max-sm:h-auto max-sm:min-h-6 gap-2 pointer-coarse:gap-3.5 text-caption tabular-nums text-muted whitespace-nowrap';
/** A ghost `xs` Button inside the end line, kept to the caption line's 20px; its hit area reaches past the line. */
const LINE_BUTTON =
  '-mx-1 h-5 min-w-0 gap-1 px-1 font-normal text-muted hover:text-ink aria-expanded:text-ink pointer-coarse:after:-inset-y-3 [&_svg]:size-3';

/** Copy and the turn's menu: on hover, on focus and on touch. */
const ACTIONS =
  'flex shrink-0 opacity-0 transition-opacity duration-100 group-hover/turn:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100';

/** The button over the end line's words; on a coarse pointer 44px high, and out to the pane's edge, so a line of only "<1s" is wide enough. */
const LINE_HIT =
  'absolute -inset-x-1 inset-y-0 rounded-sm pointer-coarse:inset-y-[calc(50%-22px)] pointer-coarse:-left-3';

const NO_THREADS: readonly ThreadNews[] = [];
const NO_REPLIES: readonly string[] = [];

/** The items the turn's line stands for: its folded rows are found by them. */
const itemIds = (entries: Entry[]) =>
  JSON.stringify(entries.flatMap(({ item }) => (item ? endsOf(item).map((one) => one.id) : [])));

/**
 * A block's end (DESIGN.md turn end), or while it runs its live line (`LiveLine`). Ended, one row: "28m · 2 files +52 −3 ›".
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
    const [opened, setOpened] = useState(open);
    const lineRef = useRef<HTMLDivElement>(null);
    const ledger = useReferenceLedger({
      id: `${scope}-${scopedId}`,
      sessionId: agentId ? undefined : ctx.sessionId,
      reply,
      end: end?.at,
    });
    const outcome = useTurnOutcome({
      reply,
      end,
      edits,
      changed,
      gitlab,
      replyActions: ctx.replyActions,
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
    // Only a line that names another Thread follows the names in the list.
    const [thread, ...more] = threads;
    const sessions = (thread && !more.length) || (inner && ctx.began) ? use(TaskList).sessions : [];
    const counted = thread && more.length > 0 && `${threads.length} threads`;
    const asked = answered && thread && (counted || threadName(sessions, thread.id, thread.name));
    // In the details of a block the step that tells why a turn began is the head of that turn. Without one, words are.
    const first = !inner
      ? undefined
      : entries.find(({ item }) => item && item.id === ctx.began?.id && ctx.notes?.has(item));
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
      !!ending?.detail ||
      // The line cuts a long sentence: its details have all of it.
      !!ending?.sentence;
    const said = [
      early && `${early.word}${early.sentence ? `: ${early.sentence}` : ''}`,
      asked && `Answered ${asked}`,
      reason,
      elapsed,
      outcome.files && outcome.filesLabel,
      contradicted.length > 0 && `${plural(contradicted.length, 'claim')} contradicted`,
      noReply && 'No reply',
      subagentsEnded,
      news,
    ].filter(Boolean) as string[];
    // Its own details are always open: no button.
    const opens = details && !inner;
    // The button that opens the details says these words.
    const once = opens || undefined;

    let line: ReactNode = null;
    if (working) {
      line = (
        <div
          id={domId}
          data-history-anchor={`turn-head-${id}`}
          data-history-items={itemIds(entries)}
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
    } else if (
      first ? early || outcome.files || contradicted.length || noReply : said.length || details || outcome.actions
    ) {
      // A turn with nothing to say still ends in its row when it has actions: copy and the menu show there on hover.
      const parts: ReactNode[] = [
        early && <Early key="early" early={early} />,
        asked && (
          <span key="answered" aria-hidden={once} className="min-w-0 truncate">
            Answered <span className="text-body">{asked}</span>
          </span>
        ),
        reason && (
          <span key="reason" className="min-w-0 truncate text-body">
            {uamText(reason)}
          </span>
        ),
        // A finger needs room for the details beside the files' own press, also after a turn of one second.
        !first && elapsed && (
          <span key="time" aria-hidden={once} className="shrink-0 pointer-coarse:min-w-6">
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
            aria-hidden={once}
            className="shrink-0 text-error"
          >{`${plural(contradicted.length, 'claim')} contradicted`}</span>
        ),
        noReply && (
          <span key="none" aria-hidden={once} className="shrink-0">
            No reply
          </span>
        ),
        subagentsEnded && (
          <span key="subagents" data-turn-news="" aria-hidden={once} className="min-w-0 truncate">
            {subagentsEnded}
          </span>
        ),
        // Cut before the rest of the line is.
        news && (
          <span key="threads" data-turn-news="" aria-hidden={once} className="min-w-0 shrink-1000 truncate">
            {news}
          </span>
        ),
      ].filter(Boolean);
      // Nothing to say, but steps to open: a chevron alone would not say what it opens.
      if (!parts.length && opens) parts.push(<span key="steps">Steps</span>);
      line = (
        <div
          ref={lineRef}
          id={domId}
          data-turn-end={inner ? undefined : ''}
          data-history-anchor={inner ? undefined : `turn-head-${id}`}
          data-history-items={inner ? undefined : itemIds(entries)}
          className={END}
        >
          <span className="group/line relative flex min-w-0 items-center gap-1.5">
            {opens && (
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
            {opens && (
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'pointer-events-none size-3 shrink-0 text-faint transition-transform duration-120 ease-app group-hover/line:text-ink',
                  open && 'rotate-z-90',
                )}
              />
            )}
          </span>
          {!first && outcome.actions && <span className={ACTIONS}>{outcome.actions}</span>}
        </div>
      );
    }
    const facts = (
      <div data-turn-details="" className="flex flex-col gap-2 pb-2 text-caption text-muted empty:hidden">
        {route && <p title={route.hint}>{route.text}</p>}
        {/* While the turn runs its files are not on a line yet: they open from here. */}
        {working && !children && outcome.files && <p className="flex items-center gap-1.5">{outcome.files}</p>}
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
        {children ? (
          <>
            {!working && timing?.output_tokens ? <TurnWaybill timing={timing} /> : null}
            {away > 0 && <p>{`${plural(away, 'more turn')} not loaded yet.`}</p>}
          </>
        ) : (
          <>
            <TurnFacts
              summary={summary}
              timing={working ? undefined : timing}
              at={working || inner ? undefined : at}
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
                {subagents.length > 0 && <SubagentChip subagents={subagents} calls={calls} reply={replyKey} />}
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
          </>
        )}
      </div>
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
              end: (
                <span className="relative flex items-center gap-2">
                  {/* Over the end of the words, so a row has no empty place for them. */}
                  <span
                    className={cn(
                      ACTIONS,
                      'pointer-fine:absolute pointer-fine:right-full pointer-fine:bg-canvas pointer-fine:px-2',
                    )}
                  >
                    {outcome.actions}
                  </span>
                  {elapsed}
                </span>
              ),
              under: (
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
    if (inner)
      return (
        <div
          ref={first ? lineRef : undefined}
          data-turn-inner={replyKey}
          data-history-anchor={`turn-part-${id}`}
          data-history-items={itemIds(entries)}
          className="group/turn flex flex-col gap-1"
        >
          {!first && line}
          {outcome.reader}
          {!first && facts}
          {steps}
        </div>
      );
    return (
      <>
        {line}
        {outcome.reader}
        {/* The open call's step is the timeline's while it runs; the details mount on the first open only. */}
        {opened && (
          <Collapse open={open} appear className="-mt-3" inner="pt-2">
            <DetailVisibility open={open}>
              {facts}
              {steps}
              {children && (
                <div id={timelineId} className="flex flex-col">
                  {children}
                </div>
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
