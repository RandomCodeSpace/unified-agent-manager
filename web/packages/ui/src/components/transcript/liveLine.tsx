import { createContext, forwardRef, useContext, useEffect, useState } from 'react';
import type { SessionDetail, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { toolKind, uamCallText, uamToolWord } from '../../lib/transcript';
import { liveClock, liveLine } from '../StatusLine';
import { StepDots } from '../ui/spinner';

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

/** The Thread's live step, from the Task view; none outside it (a subagent's transcript, a test). */
export const LiveNowContext = createContext<LiveNow | null>(null);

const READS = new Set(['view', 'read', 'list']);
/** A command that runs tests: its line says "Running tests". */
const TESTS =
  /(?:^|[\s/])(?:test|tests|pytest|jest|vitest|mocha|rspec|phpunit|ctest)(?:\s|$)|\b(?:go|cargo|npm|pnpm|yarn|bun|dotnet|mvn|gradle) (?:run )?test\b/i;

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
    const kind = toolKind(tool);
    // Several reads at once are counted in the words ("Reading 3 files").
    if (READS.has(tool.toLowerCase()) && !live.phase.endsWith(arg || tool))
      return { verb: live.phase, since: live.since, tone: 'activity' };
    const verb = READS.has(tool.toLowerCase())
      ? 'Reading'
      : kind === 'file'
        ? 'Editing'
        : kind === 'search'
          ? 'Searching'
          : kind === 'command'
            ? TESTS.test(arg)
              ? 'Running tests'
              : 'Running'
            : 'Running';
    const detail =
      kind === 'command' || READS.has(tool.toLowerCase()) || kind === 'file'
        ? arg || tool
        : [tool, arg].filter(Boolean).join(' ');
    return { verb, detail: detail || undefined, mono: true, since: live.since, tone: 'activity' };
  }
  // The model at work, with or without its first token yet.
  if (live.phase === 'Thinking' || live.phase === 'Writing the reply' || live.phase === 'Waiting for the model')
    return { verb: 'Thinking', since: live.since ?? started, tone: 'activity' };
  return { verb: live.phase, detail: live.detail, since: live.since ?? started, tone: 'activity' };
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

/** Date.now(), again each second while `on`. */
function useSecond(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/**
 * The live line (DESIGN.md live line): the last row of the running turn, under the words the agent wrote. The step
 * dots, what runs in `activity`, the command or file in mono, the clock: "••• Running tests  go test ./internal/attach
 * 12s"; "Thinking 4s" while the model works without a tool. One row of fixed height that keeps its place while the
 * steps change, so nothing under or above it moves; it opens the steps so far. Only the clock repaints each second.
 */
export const LiveLine = forwardRef<
  HTMLButtonElement,
  Readonly<{
    timing?: TurnTiming;
    /** A subagent's transcript: no live step is known, it says "Working". */ agent?: boolean;
    open: boolean;
    controls?: string;
    onToggle?: () => void;
  }>
>(function LiveLine({ timing, agent = false, open, controls, onToggle }, ref) {
  const context = useContext(LiveNowContext);
  const now = agent ? null : context;
  const verb = now?.verb ?? (agent ? 'Working' : 'Thinking');
  const since = now?.since ?? (timing?.ended_at ? undefined : timing?.started_at);
  const tick = useSecond(!!since);
  const ms = since ? tick - Date.parse(since) : Number.NaN;
  const clock = Number.isFinite(ms) ? liveClock(ms) : '';
  const attention = now?.tone === 'attention';
  const body = (
    <>
      {attention ? (
        <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-attention" />
      ) : (
        <StepDots />
      )}
      <span className={cn('shrink-0', attention ? 'text-attention' : 'text-activity')}>{verb}</span>
      {now?.detail && (
        <span title={now.detail} className={cn('min-w-0 truncate text-body', now.mono && 'font-mono text-code-sm')}>
          {now.detail}
        </span>
      )}
      {clock && <span className="shrink-0 tabular-nums text-muted">{clock}</span>}
    </>
  );
  const className =
    'flex h-6 w-fit min-w-0 max-w-full items-center gap-2 text-caption whitespace-nowrap pointer-coarse:min-h-11';
  if (!onToggle)
    return (
      <div data-live-line="" className={className}>
        {body}
      </div>
    );
  return (
    <button
      ref={ref}
      type="button"
      data-live-line=""
      data-turn-steps=""
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`${[verb, now?.detail, clock].filter(Boolean).join(' ')}. Show the steps so far`}
      className={cn(className, '-mx-1 rounded-sm px-1 text-left hover:bg-fill')}
      onClick={onToggle}
    >
      {body}
    </button>
  );
});
