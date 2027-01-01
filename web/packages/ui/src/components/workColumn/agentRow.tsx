// One agent of the thread in Work and on the page Agents: a row that a press opens in its place. Open, it has what the
// agent was asked, all its runs, its result or its error, what it used, its conversation and Stop.

import { CopyButton, Link, Row, Text, type RowProps } from '@nodaic/ui';
import { Fragment, memo, useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, modelName, type Item, type Subagent } from '../../api';
import { formatCount } from '../../lib/cost';
import { isDone, ms, RUNS_KEPT, subagentName, type Run } from '../../lib/subagents';
import { firstLine, subagentSummary, uamCallText } from '../../lib/transcript';
import { Markdown, useApp } from '../common';
import { BodyNotice, useItemBody } from '../Details';
import { SubagentRetry } from '../StatusLine';
import {
  clock,
  needsYou,
  NOT_STOPPING,
  rowSummary,
  STATUS_WORD,
  SubagentMark,
  useActions,
  useScope,
} from '../Subagents';
import { StopSubagent } from '../subagents/stop';
import { Button } from '../ui/button';
import { ROW, RowContent } from './parts';
import { Elapsed } from './runs';

/**
 * Its name over what it does now, or why it failed, and its time. Once it ended well, name and time say enough. It is
 * drawn again only when that changes.
 */
export const AgentRow = memo(function AgentRow({
  s,
  level = 0,
  open,
  onOpen,
}: Readonly<{
  s: Subagent;
  /** How deep it is below the agent that started it. */
  level?: number;
  open: boolean;
  onOpen: (id: string, open: boolean) => void;
}>) {
  const words = useScope((d) => (s.status === 'running' && rowSummary(d.summaries, s, d.task.interactions)) || '');
  // While its own view is open beside the list, the view says it: a reason stands at one place.
  const stopError = useScope((d) => (d.shown === s.id ? undefined : d.stops[s.id]?.error));
  const failed = s.status === 'failed';
  const waits = !!words && needsYou(words);
  return (
    <Row
      size="small"
      tone={failed && !open ? 'danger' : undefined}
      level={Math.min(level, 8) as RowProps['level']}
      className={ROW}
      data-subagent-row={s.id}
      mark={<SubagentMark status={s.status} model={s.model} waits={waits} />}
      detail={
        failed && s.error && !open ? (
          <span className="text-error" title={s.error}>
            {firstLine(s.error)}{' '}
          </span>
        ) : words ? (
          <span className={waits ? 'text-attention' : undefined}>{uamCallText(words)} </span>
        ) : undefined
      }
      end={
        <>
          <Elapsed start={s.started_at} end={s.ended_at} running={s.status === 'running'} />
          <span className="sr-only">, {STATUS_WORD[s.status]}</span>
        </>
      }
      below={
        (stopError || (s.status === 'running' && s.retry)) && (
          <>
            {stopError && (
              <Text as="p" size="xs" tone="danger" role="alert">
                Could not stop it: {stopError}
              </Text>
            )}
            {s.status === 'running' && s.retry && <SubagentRetry retry={s.retry} />}
          </>
        )
      }
      wrap={open}
      foldPlace="none"
      expanded={open}
      onExpandedChange={(next) => onOpen(s.id, next)}
      contentOf={() => <AgentContent s={s} />}
    >
      {subagentName(s)}{' '}
    </Row>
  );
});

function AgentContent({ s }: Readonly<{ s: Subagent }>) {
  const actions = useActions();
  const { meta } = useApp();
  const task = useScope((d) => d.task);
  const stopping = useScope((d) => d.stops[s.id]) ?? NOT_STOPPING;
  if (!actions || !task) return null;
  // A Utility name says what it does; the agent's own is the one in the conversation.
  const own = s.label && s.name && s.label !== s.name ? s.name : '';
  const asked = s.description !== subagentName(s) ? s.description : '';
  const facts = [
    s.model && modelName(meta, task.provider, s.model),
    s.effort && `${s.effort} effort`,
    s.tokens && `${formatCount(s.tokens)} tokens`,
    s.tool_calls && `${s.tool_calls} ${s.tool_calls === 1 ? 'step' : 'steps'}`,
    s.type && `kind ${s.type}`,
    s.background && 'in the background',
  ].filter(Boolean);
  return (
    <RowContent>
      {(own || asked) && (
        <Text as="p" size="s">
          {own && (
            <span translate="no" className="font-medium">
              {own}
              {asked ? '. ' : ''}
            </span>
          )}
          {asked}
        </Text>
      )}
      {(s.runs?.length ?? 0) > 1 ? <AgentRuns s={s} runs={s.runs!} /> : <Outcome s={s} />}
      {facts.length > 0 && (
        <Text as="p" size="xs" tone="neutral">
          {facts.join(', ')}
        </Text>
      )}
      <div className="flex flex-wrap items-center gap-1 pointer-coarse:gap-4">
        <Button size="sm" variant="secondary" onClick={() => actions.show(s.id)}>
          Open the conversation
        </Button>
        <CopyButton text={s.id} label="Copy the agent ID" size="small" tone="neutral" />
        <span className="ml-auto">
          <StopSubagent inRow session={task} subagent={s} stopping={stopping} onStop={() => actions.stop(s)} />
        </span>
      </div>
    </RowContent>
  );
}

const NO_CALL: Item = { id: '', kind: 'tool', time: '' };

