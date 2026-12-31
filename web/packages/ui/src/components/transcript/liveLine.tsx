import { Duration } from '@nodaic/ui';
import { createContext, useContext, useState, type ReactNode } from 'react';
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

/**
 * Where the live line stands: the row directly over the message field (TaskDock), so it has one place however long the
 * conversation is and wherever the reader is in it. Without a place it stands where its turn is.
 */
export const LivePlace = createContext<HTMLElement | null>(null);

/** A new place for the live line, for the dock to show. Made once, so the line comes to it without another draw of the thread. */
export function useLivePlace(): HTMLElement {
  const [place] = useState(() => {
    const el = document.createElement('div');
    el.className = 'min-w-0 empty:hidden max-sm:basis-full';
    return el;
  });
  return place;
}

export function LiveStep({
  now,
  place,
  children,
}: Readonly<{
  now: LiveNow | null;
  /** Without it, the place around it stays. */ place?: HTMLElement;
  children: ReactNode;
}>) {
  const around = useContext(LivePlace);
  return (
    <LivePlace value={place ?? around}>
      <LiveNowContext value={now}>
        <LiveWaitContext value={now?.tone === 'attention' ? now.verb : null}>{children}</LiveWaitContext>
      </LiveNowContext>
    </LivePlace>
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
