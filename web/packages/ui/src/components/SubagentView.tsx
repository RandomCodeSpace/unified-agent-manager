import { ArrowLeft, ChevronRight, Ellipsis, Square, Workflow } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { taskName, type Badge, type SessionDetail, type Subagent } from '../api';
import { PHONE_LINES, cn } from '../lib/cn';
import { awaitsUser } from '../lib/transcript';
import { subagentName as agentName } from '../lib/subagents';
import { BAR_ROW, BAR_BOX, ProjectBadge, STATE_LABELS, useMedia } from './common';
import { NOT_STOPPING, STATUS_LABEL, SubagentMark, Took, useActions, useScope } from './Subagents';
import { AgentTranscriptView } from './subagents/transcript';
import { StopSubagent } from './subagents/stop';
import { Button } from './ui/button';
import { PHONE } from './ui/dialog';
import { Menu, type ActionItem } from './ui/menu';
import { Tip } from './ui/tooltip';

/** A subagent's state as the bar's still fill (DESIGN.md subagent view): running blue, failed red, done green; the rest neutral. */

/** The subagents that spawned `s`, outermost first. */
function spawners(s: Subagent, all: readonly Subagent[]): Subagent[] {
  const out: Subagent[] = [];
  let at = s.parent_agent_id ? all.find((x) => x.id === s.parent_agent_id) : undefined;
  while (at && !out.includes(at)) {
    out.unshift(at);
    const parent = at.parent_agent_id;
    at = parent ? all.find((x) => x.id === parent) : undefined;
  }
  return out;
}

const threadName = (session: SessionDetail) => taskName(session) || 'this thread';
/** One glyph for every subagent level, in the trail's 16px identity box. */
const AgentGlyph = () => <Workflow aria-hidden="true" className="size-4 shrink-0 text-muted" />;
const SEP = <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-faint" />;
/**
 * A level above gives way first, down to its glyph: the name of the subagent on screen is the one to read. The factor is
 * this large because the name's own share must round to nothing: a fraction of a pixel less already cuts it with a "…".
 */
const YIELD = 'min-w-7 shrink-99999';
/** A crumb: a ghost `sm` Button, kept to its 6px inset and the `ui` regular weight. */
const CRUMB = `flex justify-start overflow-hidden px-1.5 font-normal pointer-coarse:min-h-11 ${YIELD}`;

/** Back to the Thread at the spawn point: the outermost spawner's call is in the Thread's conversation (Task `locate`). */
function useBack(s: Subagent, onBack: () => void): () => void {
  const actions = useActions();
  const subagents = useScope((d) => d.subagents) ?? [];
  const root = spawners(s, subagents)[0] ?? s;
  return () => {
    onBack();
    if (root.parent_tool_call_id) actions?.locate(root.parent_tool_call_id);
  };
}

/**
 * The Thread header's bar while a subagent fills the Conversation pane (DESIGN.md subagent view): ← and the trail
 * "Thread › spawners › subagent" at left, each crumb a way there; "type · time" and Stop (while it runs) at right.
 * The fill follows the subagent's state. On a phone the levels above it fold into a "…" menu and Stop is a glyph.
 */
