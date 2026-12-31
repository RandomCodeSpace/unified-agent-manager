// The page Agents: each agent of the thread one time, below the message that it worked for last, what failed first, then
// what works, then the ended ones folded; and the steps of the Fusion turns.

import { RowArea, RowList, Text } from '@nodaic/ui';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SubagentStatus } from '../../api';
import { agentGroups, families, matches } from '../../lib/subagents';
import { rowSummary, useActions, useScope } from '../Subagents';
import { OlderSubagents } from '../subagents/older';
import { AgentRow } from './agentRow';
import { ColumnPage, type PageFrame } from './ColumnPage';
import { FusionSteps } from './fusionSteps';
import { MessageGroup } from './MessageGroup';
import { Fold, useOpened, useStays } from './parts';
import { endedText, hasEnded } from './runs';

type Filter = 'running' | 'failed' | 'ended';
const filterOf = (status: SubagentStatus): Filter => (hasEnded(status) ? 'ended' : (status as Filter));

export function AgentsPage({ message, agent, ...frame }: Readonly<PageFrame & { message?: string; agent?: string }>) {
  const taskId = useScope((d) => d.task.id) ?? '';
  const subagents = useScope((d) => d.subagents);
  const before = useScope((d) => d.subagentsBefore);
  const outline = useScope((d) => d.outline);
  const messages = useScope((d) => d.messages);
  const follow = useScope((d) => d.follow);
  const [query, setQuery] = useState<string | null>(null);
  // Only a search reads what each agent does.
  const summaries = useScope((d) => (query ? d.summaries : undefined));
  const interactions = useScope((d) => (query ? d.task.interactions : undefined));
  const [filter, setFilter] = useState<Filter | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set(message && [message]));
  const [opened, open] = useOpened(agent);
  const stays = useStays(opened, !!subagents?.some((s) => s.id === opened && hasEnded(s.status)));
  const actions = useActions();
  // Beside the conversation of an agent, a press on the next one shows that too.
  const beside = !!useScope((d) => d.shown);
  const onOpen = useCallback(
    (id: string, next: boolean) => {
      open(id, next);
      if (next && beside) actions?.show(id);
    },
    [open, beside, actions],
  );
  const groups = useMemo(
    () => (outline && messages && subagents ? agentGroups(outline, messages, subagents, follow) : []),
    [outline, messages, subagents, follow],
  );
  const list = useRef<HTMLDivElement>(null);
  // What the press asked for comes into view once, as the page opens.
  useLayoutEffect(() => {
    const at = agent
      ? `[data-subagent-row="${CSS.escape(agent)}"]`
      : message && `[data-message="${CSS.escape(message)}"]`;
    if (at) list.current?.querySelector(at)?.scrollIntoView?.({ block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Another ask is another page.
  }, []);
  const all = subagents ?? [];
  const found =
    query && summaries && interactions
      ? all.filter((s) => matches(s, rowSummary(summaries, s, interactions), query))
      : all;
  const n = { running: 0, failed: 0, ended: 0 };
  for (const s of found) n[filterOf(s.status)]++;
  const shown = new Set(filter ? found.filter((s) => filterOf(s.status) === filter) : found);
  const drawn = groups.flatMap((g) => {
    const own = g.subagents.filter((s) => shown.has(s));
    return own.length ? [{ ...g, own }] : [];
  });
  return (
    <ColumnPage
      {...frame}
      title="Agents"
      search={all.length ? { label: 'Search the agents', query, onQuery: setQuery } : undefined}
      counts={{
        options: [
          { value: 'running' as const, label: 'running', count: n.running, tone: 'work' as const },
          { value: 'failed' as const, label: 'failed', count: n.failed, tone: 'danger' as const },
          { value: 'ended' as const, label: 'ended', count: n.ended },
        ].filter(({ count, value }) => count || value === filter),
        value: filter,
        onValue: setFilter,
      }}
    >
      <RowArea ref={list}>
        {drawn.map((g) => {
          // A search and "ended" show all that they find.
          const unfold = !!query || filter === 'ended' || unfolded.has(g.key);
          const folds = g.own.filter((s) => hasEnded(s.status) && s.id !== stays);
          const rest = g.own.filter((s) => !folds.includes(s));
          const rows = (some: typeof rest) =>
            families(some).flatMap((f) =>
              f.rows.map(({ subagent: s, depth }) => (
                <AgentRow key={s.id} s={s} level={depth} open={s.id === opened} onOpen={onOpen} />
              )),
            );
          return (
            <MessageGroup key={g.key} id={g.key} text={g.text} time={g.time}>
              {rest.length > 0 && <RowList label="Agents">{rows(rest)}</RowList>}
              {folds.length > 0 && (
                <Fold
                  label={endedText(folds.map((s) => s.status))}
                  open={unfold}
                  onOpen={(next) => {
                    const keys = new Set(unfolded);
                    if (next) keys.add(g.key);
                    else keys.delete(g.key);
                    setUnfolded(keys);
                  }}
                >
                  <RowList label="Ended agents">{rows(folds)}</RowList>
                </Fold>
              )}
            </MessageGroup>
          );
        })}
      </RowArea>
      {!drawn.length && (
        <Text as="p" size="s" tone="neutral" className="py-2">
          {query
            ? `Nothing matches “${query}”.`
            : all.length
              ? 'Nothing in this state.'
              : 'No agent ran in this thread.'}
        </Text>
      )}
      {before && <OlderSubagents key={`${taskId}:${before}`} sessionId={taskId} before={before} />}
      {all.some((s) => s.label) && (
        <Text as="p" size="xs" tone="neutral" className="pt-2">
          Names from each prompt, Utility model
        </Text>
      )}
      <FusionSteps />
    </ColumnPage>
  );
}