/** How it ended: its error, or its result as its agent got it. A running one says that in its row. */
function Outcome({ s }: Readonly<{ s: Subagent }>) {
  const call = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? ''));
  // The call of a background launch only says that it started.
  const reads = isDone(s) && !s.background && !!call;
  const { item, body, attach, retry } = useItemBody(call ?? NO_CALL, reads);
  if (s.status === 'running') return null;
  const ended = s.status === 'failed' ? s.error || 'Failed.' : s.error || 'Stopped before it finished.';
  const result = (reads && item?.tool?.output) || s.result_summary;
  return (
    <>
      {!isDone(s) ? (
        <Text as="p" size="s" tone={s.status === 'failed' ? 'danger' : 'neutral'}>
          {ended}
        </Text>
      ) : result ? (
        <Markdown text={result} />
      ) : (
        !body && (
          <Text as="p" size="s" tone="neutral">
            No result recorded.
          </Text>
        )
      )}
      {reads && body && (
        <div ref={attach}>
          <BodyNotice body={body} retry={retry} />
        </div>
      )}
    </>
  );
}

const ASKED: Record<Run['trigger'], string> = {
  spawn: 'First run',
  user: 'You asked again',
  agent: 'The thread asked again',
};

/** Each time that it worked: who asked, when, how long, and what it said at the end. A press goes to that place of its conversation. */
function AgentRuns({ s, runs }: Readonly<{ s: Subagent; runs: readonly Run[] }>) {
  const actions = useActions()!;
  const { items, error } = useAgentItems(s, runs.length);
  // The record keeps the first run and the newest ones.
  const gap = runs.length >= RUNS_KEPT;
  return (
    <div className="flex flex-col gap-1.5">
      {runs.map((one, i) => {
        // The last run is as the agent is: it says so first.
        const run = i < runs.length - 1 ? one : { ...one, status: s.status, ended_at: one.ended_at ?? s.ended_at };
        const at = clock(run.started_at);
        const label = [ASKED[run.trigger] ?? run.trigger, at].filter(Boolean).join(', ');
        return (
          <Fragment key={i}>
            {gap && i === 1 && (
              <Text as="p" size="xs" tone="neutral">
                Runs between are not kept.
              </Text>
            )}
            <div>
              <Text as="div" size="xs" tone="neutral" className="flex items-baseline justify-between gap-2">
                {run.started_at ? (
                  <Link
                    quiet
                    title="Show it in its conversation"
                    onClick={() => {
                      actions.seek({
                        agent: s.id,
                        time: run.started_at!,
                        first: i === 0,
                        running: run.status === 'running',
                      });
                      actions.show(s.id);
                    }}
                  >
                    {label}
                  </Link>
                ) : (
                  label
                )}
                <Elapsed start={run.started_at} end={run.ended_at} running={run.status === 'running'} />
              </Text>
              <RunWords s={s} run={run} last={i === runs.length - 1} said={items && saidIn(items, runs, i)} />
            </div>
          </Fragment>
        );
      })}
      {error && (
        <Text as="p" size="xs" tone="danger" role="alert">
          Could not read its runs: {error}
        </Text>
      )}
    </div>
  );
}

/** What a run did: what it does now, why it ended, or its last words. */
function RunWords({
  s,
  run,
  last,
  said,
}: Readonly<{ s: Subagent; run: Run; last: boolean; said?: { text?: string; step: string } }>): ReactNode {
  if (run.status === 'running')
    return said?.step ? (
      <Text as="p" size="s" tone="work">
        {uamCallText(said.step)}
      </Text>
    ) : null;
  if (last) return <Outcome s={s} />;
  if (run.status === 'failed' || run.status === 'cancelled')
    return (
      <Text as="p" size="s" tone={run.status === 'failed' ? 'danger' : 'neutral'}>
        {run.status === 'failed' ? 'Failed.' : 'Stopped before it finished.'}
      </Text>
    );
  return said?.text ? (
    <Text as="p" size="s" className="line-clamp-4">
      {firstLine(said.text)}
    </Text>
  ) : null;
}

/** The last words and the last step in the time of a run. */
function saidIn(items: readonly Item[], runs: readonly Run[], at: number) {
  const from = at ? ms(runs[at].started_at) : -Infinity;
  const to = at + 1 < runs.length ? ms(runs[at + 1].started_at) : Infinity;
  const own = items.filter(({ time }) => ms(time) >= from && ms(time) < to);
  return {
    text: own.filter((item) => item.kind === 'assistant' && item.text).at(-1)?.text,
    step: subagentSummary({ status: 'running' } as Subagent, own, undefined),
  };
}

/** Its transcript, read as its row opens and again as a run begins; the live one while the page holds it. */
function useAgentItems(s: Subagent, runs: number): { items?: readonly Item[]; error?: string } {
  const api = useApi();
  const taskId = useScope((d) => d.task.id);
  const live = useScope((d) => d.agents[s.id]?.items);
  const [read, setRead] = useState<{ items?: readonly Item[]; error?: string }>({});
  const held = !!live?.length;
  useEffect(() => {
    if (!taskId || held) return;
    const controller = new AbortController();
    api.subagent(taskId, s.id, controller.signal).then(
      ({ items }) => setRead({ items }),
      (error: unknown) => controller.signal.aborted || setRead({ error: describeError(error) }),
    );
    return () => controller.abort();
  }, [api, taskId, s.id, runs, held]);
  return held ? { items: live } : read;
}
