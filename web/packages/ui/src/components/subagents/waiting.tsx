import { Message } from '@nodaic/chat';
import type { ReactNode } from 'react';
import type { Item, Subagent } from '../../api';
import { agentIdOf } from '../../lib/transcript';
import { Markdown } from '../common';
import { useItemBody } from '../Details';
import { clock, useScope } from '../Subagents';

/** What a `write_agent` call says to its subagent; '' while the call's input is not here or cannot be read. */
function messageOf(call: Item | undefined): string {
  try {
    const { message } = JSON.parse(call?.tool?.input ?? '') as { message?: unknown };
    return typeof message === 'string' ? message.trim() : '';
  } catch {
    return '';
  }
}

function Waiting({ call, items, spawner }: Readonly<{ call: Item; items: Item[]; spawner: string }>) {
  const { item, attach } = useItemBody(call, true);
  const text = messageOf(item);
  // Its own transcript has the message from the step on that reads it.
  const read = items.some(
    (it) => it.kind === 'user' && Date.parse(it.time) >= Date.parse(call.time) && !!it.text?.includes(text),
  );
  return (
    <div ref={attach} className="flex flex-col">
      {text && !read && (
        <>
          <p className="mb-1 self-end text-caption text-muted">
            {[`From ${spawner}`, clock(call.time), 'waits for its next step'].filter(Boolean).join(' · ')}
          </p>
          <Message from="user">
            <Markdown size="reading" breaks text={text} />
          </Message>
        </>
      )}
    </div>
  );
}

/**
 * What the main agent wrote to this running subagent (`write_agent`) and it has not read yet: Copilot hands it over
 * only at the subagent's next step, and only then is it in the subagent's own transcript.
 */
export function useWaitingMessages({
  subagent,
  items,
  spawner,
  active,
}: Readonly<{ subagent: Subagent; items: Item[]; spawner: string; active: boolean }>): ReactNode {
  const sent = useScope((d) => d.sent);
  const since = Date.parse(subagent.runs?.at(-1)?.started_at ?? subagent.started_at ?? '') || 0;
  if (!active) return undefined;
  const all = sent
    ?.filter((call) => agentIdOf(call.tool) === subagent.id && Date.parse(call.time) >= since)
    .filter((call, i, all) => all.findIndex((c) => c.id === call.id) === i) // the window and the live tail can share one
    .map((call) => <Waiting key={call.id} call={call} items={items} spawner={spawner} />);
  return all?.length ? all : undefined;
}
