import { Note } from '@nodaic/ui';
import type { Interaction, Subagent } from '../api';
import { stripInlineMarkdown } from '../lib/words';
import { subagentName } from '../lib/subagents';
import { Button } from './ui/button';

const KIND: Record<Interaction['kind'], string> = {
  permission: 'Permission',
  question: 'Question',
  plan_review: 'Plan review',
};

/** How many requests the line names before "and N more". */
const ROWS = 3;

const firstLine = (text?: string) => text?.trim().split('\n')[0] ?? '';

/** What a request asks, in a few words: the command or path of a permission, a question's own words. */
export function asked(i: Interaction): string {
  if (i.kind === 'plan_review') return 'Plan ready';
  if (i.kind === 'question') return stripInlineMarkdown(firstLine(i.questions?.[0]?.text)) || i.title;
  return firstLine(i.detail) || i.title;
}

/**
 * The Thread's requests waiting on the owner, in one line above the composer whenever the requests themselves are
 * out of view (a subagent fills the pane, or the conversation is scrolled away from its foot): what waits, who
 * asked, and Show, which brings the request back into view. Nothing is answered from here.
 */
export function WaitingLine({
  waiting,
  subagents,
  onShow,
}: Readonly<{ waiting: readonly Interaction[]; subagents: readonly Subagent[]; onShow: () => void }>) {
  if (!waiting.length) return null;
  const who = (i: Interaction) => {
    const agent = i.agent_id ? subagents.find((s) => s.id === i.agent_id) : undefined;
    return agent ? `subagent ${subagentName(agent)}` : i.agent_id ? 'a subagent' : 'main agent';
  };
  return (
    <Note tone="attention" role="region" aria-label="Waiting on you" className="mb-2">
      <div className="flex items-center gap-3 text-caption">
        <span className="shrink-0 font-medium whitespace-nowrap text-attention tabular-nums">
          {waiting.length === 1 ? '1 request' : `${waiting.length} requests`}
        </span>
        <ul className="flex min-w-0 flex-1 flex-col gap-0.5">
          {waiting.slice(0, ROWS).map((i) => (
            <li key={i.id} className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 text-ink">{KIND[i.kind]}</span>
              <span className="shrink-0 text-muted max-sm:hidden">{who(i)}</span>
              <span className="min-w-0 truncate text-body" title={asked(i)}>
                {asked(i)}
              </span>
            </li>
          ))}
          {waiting.length > ROWS && <li className="text-muted">and {waiting.length - ROWS} more</li>}
        </ul>
        <Button size="sm" variant="secondary" className="shrink-0" onClick={onShow}>
          Show
        </Button>
      </div>
    </Note>
  );
}
