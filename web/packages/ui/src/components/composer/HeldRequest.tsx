import { Note } from '../common';
import { Button } from '../ui/button';
import type { Answering } from './shared';

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What waits, in one line. */
function said(answering: Answering): string {
  if (answering.kind === 'plan') return 'The plan is ready for your review.';
  const { questions, interaction } = answering;
  return flat(questions[0]?.text ?? '') || flat(interaction.title ?? '') || 'The agent asked a question.';
}

/** A request that came while the owner writes: the field stays theirs until they go to it (useHeldRequest). The page says it to a screen reader. */
export function HeldRequest({ answering, onTake }: Readonly<{ answering: Answering; onTake: () => void }>) {
  const words = said(answering);
  return (
    <Note tone="warn">
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate" title={words}>
          {words}
        </span>
        <Button size="xs" className="shrink-0" onClick={onTake}>
          Answer it
        </Button>
      </span>
    </Note>
  );
}
