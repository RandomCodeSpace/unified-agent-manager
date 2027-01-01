import { Card, CopyButton } from '@nodaic/ui';
import { CornerUpLeft } from 'lucide-react';
import { use, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { Interaction, Item, Subagent } from '../../api';
import { GrowingTexts } from '../../lib/growing';
import type { AgentTranscript } from '../../state';
import { BodyNotice } from '../Details';
import { Markdown, Note, Skeleton } from '../common';
import { Transcript } from '../Transcript';
import { SaysLive, agentNow } from '../transcript/liveLine';
import { Button } from '../ui/button';
import { PanelSection } from '../ui/panel';
import { clock, rowSummary, useScope, type Seek } from '../Subagents';
import { useTranscript } from './useTranscript';
import { useWaitingMessages } from './waiting';

/**
 * One subagent's transcript as a conversation, in the Conversation pane (DESIGN.md subagent view):
 * what it was asked (by whom, when), its work, then its Result (or Error) as returned to its
 * spawner; a running one follows its end. Mounting loads it from the subagent route, after which live frames tagged with this
 * agent_id keep it current (frames during the fetch are buffered and replayed, see state/subagents.ts).
 * Reloads on every fresh snapshot to close any gap.
 */
export function AgentTranscriptView({
  opened,
  sessionId,
  workdir,
  subagent,
  interactions,
  transcript: held,
  snapshotSeq,
  result: returned,
  parent,
  name,
  spawner,
  seek,
}: Readonly<{
  /** Shared across agents while this pane stays open. */
  opened?: RefObject<boolean>;
  sessionId: string;
  workdir: string;
  subagent: Subagent;
  /** The Task's requests; this subagent's are those with its agent_id. */
  interactions: Interaction[];
  transcript: AgentTranscript | undefined;
  snapshotSeq: number;
  /** The `task` tool's output on the parent item, which is the subagent's result. */
  result?: string;
  parent?: Item;
  name: string;
  /** Who spawned it: the Thread's name or a subagent's, for "asked by" and "returned to". */
  spawner: string;
  /** A run picked in its Tools: show the first item at or after its start, paging to it if need be. */
  seek?: Seek | null;
}>) {
  const {
    scroller,
    conversation,
    memory,
    ready,
    detail,
    transcript,
    work,
    items,
    prompt,
    result,
    live,
    lost,
    visibleInteractions,
    readsParent,
    parentBody,
    parentAttach,
    parentRetry,
    older,
    newer,
    handlers,
    latest,
    reload,
  } = useTranscript({
    sessionId,
    subagent,
    interactions,
    transcript: held,
    snapshotSeq,
    result: returned,
    parent,
    seek,
  });
  // A compact transcript gets its words from the detail stream. Only the older stream fills the page's text sources.
  const texts = use(GrowingTexts);
  const root = useRef<HTMLDivElement>(null);
  // The first press opens the transcript for keyboard scrolling. Further presses in the list leave focus there.
  const alone = useRef(false);
  const seen = opened ?? alone;
  useLayoutEffect(() => {
    if (seen.current && document.activeElement !== document.body) return;
    seen.current = true;
    root.current?.querySelector('section')?.focus({ preventScroll: true, focusVisible: false });
  }, [ready, seen]);

  // Its live line names the step in the words its row in Agents shows.
  const summary = useScope((d) => rowSummary(d.summaries, subagent, d.task.interactions)) ?? '';
  const step = subagent.status === 'running' ? agentNow(summary) : null;
  const waiting = useWaitingMessages({ subagent, items, spawner, active: live && !detail.agent?.after });

  // Result: what went back, or how it ended without one; a failure's error is said here once, under Error.
  let outcome: ReactNode = null;
  if (subagent.status === 'failed') outcome = <p className="text-ui text-error">{subagent.error || 'Failed.'}</p>;
  else if (subagent.status === 'cancelled') outcome = <Note>{subagent.error || 'Stopped before it finished.'}</Note>;
  else if (result)
    outcome = (
      <div className="text-ui text-body">
        <Markdown size="reading" text={result} />
      </div>
    );
  // The notice belongs to a body on its way: a call never read (a background launch, a run not finished) has none.
  const parentNotice = detail.compact && readsParent && parentBody && (
    <div ref={parentAttach}>
      <BodyNotice body={parentBody} retry={parentRetry} />
    </div>
  );
  const ended = clock(subagent.ended_at);
  const pageError = older?.state === 'failed' || newer?.state === 'failed' ? undefined : detail.agent?.pageError;
  const start =
    pageError || lost || prompt ? (
      <div className="-mb-3 flex flex-col gap-4">
        {pageError && <Note tone="error">{pageError}</Note>}
        {lost && <Note role="status">That run is not in the retained transcript.</Note>}
        {prompt && (
          <p className="self-end text-caption text-muted">
            Asked by {spawner}
            {clock(prompt.time) && ` · ${clock(prompt.time)}`}
          </p>
        )}
      </div>
    ) : undefined;
  const nothing = !items.length && <Note>Nothing recorded yet.</Note>;
  const card = (outcome || parentNotice) && (
    <Card>
      <PanelSection
        label={subagent.status === 'failed' ? 'Error' : 'Result'}
        icon={<CornerUpLeft aria-hidden="true" className="size-3.5 text-muted" />}
        meta={
          subagent.status === 'cancelled'
            ? ended
            : [`${subagent.status === 'failed' ? 'to' : 'returned to'} ${spawner}`, ended].filter(Boolean).join(' · ')
        }
        action={result && <CopyButton text={result} label="Copy result" size="tiny" tone="neutral" />}
      >
        {outcome}
        {parentNotice}
      </PanelSection>
    </Card>
  );
  const end =
    nothing || waiting || card ? (
      <div className="flex flex-col gap-4 wrap-anywhere">
        {nothing}
        {waiting}
        {card}
      </div>
    ) : undefined;
  // Until it is here: the place of it, or the failure with Retry. Another element than the conversation, which starts at
  // the place of the last visit.
  const wait = transcript?.error ? (
    <>
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not load the transcript: {transcript.error}</span>
        <Button size="sm" variant="secondary" onClick={reload}>
          Retry
        </Button>
      </Note>
      {card}
    </>
  ) : (
    <Skeleton label="Loading the transcript…" rows={5} />
  );

  return (
    <div ref={root} className="grid min-h-0" {...handlers}>
      <SaysLive now={ready ? step : null} />
      <GrowingTexts value={detail.compact ? null : texts}>
        <Transcript
          key={ready ? 'here' : 'wait'}
          control={conversation}
          scroller={scroller}
          label={`Transcript of ${name}`}
          memory={ready ? memory : undefined}
          sessionId={sessionId}
          agentId={subagent.id}
          workdir={workdir}
          items={ready ? work : NO_ITEMS}
          identityItems={detail.agent?.index}
          interactions={visibleInteractions}
          subagents={NO_SUBAGENTS}
          live={live && !detail.agent?.after}
          working={live && !detail.agent?.after}
          older={ready ? older : undefined}
          newer={ready ? newer : undefined}
          start={ready ? start : <div className="flex flex-col gap-4">{wait}</div>}
          end={ready ? end : undefined}
          onLatest={detail.agent?.after ? latest : undefined}
        />
      </GrowingTexts>
    </div>
  );
}
const NO_ITEMS: Item[] = [];
const NO_SUBAGENTS: Subagent[] = [];
