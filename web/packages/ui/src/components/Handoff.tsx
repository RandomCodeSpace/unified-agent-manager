import { Card, CodeBlock, InfoTip } from '@nodaic/ui';
import { describeError, taskName, type Item, type SessionSummary } from '../api';
import { useState } from 'react';
import { cn } from '../lib/cn';
import { Markdown } from './common';
import { Button } from './ui/button';

/** The facts without their own heading and byline: the card says whose they are. */
const FACTS_HEAD = /^## Facts\s*\n+(?:_[^\n]*_\s*\n+)?/;

/**
 * The first message of a new Thread that continues from a handoff: a line naming the Thread it
 * comes from, the agent's handoff reply when it is loaded, then uam's facts.
 */
function handoffPrompt(session: Pick<SessionSummary, 'name' | 'title' | 'handoff'>, items: readonly Item[]): string {
  const h = session.handoff;
  if (!h) return '';
  const reply = h.reply_id ? items.find((i) => i.id === h.reply_id)?.text?.trim() : undefined;
  const from = `Continue the work from this handoff. It comes from the Thread "${taskName(session) || 'New thread'}", which stopped at its budget.`;
  const missing = h.reply_id && !reply ? "The agent's handoff is the last reply of that Thread." : '';
  return [from, reply, missing, h.facts].filter(Boolean).join('\n\n');
}

/**
 * The end of a Thread that reached its budget: uam's facts under the agent's handoff reply (or in
 * its place), and the suggestion to continue in a new Thread. Continue only opens a draft in this
 * Project with the handoff as its message; nothing starts until the owner sends it.
 */
export function HandoffCard({
  session,
  items,
  onContinue,
}: Readonly<{
  session: Pick<SessionSummary, 'name' | 'title' | 'handoff'>;
  items: readonly Item[];
  /** Absent where a draft cannot be opened (a read-only Thread). */
  onContinue?: (text: string) => void;
}>) {
  const h = session.handoff;
  if (!h) return null;
  // Without a reply, the first fact says why: the lead does not repeat it.
  const lead = h.reply_id
    ? 'The reply above is the agent’s handoff. UAM recorded these facts:'
    : 'The agent wrote no handoff. UAM recorded these facts:';
  return (
    <section aria-label="Handoff" className="flex w-fit min-w-0 max-w-full">
      <Card title="Handoff" className="flex min-w-0 flex-col gap-2">
        <p className="text-ui text-body">{lead}</p>
        <Markdown uam text={h.facts.replace(FACTS_HEAD, '')} />
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
          {onContinue && (
            <Button size="sm" variant="primary" onClick={() => onContinue(handoffPrompt(session, items))}>
              Continue in a new thread
            </Button>
          )}
          <InfoTip label="how to go on">
            {onContinue &&
              'Continue opens a draft in this project with the handoff as its message. Nothing is sent until you send it. '}
            To go on here, raise the budget in Context and usage.
          </InfoTip>
        </div>
      </Card>
    </section>
  );
}

/**
 * The end of a turn a uam restart cut during a tool call: the call is never replayed. A started
 * call's Run again sends a request to run it again, which the transcript then shows as this card
 * marked as run again. A call that was waiting on permission never ran: Ask again sends the
 * request at once, so the permission prompt comes back as usual.
 * The caller builds the request when clicked (from the call's whole input, never the label here).
 */
export function InterruptedCard({
  lead,
  call,
  onRunAgain,
  onAskAgain,
  ranAgain,
  blocked = '',
  ...rest
}: Readonly<{
  lead?: string;
  call: { text: string; waiting: boolean };
  /** When it ran again: the card then stands for the request that did it. */
  ranAgain?: string;
  className?: string;
  'data-history-anchor'?: string;
  /** Both absent where the Thread takes no message (read-only). */
  onRunAgain?: () => Promise<unknown>;
  onAskAgain?: () => Promise<unknown>;
  /** Why a send is refused now (a reached budget); disables Run again and Ask again. */
  blocked?: string;
}>) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  async function run(action: (() => Promise<unknown>) | undefined) {
    if (asking || !action) return;
    setAsking(true);
    setError('');
    try {
      // A sent request ends the card.
      await action();
      return;
    } catch (e) {
      setError(describeError(e));
    }
    setAsking(false);
  }
  return (
    <section
      {...rest}
      aria-label={ranAgain ? 'Interrupted, ran again' : 'Interrupted'}
      className={cn('flex w-fit min-w-0 max-w-full', rest.className)}
    >
      <Card
        title={ranAgain ? `Interrupted · Ran again ${ranAgain}` : 'Interrupted'}
        className="flex min-w-0 flex-col gap-2"
      >
        {lead && (
          <p className="text-ui text-body">
            {lead}{' '}
            {call.waiting
              ? 'Not run: it was waiting for your permission.'
              : 'This call had started and did not finish:'}
          </p>
        )}
        <CodeBlock variant="quiet" copy="none" wrap="anywhere" height="small" code={call.text} />
        {call.waiting && onAskAgain && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              size="sm"
              variant="primary"
              disabled={asking || !!blocked}
              onClick={() => void run(blocked ? undefined : onAskAgain)}
            >
              Ask again
            </Button>
            {blocked ? (
              <p className="min-w-48 flex-1 text-caption text-muted">{blocked}</p>
            ) : (
              <InfoTip label="Ask again">
                Sends a request to run it again. You are asked for permission as usual.
              </InfoTip>
            )}
          </div>
        )}
        {!call.waiting && onRunAgain && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              size="sm"
              variant="primary"
              disabled={asking || !!blocked}
              onClick={() => void run(blocked ? undefined : onRunAgain)}
            >
              Run again
            </Button>
            {blocked ? (
              <p className="min-w-48 flex-1 text-caption text-muted">{blocked}</p>
            ) : (
              <InfoTip label="Run again">Sends a request to run it again.</InfoTip>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-caption text-error">
            {error}
          </p>
        )}
      </Card>
    </section>
  );
}
