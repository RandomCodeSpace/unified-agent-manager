// One agent of the thread in Work and on the page Agents: a row that a press opens in its place. Open, it has three lines
// of its result, its model, effort and permission, and the way to its conversation, which has all of it.

import { CopyButton, Row, Text, type RowProps } from '@nodaic/ui';
import { memo } from 'react';
import { modelName, type Subagent } from '../../api';
import { effortLabel } from '../../lib/models';
import { subagentName } from '../../lib/subagents';
import { firstLine, uamCallText } from '../../lib/transcript';
import { plainText } from '../../lib/words';
import { useApp } from '../common';
import { PERMISSION_LABEL } from '../composer/shared';
import { SubagentRetry } from '../StatusLine';
import {
  needsYou,
  NOT_STOPPING,
  rowSummary,
  STATUS_WORD,
  SubagentMark,
  useActions,
  useScope,
  type TaskInfo,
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
  const output = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? '')?.tool?.output);
  if (!actions || !task) return null;
  const said = inShort(s, output);
  const facts = [
    s.model && modelName(meta, task.provider, s.model),
    s.effort && `${effortLabel(s.effort)} effort`,
    permission(s, task),
  ].filter(Boolean);
  return (
    <RowContent>
      {said && (
        <Text as="p" size="s" tone={s.status === 'failed' ? 'danger' : undefined} className="line-clamp-3">
          {said}
        </Text>
      )}
      <Text as="p" size="xs" tone="neutral">
        {facts.join(', ')}
      </Text>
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

/** What it was asked while it works, then its result or why it has none. All of it is in its conversation. */
function inShort(s: Subagent, output?: string): string {
  switch (s.status) {
    case 'running':
      return s.description && s.description !== subagentName(s) ? plainText(s.description) : '';
    case 'failed':
      return s.error || 'Failed.';
    case 'cancelled':
      return s.error || 'Stopped before it finished.';
    default:
      // The call of a background launch only says that it started.
      return plainText(s.result_summary || (!s.background && output) || '') || 'No result recorded.';
  }
}

/** The permission that it worked with. An agent from before this was recorded has only that of its thread, as it is now. */
function permission(s: Subagent, { mode, mode_unknown: unknown }: TaskInfo): string {
  if (s.mode) return PERMISSION_LABEL[s.mode];
  if (unknown) return '';
  return s.status === 'running' ? PERMISSION_LABEL[mode] : `${PERMISSION_LABEL[mode]} (the thread now)`;
}
