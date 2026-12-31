import { Conversation } from '@nodaic/chat';
import { Card, CopyButton } from '@nodaic/ui';
import { HistoryAnchor } from '../HistoryAnchor';
import { BodyNotice } from '../Details';
import { CornerUpLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Interaction, Item, Subagent } from '../../api';
import { cn } from '../../lib/cn';
import type { AgentTranscript } from '../../state';
import { Markdown, Note, Skeleton, Spinner } from '../common';
import { AgentItems } from '../Transcript';
import { LiveStep, agentNow } from '../transcript/liveLine';
import { Button } from '../ui/button';
import { PanelSection } from '../ui/panel';
import { clock, rowSummary, useScope, type Seek } from '../Subagents';
import { useTranscript } from './useTranscript';
import { WaitingMessages } from './waiting';

/**
 * One subagent's transcript as a conversation, in the Conversation pane (DESIGN.md subagent view):
 * what it was asked (by whom, when), its work, then its Result (or Error) as returned to its
 * spawner; a running one follows its end. Mounting loads it from the subagent route, after which live frames tagged with this
 * agent_id keep it current (frames during the fetch are buffered and replayed, see state/subagents.ts).
 * Reloads on every fresh snapshot to close any gap.
 */
export function AgentTranscriptView({
  sessionId,
  provider,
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
  sessionId: string;
  provider: string;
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
    detail,
    transcript,
    items,
    work,
    prompt,
    result,
    live,
    returning,
    lost,
    windowReset,
    visibleInteractions,
    readsParent,
    parentBody,
    parentAttach,
    parentRetry,
    onScroll,
    onWheel,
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
  // Its live line names the step in the words its row in Agents shows, until it ends: then they are its result.
  const summary = useScope((d) => rowSummary(d.summaries, subagent, d.task.interactions)) ?? '';
  const step = subagent.status === 'running' ? agentNow(summary) : null;

  // The transcript: a skeleton until it is here, the failure with Retry, or the rows.
  let body: ReactNode;
  if ((!transcript || transcript.loading) && items.length === 0) {
    body = <Skeleton label="Loading the transcript…" rows={5} />;
  } else if (transcript?.error) {
    body = (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not load the transcript: {transcript.error}</span>
        <Button size="sm" variant="secondary" onClick={reload}>
          Retry
        </Button>
      </Note>
    );
  } else {
    body = (
      <>
        <HistoryAnchor
          scroller={scroller}
          firstItem={items[0]?.id ?? ''}
          lastItem={items.at(-1)?.id}
          itemIds={detail.compact ? items.map((item) => item.id) : undefined}
          knownIds={detail.agent?.index?.map((item) => item.id)}
          resetKey={`${detail.store?.value.epoch}:${windowReset}`}
          className={cn('flex flex-col gap-4', returning && 'invisible')}
        >
          <LiveStep now={step}>
            <AgentItems
              sessionId={sessionId}
              provider={provider}
              workdir={workdir}
              agentId={subagent.id}
              items={work}
              identityItems={detail.agent?.index}
              interactions={visibleInteractions}
              live={live && !detail.agent?.after}
            />
          </LiveStep>
        </HistoryAnchor>
        {items.length === 0 && <Note>Nothing recorded yet.</Note>}
      </>
    );
  }

  // Result: what went back, or how it ended without one; a failure's error is said here once, under Error.
  let outcome: ReactNode = null;
  if (subagent.status === 'failed') outcome = <p className="text-ui text-error">{subagent.error || 'Failed.'}</p>;
  else if (subagent.status === 'cancelled') outcome = <Note>{subagent.error || 'Stopped before it finished.'}</Note>;
  else if (result)
    outcome = (
      <div className="text-ui text-body">
        <Markdown size="reading" uam text={result} />
      </div>
    );
  // The notice belongs to a body on its way: a call never read (a background launch, a run not finished) has none.
  const parentNotice = detail.compact && readsParent && parentBody && (
    <div ref={parentAttach}>
      <BodyNotice body={parentBody} retry={parentRetry} />
    </div>
  );
  const ended = clock(subagent.ended_at);

  return (
    <Conversation
      place="own"
      width="full"
      label={`Transcript of ${name}`}
      scrollRef={scroller}
      atEnd={!detail.agent?.after}
      onToEnd={latest}
      onScroll={onScroll}
      aria-busy={(!transcript || transcript.loading) && items.length === 0 ? true : undefined}
      onWheelCapture={onWheel}
    >
      <div className="flex flex-col gap-4 [content-visibility:visible] wrap-anywhere">
        {detail.agent?.page && (
          <Note role="status">
            <Spinner /> Loading {detail.agent.page.direction === 'newer' ? 'newer' : 'earlier'} messages…
          </Note>
        )}
        {detail.agent?.pageError && <Note tone="error">{detail.agent.pageError}</Note>}
        {lost && <Note role="status">That run is not in the retained transcript.</Note>}
        {prompt && (
          <p className="-mb-4 self-end text-caption text-muted">
            Asked by {spawner}
            {clock(prompt.time) && ` · ${clock(prompt.time)}`}
          </p>
        )}
        {body}
        {live && !detail.agent?.after && <WaitingMessages subagent={subagent} items={items} spawner={spawner} />}
        {(outcome || parentNotice) && (
          <Card>
            <PanelSection
              label={subagent.status === 'failed' ? 'Error' : 'Result'}
              icon={<CornerUpLeft aria-hidden="true" className="size-3.5 text-muted" />}
              meta={
                subagent.status === 'cancelled'
                  ? ended
                  : [`${subagent.status === 'failed' ? 'to' : 'returned to'} ${spawner}`, ended]
                      .filter(Boolean)
                      .join(' · ')
              }
              action={result && <CopyButton text={result} label="Copy result" size="tiny" tone="neutral" />}
            >
              {outcome}
              {parentNotice}
            </PanelSection>
          </Card>
        )}
      </div>
    </Conversation>
  );
}
