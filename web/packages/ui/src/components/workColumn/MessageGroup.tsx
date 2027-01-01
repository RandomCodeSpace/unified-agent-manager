// What a page of the work column lists below one message of the thread: its quote and its time, which lead to it, and the rows.

import { Row } from '@nodaic/ui';
import type { ReactNode } from 'react';
import { clock, useActions, useScope } from '../Subagents';
import { PageLine } from './ColumnPage';

/** The title of a group: the message quoted, or where it stands without one. */
function groupTitle(id: string, text: string): string {
  if (!id) return 'Earlier in the conversation';
  if (id === 'start') return 'Before the first message';
  // The marks of code are not words.
  return text ? `“${text.replaceAll('`', '')}”` : 'An earlier message';
}

export function MessageGroup({
  id,
  text,
  time,
  children,
}: Readonly<{
  /** The message, "start" before the first one, "" where it is not known. */
  id: string;
  text: string;
  time?: string;
  children: ReactNode;
}>) {
  const actions = useActions();
  const turn = useScope((d) => d.replies.turns.get(id));
  const title = groupTitle(id, text);
  return (
    <section aria-label={title} data-message={id} className="flex flex-col not-first:pt-2">
      <PageLine className="-mx-4.5 mb-1 [section:first-child>&]:hidden" />
      <Row
        size="tiny"
        look="quiet"
        className="-mx-1.5"
        end={
          <>
            {clock(time)}
            {id && <span className="sr-only">. Go to the message</span>}
          </>
        }
        {...(id && actions && { onClick: () => actions.jumpToReply(id) })}
      >
        <span title={[turn && `Turn ${turn}`, text].filter(Boolean).join(': ') || undefined}>{title}</span>
      </Row>
      {children}
    </section>
  );
}
