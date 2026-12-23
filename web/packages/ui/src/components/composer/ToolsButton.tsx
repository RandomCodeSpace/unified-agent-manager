import { Bot, Ellipsis } from 'lucide-react';
import { cn } from '../../lib/cn';
import { contextText, ringFraction, ringTone, type Tone } from '../../lib/cost';
import { TOOL_LABEL, type ToolsTrigger } from '../ComposerTools';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import type { ComposerTask } from './shared';

/** The context share from which the ring takes a tone and stays beside a question (lib/cost ringTone's `attention`). */
const CONTEXT_FULL = 0.8;

const RING: Record<Tone, string> = {
  muted: 'text-muted',
  accent: 'text-accent',
  attention: 'text-attention',
  danger: 'text-error',
};

/** "Usage, style and folders". */
function sentence(names: string[]): string {
  const words = names.map((n, i) => (i ? n.toLowerCase() : n));
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');
}

/**
 * How full the context is, as a ring with its share; a press opens the Tools panel on it. A Thread that reports none
 * yet has "…" for the panel's other tabs. A custom agent is named here, since the panel is where it is chosen.
 */
export function ToolsButton({
  task: { session, subagent },
  trigger: { tools, agent, open, anchor },
  onlyFull = false,
  tight = false,
}: Readonly<{
  task: ComposerTask;
  trigger: ToolsTrigger;
  /** The ring shows only when the context is nearly full (beside a question). */
  onlyFull?: boolean;
  /** Stop or a risk's word is on the row too: a narrow phone shows the ring without its number. */
  tight?: boolean;
}>) {
  const context = !subagent && session.context && session.context.limit > 0 ? session.context : null;
  const fraction = context ? ringFraction(context) : 0;
  if (!tools.length || (onlyFull && fraction < CONTEXT_FULL)) return null;
  const pct = Math.round(fraction * 100);
  const tone = ringTone(fraction);
  const rest = sentence(tools.filter((t) => t !== 'context' || !context).map((t) => TOOL_LABEL[t]));
  const name = [context && `Context ${pct}% used`, agent && `Agent ${agent}`, rest].filter(Boolean).join('. ');
  return (
    <Tip
      label={
        <>
          {context ? `Context: ${contextText(context)}` : rest}
          {agent && <span className="block">Agent: {agent}</span>}
          {context && rest && <span className="block text-on-primary/70">{rest}</span>}
        </>
      }
    >
      <Button
        ref={anchor}
        id="composer-tools"
        size="sm"
        variant="subtle"
        aria-label={name}
        aria-haspopup="dialog"
        className="shrink-0 gap-1 px-1.5 text-muted pointer-coarse:min-w-11"
        onClick={() => (context ? open('context') : open())}
      >
        {context && (
          <>
            <svg viewBox="0 0 16 16" fill="none" strokeWidth="2.5" aria-hidden="true" className="-rotate-90">
              <circle cx="8" cy="8" r="6" className="stroke-fill-strong" />
              {pct > 0 && (
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  pathLength="100"
                  strokeDasharray={`${pct} 100`}
                  stroke="currentColor"
                  className={RING[tone]}
                />
              )}
            </svg>
            <span
              className={cn(
                'tabular-nums',
                fraction >= CONTEXT_FULL && RING[tone],
                tight && '@max-[21rem]/toolbar:hidden',
              )}
            >
              {pct}%
            </span>
          </>
        )}
        {agent && (
          <>
            <Bot aria-hidden="true" className="!size-3.5" />
            <span className="max-w-28 truncate @max-xl/toolbar:hidden">{agent}</span>
          </>
        )}
        {!context && !agent && <Ellipsis aria-hidden="true" />}
      </Button>
    </Tip>
  );
}
