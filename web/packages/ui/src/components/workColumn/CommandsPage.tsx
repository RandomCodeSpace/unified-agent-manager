// The page Commands: the background commands of the thread by the message that they started for.

import { RowArea, RowList, Text } from '@nodaic/ui';
import { useMemo, useState } from 'react';
import type { SubagentStatus } from '../../api';
import { commandStatus, indexGroups, isDone } from '../../lib/subagents';
import { useScope } from '../Subagents';
import { ColumnPage, type PageFrame } from './ColumnPage';
import { CommandRow } from './commandRow';
import { MessageGroup } from './MessageGroup';
import { useOpened } from './parts';

type Filter = 'running' | 'failed' | 'finished' | 'stopped';
const filterOf = (status: SubagentStatus): Filter =>
  isDone({ status }) ? 'finished' : status === 'cancelled' ? 'stopped' : (status as Filter);
/** What failed is first, then what runs, as in Work. */
const RANK: Record<Filter, number> = { failed: 0, running: 1, finished: 2, stopped: 2 };
const TONE = { running: 'work', failed: 'danger', finished: undefined, stopped: undefined } as const;

export function CommandsPage(frame: PageFrame) {
  const commands = useScope((d) => d.background);
  const outline = useScope((d) => d.outline);
  const messages = useScope((d) => d.messages);
  const [query, setQuery] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [opened, onOpen] = useOpened();
  const groups = useMemo(
    () => (commands && outline && messages ? indexGroups(outline, messages, [], undefined, { commands }) : []),
    [commands, outline, messages],
  );
  const all = commands ?? [];
  const q = query?.trim().toLowerCase();
  const found = q ? all.filter((c) => `${c.description ?? ''} ${c.command}`.toLowerCase().includes(q)) : all;
  const kind = (c: (typeof all)[number]) => filterOf(commandStatus(c));
  const shown = new Set(filter ? found.filter((c) => kind(c) === filter) : found);
  const drawn = groups.flatMap((g) => {
    const own = g.commands.filter((c) => shown.has(c)).sort((a, b) => RANK[kind(a)] - RANK[kind(b)]);
    return own.length ? [{ ...g, own }] : [];
  });
  return (
    <ColumnPage
      {...frame}
      title="Commands"
      search={all.length ? { label: 'Search the commands', query, onQuery: setQuery } : undefined}
      counts={{
        options: (['running', 'failed', 'finished', 'stopped'] as const)
          .map((value) => ({
            value,
            label: value,
            tone: TONE[value],
            count: found.filter((c) => kind(c) === value).length,
          }))
          .filter(({ count, value }) => count || value === filter),
        value: filter,
        onValue: setFilter,
      }}
    >
      <RowArea>
        {drawn.map((g) => (
          <MessageGroup key={g.key} id={g.key} text={g.text} time={g.time}>
            <RowList label="Commands">
              {g.own.map((c) => (
                <CommandRow key={c.id} c={c} open={c.id === opened} onOpen={onOpen} />
              ))}
            </RowList>
          </MessageGroup>
        ))}
      </RowArea>
      {!drawn.length && (
        <Text as="p" size="s" tone="neutral" className="py-2">
          {query
            ? `Nothing matches “${query}”.`
            : all.length
              ? 'Nothing in this state.'
              : 'No command runs in the background.'}
        </Text>
      )}
    </ColumnPage>
  );
}
