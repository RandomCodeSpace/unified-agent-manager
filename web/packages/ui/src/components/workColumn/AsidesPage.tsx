// The page Asides: what the owner asked aside, below the message that it belongs to, the newest first. A press opens a
// question in its place, with its answer.

import { Row, RowArea, RowList, Text } from '@nodaic/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { firstLine } from '../../lib/todos';
import { asideRows, Question, useTaskAsides, type AsideRow } from '../AskAside';
import { clockTime, dateTime, Markdown } from '../common';
import { useScope } from '../Subagents';
import { ColumnPage, PageLine, type PageFrame } from './ColumnPage';
import { MessageGroup } from './MessageGroup';
import { ROW, RowContent } from './parts';

export function AsidesPage({
  sessionId,
  turn,
  ...frame
}: Readonly<PageFrame & { sessionId: string; /** Its asides are open, and in view. */ turn?: string }>) {
  const asides = useTaskAsides(sessionId, true);
  const outline = useScope((d) => d.outline);
  const messages = useScope((d) => d.messages);
  const groups = new Map<string, AsideRow[]>();
  for (const row of asideRows(asides).reverse()) groups.set(row.turn, [...(groups.get(row.turn) ?? []), row]);
  const place = (id: string) => outline?.findIndex((item) => item.id === id) ?? -1;
  const drawn = [...groups].sort(([a], [b]) => place(b) - place(a));
  // What the owner opened or closed; before that the newest one of each message is open.
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const list = useRef<HTMLDivElement>(null);
  const ready = drawn.length > 0;
  useLayoutEffect(() => {
    if (ready && turn)
      list.current?.querySelector(`[data-message="${CSS.escape(turn)}"]`)?.scrollIntoView?.({ block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Another ask is another page.
  }, [ready]);
  return (
    <ColumnPage {...frame} title="Asides">
      <Text as="p" size="s" tone="neutral" className="pb-2">
        Never sent to the agent. Write /btw in the message field to ask another.
      </Text>
      {asides.read === 'failed' && (
        <Text as="p" size="s" tone="danger" role="status" className="pb-2">
          Earlier asides could not be read. They show after the page connects again.
        </Text>
      )}
      {ready && <PageLine className="-mx-4.5 mt-2 mb-1" />}
      <RowArea ref={list}>
        {drawn.map(([id, rows]) => {
          const sent = messages?.find((m) => m.id === id) ?? outline?.find((item) => item.id === id);
          return (
            <MessageGroup key={id} id={id} text={firstLine(sent?.text) ?? ''} time={sent?.time}>
              <RowList label="Asides">
                {rows.map((row, i) => (
                  <Aside
                    key={row.key}
                    row={row}
                    open={pressed.get(row.key) ?? (i === 0 || id === turn)}
                    onOpen={(open) => setPressed((was) => new Map(was).set(row.key, open))}
                  />
                ))}
              </RowList>
            </MessageGroup>
          );
        })}
      </RowArea>
      {!ready && asides.read !== 'failed' && (
        <Text as="p" size="s" tone="neutral">
          {asides.read === 'no' ? 'Reading the asides…' : 'No asides yet.'}
        </Text>
      )}
    </ColumnPage>
  );
}

function Aside({ row, open, onOpen }: Readonly<{ row: AsideRow; open: boolean; onOpen: (open: boolean) => void }>) {
  return (
    <Row
      size="small"
      look={open ? 'strong' : 'quiet'}
      className={ROW}
      wrap={open ? 'all' : undefined}
      foldPlace={open ? 'none' : 'start'}
      expanded={open}
      onExpandedChange={onOpen}
      contentOf={() => (
        <RowContent>
          {row.answer !== undefined && <Markdown uam text={row.answer} />}
          {row.truncated && (
            <Text as="p" size="xs" tone="neutral">
              The answer was longer. Only its start is shown.
            </Text>
          )}
          {row.error !== undefined && (
            <Text as="p" size="s" tone="danger" role="status">
              {row.error}
            </Text>
          )}
          {row.answer === undefined && row.error === undefined && (
            <Text as="p" size="s" tone="neutral">
              Waiting for the answer…
            </Text>
          )}
          <Text as="p" size="xs" tone="neutral">
            <span title={dateTime(row.asked_at)}>
              {clockTime(row.asked_at)}, {row.working ? 'while the agent worked' : 'after the turn ended'}
            </span>
          </Text>
        </RowContent>
      )}
    >
      <Question text={row.question} />
    </Row>
  );
}
