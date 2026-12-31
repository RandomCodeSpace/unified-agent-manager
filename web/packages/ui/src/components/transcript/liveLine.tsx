import { Duration } from '@nodaic/ui';
import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { SessionDetail, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { stepWords, uamCallParts, uamCallText, uamToolWord } from '../../lib/transcript';
import { liveLine } from '../StatusLine';

/**
 * What the running turn does now, for its live line: the words (`verb`, in `activity`), the command or file
 * (`detail`, in mono when `mono`) and when the step began (`since`). `tone` is `attention` while it waits on the owner.
 */
export interface LiveNow {
  verb: string;
  detail?: string;
  mono?: boolean;
  since?: string;
  tone: 'activity' | 'attention';
}

/** The live step: the Thread's from the Task view, a subagent's from its own view. */
const LiveNowContext = createContext<LiveNow | null>(null);
/** What the turn waits for from the owner ("Needs permission"), else null. Apart, because a turn's line needs only this. */
const LiveWaitContext = createContext<string | null>(null);

/** What the message field has of the running turn. */
interface Docked {
  now: LiveNow | null;
  /** Whether its steps are open. Null: the turn has none yet. */
  open: boolean | null;
  /** Where its steps are drawn while they are open: on the sheet of the field, over the live line. */
  sheet: HTMLElement | null;
}

/**
 * The live line of what the pane shows, for the message field, which has it as its top edge: it has one place however
 * long the conversation is and wherever the reader is in it. It stays outside React, so a new step draws only the field.
 * The turn on screen draws its own steps on the sheet that the field opens.
 */
export interface LiveDock {
  get: () => Docked;
  subscribe: (changed: () => void) => () => void;
  say: (now: LiveNow | null) => void;
  /** The turn on screen says whether its steps are open and how they open; returns how to take that back. */
  offerSteps: (open: boolean, setOpen: (open: boolean) => void) => () => void;
  openSteps: (open: boolean) => void;
  setSheet: (sheet: HTMLElement | null) => void;
  /** The thread is on screen, until the function that this returns: what its parts say as they go and come back waits. */
  shows: () => () => void;
}

function createLiveDock(): LiveDock {
  let docked: Docked = { now: null, open: null, sheet: null };
  let offer: { setOpen: (open: boolean) => void } | undefined;
  const watchers = new Set<() => void>();
  /** What was said while the thread is behind another one. */
  let held: Partial<Docked> | undefined;
  const change = (next: Partial<Docked>) => {
    if (held) held = { ...held, ...next };
    else {
      docked = { ...docked, ...next };
      for (const changed of watchers) changed();
    }
  };
  const has = () => ({ ...docked, ...held });
  return {
    get: () => docked,
    subscribe: (changed) => {
      watchers.add(changed);
      return () => void watchers.delete(changed);
    },
    say: (now) => {
      if (!sameLiveNow(has().now, now)) change({ now });
    },
    offerSteps: (isOpen, setOpen) => {
      const own = { setOpen };
      offer = own;
      if (has().open !== isOpen) change({ open: isOpen });
      return () => {
        // When only `isOpen` changed, the turn offers them again in the same moment.
        queueMicrotask(() => {
          if (offer !== own) return;
          offer = undefined;
          change({ open: null });
        });
      };
    },
    openSteps: (isOpen) => offer?.setOpen(isOpen),
    setSheet: (sheet) => {
      if (has().sheet !== sheet) change({ sheet });
    },
    shows: () => {
      const { now, open, sheet } = has();
      held = undefined;
      if (open !== docked.open || sheet !== docked.sheet || !sameLiveNow(docked.now, now)) change({ now, open, sheet });
      return () => {
        held = {};
      };
    },
  };
}

/** Where the live line goes. Without it (a turn in a panel), the line stands where its turn is. */
export const LivePlace = createContext<LiveDock | null>(null);

export function useLiveDock(): LiveDock {
  const [dock] = useState(createLiveDock);
  useLayoutEffect(() => dock.shows(), [dock]);
  return dock;
}

/** What the dock has now. */
export const useDocked = (dock: LiveDock) => useSyncExternalStore(dock.subscribe, dock.get, dock.get);

const NO_SUBSCRIBE = () => () => {};
/** Where a turn in the dock draws its open steps. */
export function useLiveSheet(dock: LiveDock | null) {
  const get = () => dock?.get().sheet ?? null;
  return useSyncExternalStore(dock?.subscribe ?? NO_SUBSCRIBE, get, get);
}

/** Says the step to the message field while this part is on screen. */
export function useSaysLive(now: LiveNow | null) {
  const dock = useContext(LivePlace);
  useLayoutEffect(() => dock?.say(now), [dock, now]);
  useLayoutEffect(() => () => dock?.say(null), [dock]);
}

export function LiveStep({ now, children }: Readonly<{ now: LiveNow | null; children: ReactNode }>) {
  useSaysLive(now);
  return (
    <LiveNowContext value={now}>
      <LiveWaitContext value={now?.tone === 'attention' ? now.verb : null}>{children}</LiveWaitContext>
    </LiveNowContext>
  );
}

/** The state of the line of a turn that goes on: at work, or waiting for the owner, which stands still. */
export function useLiveState() {
  const waits = useContext(LiveWaitContext);
  return waits === null ? ({ state: 'running' } as const) : ({ state: 'waiting', stateLabel: waits } as const);
}

const READS = new Set(['view', 'read', 'list']);
/**
 * The live step from what the service says the turn waits on (`liveLine`, which the status line used to show): a local
 * tool as its verb and its command or file, the model at work as "Thinking", a wait on the owner, on subagents, a
 * compaction or a Fusion review in their own words.
 */
export function liveNow(session: SessionDetail, compacting: boolean): LiveNow | null {
  const live = liveLine(session, compacting);
  // Until the new turn's timing comes, the last one is the turn before: its clock is not this turn's.
  const turn = session.turn_timings?.at(-1);
  const started = turn?.state === 'working' && !turn.ended_at ? turn.started_at : undefined;
  if (!live) return { verb: 'Thinking', since: started, tone: 'activity' };
  if (live.mark === 'you') return { verb: live.phase, detail: live.detail, since: live.since, tone: 'attention' };
  if (live.mark === 'ring') {
    const phase = session.turn_activity?.phase;
    const tool = phase?.tool ?? '';
    const arg = phase?.detail ?? '';
    if (live.uam || uamToolWord(tool, arg))
      return { verb: uamCallText(live.phase), since: live.since, tone: 'activity' };
    // Several reads at once are counted in the words ("Reading 3 files").
    if (READS.has(tool.toLowerCase()) && !live.phase.endsWith(arg || tool))
      return { verb: live.phase, since: live.since, tone: 'activity' };
    const { verb, what } = stepWords(tool, arg);
    return { verb, detail: what || undefined, mono: true, since: live.since, tone: 'activity' };
  }
  // The model at work, with or without its first token yet.
  if (live.phase === 'Thinking' || live.phase === 'Writing the reply' || live.phase === 'Waiting for the model')
    return { verb: 'Thinking', since: live.since ?? started, tone: 'activity' };
  return { verb: live.phase, detail: live.detail, since: live.since ?? started, tone: 'activity' };
}

/** A subagent's live step, from the words its row in Agents shows (`rowSummary`); null before its first step. */
export function agentNow(line: string): LiveNow | null {
  if (!line) return null;
  if (line.startsWith('Needs ')) return { verb: line, tone: 'attention' };
  const step = !uamCallParts(line) && /^(Running tests|Running|Reading|Editing|Searching) (.+)$/s.exec(line);
  return step
    ? { verb: step[1], detail: step[2], mono: true, tone: 'activity' }
    : { verb: uamCallText(line).replace(/…$/, ''), tone: 'activity' };
}

/** `a` again when it says the same as `b`, so the context keeps its value while a frame changes nothing it shows. */
export function sameLiveNow(a: LiveNow | null, b: LiveNow | null): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.verb === b.verb &&
      a.detail === b.detail &&
      a.mono === b.mono &&
      a.since === b.since &&
      a.tone === b.tone)
  );
}

/** The words of the live line (DESIGN.md live line): "Running tests go test ./internal/attach", "Thinking" while the model works without a tool, "Working" for a subagent until its first step is known. */
export function LiveDoing({ agent = false }: Readonly<{ agent?: boolean }>) {
  const now = useContext(LiveNowContext);
  const verb = now?.verb ?? (agent ? 'Working' : 'Thinking');
  return (
    <>
      {verb}
      {now?.detail && ' '}
      <LiveDetail className="ml-1" />
    </>
  );
}

/** The command or the file of the live step. */
export function LiveDetail({ className }: Readonly<{ className?: string }>) {
  const now = useContext(LiveNowContext);
  if (!now?.detail) return null;
  return (
    <span title={now.detail} className={cn('text-body', now.mono && 'font-mono text-caption', className)}>
      {now.detail}
    </span>
  );
}

/** How long the live step runs; only this draws again each second. */
export function LiveTime({ timing }: Readonly<{ timing?: TurnTiming }>) {
  const now = useContext(LiveNowContext);
  const since = now?.since ?? (timing?.ended_at ? undefined : timing?.started_at);
  return since && Number.isFinite(Date.parse(since)) ? <Duration since={since} /> : null;
}