export function SubagentBar({
  session,
  subagent: s,
  badge,
  leading,
  onBack,
}: Readonly<{ session: SessionDetail; subagent: Subagent; badge?: Badge; leading?: ReactNode; onBack: () => void }>) {
  const actions = useActions();
  const subagents = useScope((d) => d.subagents) ?? [];
  const task = useScope((d) => d.task);
  const stopping = useScope((d) => d.stops[s.id]) ?? NOT_STOPPING;
  const phone = useMedia(PHONE);
  const back = useBack(s, onBack);
  if (!actions || !task) return null;
  const chain = spawners(s, subagents);
  const name = threadName(session);
  // A request of its own waiting for the owner is the Thread's waiting state, in its word and tone.
  const ask = task.interactions.find((i) => i.agent_id === s.id && awaitsUser(i));
  const word = ask
    ? STATE_LABELS[ask.kind === 'permission' ? 'awaiting_permission' : 'awaiting_answer']
    : STATUS_LABEL[s.status];
  const levels: ActionItem[] = [
    { key: 'thread', label: name, icon: badge ? <ProjectBadge badge={badge} /> : undefined, onSelect: back },
    ...chain.map((a) => ({ key: a.id, label: agentName(a), icon: <Workflow />, onSelect: () => actions.show(a.id) })),
  ];
  return (
    <header className={BAR_ROW}>
      <div role="group" aria-label={`State: ${word}`} className={cn(BAR_BOX, '@container/bar')}>
        {/* A phone gives the drawer's toggle to ←: the Thread it returns to has it. */}
        {!phone && leading}
        <Tip label={`Back to ${name} · Esc`}>
          <Button
            size="icon"
            aria-label={`Back to ${name}`}
            // Beside the levels above on a phone: each hit area grows to the side that is free.
            className={cn(
              'shrink-0 text-muted',
              phone && 'pointer-coarse:after:-left-3.5 pointer-coarse:after:-right-1',
            )}
            onClick={back}
          >
            <ArrowLeft />
          </Button>
        </Tip>
        <nav aria-label="Trail" className="flex min-w-0 flex-1 items-center gap-1">
          {phone ? (
            <Menu.Root modal={false}>
              <Menu.Trigger
                render={
                  <Button
                    size="icon"
                    aria-label="Show the levels above"
                    className="shrink-0 text-muted pointer-coarse:after:left-0 pointer-coarse:after:-right-4"
                  />
                }
              >
                <Ellipsis />
              </Menu.Trigger>
              <Menu.Content align="start" className="max-w-72">
                <Menu.Actions items={levels} />
              </Menu.Content>
            </Menu.Root>
          ) : (
            <>
              <Tip label={`Back to ${name}, where it was spawned`}>
                <Button variant="ghost" size="sm" className={CRUMB} onClick={back}>
                  {badge && <ProjectBadge badge={badge} />}
                  <span className="min-w-0 max-w-64 truncate">{name}</span>
                </Button>
              </Tip>
              {chain.map((a) => (
                <span key={a.id} className={cn('flex items-center gap-1', YIELD, 'min-w-11')}>
                  {SEP}
                  <Button
                    variant="ghost"
                    size="sm"
                    className={CRUMB}
                    title={`Open ${agentName(a)}`}
                    onClick={() => actions.show(a.id)}
                  >
                    <AgentGlyph />
                    <span className="min-w-0 max-w-48 truncate">{agentName(a)}</span>
                  </Button>
                </span>
              ))}
            </>
          )}
          {SEP}
          <span
            aria-current="page"
            className="flex h-7 min-w-0 items-center gap-1.5 px-1.5 text-ui font-medium text-ink max-sm:h-auto max-sm:leading-[18px]"
          >
            {!phone && <AgentGlyph />}
            <span className={cn('truncate', PHONE_LINES)} title={agentName(s)}>
              {agentName(s)}
            </span>
            {phone && (
              <span className="flex size-4 shrink-0 items-center justify-center">
                <SubagentMark status={s.status} />
                <span className="sr-only">{word}</span>
              </span>
            )}
          </span>
        </nav>
        {!phone && (
          <span className="flex shrink-0 items-center gap-2 pr-1 text-caption text-muted">
            {/* Its state in a word: the mark and the word the agents sheet uses. */}
            <span className="flex items-center gap-1">
              <span className="flex size-4 items-center justify-center">
                <SubagentMark status={s.status} />
              </span>
              {word}
            </span>
            {/* A narrow bar gives this room to the name: the work column and the agents sheet have both. */}
            <span className="flex items-center gap-2 @max-2xl/bar:hidden">
              <span aria-hidden="true" className="text-faint">
                ·
              </span>
              {s.type && (
                <>
                  <span>{s.type}</span>
                  <span aria-hidden="true" className="text-faint">
                    ·
                  </span>
                </>
              )}
              <Took subagent={s} className="text-caption text-muted" />
            </span>
          </span>
        )}
        {/* The confirmed stop; a phone keeps its glyph, so the name keeps the room. */}
        {s.status === 'running' &&
          (phone ? (
            <Tip label={stopping.error ?? (stopping.requested ? 'Stop requested' : 'Stop this subagent')}>
              <Button
                size="icon"
                variant="secondary"
                aria-label={`Stop subagent ${agentName(s)}`}
                disabled={stopping.requested || stopping.busy}
                className="shrink-0"
                onClick={() => actions.stop(s)}
              >
                <Square className="!size-3" fill="currentColor" />
              </Button>
            </Tip>
          ) : (
            <StopSubagent session={task} subagent={s} stopping={stopping} onStop={() => actions.stop(s)} />
          ))}
      </div>
    </header>
  );
}

/**
 * A subagent in the Conversation pane, over the Thread's conversation (kept beneath, where it was): its transcript read
 * as a conversation (AgentTranscriptView). The strip's subagents section switches between them, as in the Thread.
 */
export function SubagentView({ session, subagent: s }: Readonly<{ session: SessionDetail; subagent: Subagent }>) {
  const subagents = useScope((d) => d.subagents) ?? [];
  const task = useScope((d) => d.task);
  const transcript = useScope((d) => d.agents[s.id]);
  const snapshotSeq = useScope((d) => d.snapshotSeq) ?? 0;
  const parent = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? ''));
  const seek = useScope((d) => (d.seek?.agent === s.id ? d.seek : null));
  const root = useRef<HTMLDivElement>(null);
  // The row that opened it is under the view now: the transcript takes the focus, so the keys scroll it at once.
  useLayoutEffect(() => {
    // No ring: the reader did not move there by keyboard.
    if (!root.current?.contains(document.activeElement))
      root.current?.querySelector<HTMLElement>('[role="region"]')?.focus({ preventScroll: true, focusVisible: false });
  }, [s.id]);
  if (!task) return null;
  const spawner = spawners(s, subagents).at(-1);
  return (
    <div ref={root} className="absolute inset-0 z-10 flex flex-col bg-canvas">
      <AgentTranscriptView
        key={s.id}
        name={agentName(s)}
        provider={task.provider}
        sessionId={task.id}
        workdir={task.workdir}
        subagent={s}
        interactions={task.interactions}
        transcript={transcript}
        snapshotSeq={snapshotSeq}
        parent={parent}
        spawner={spawner ? agentName(spawner) : threadName(session)}
        result={(s.status === 'completed' || s.status === 'idle') && !s.background ? parent?.tool?.output : undefined}
        seek={seek}
      />
    </div>
  );
}
