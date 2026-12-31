import { requestHead } from '../../lib/requests';
import { Note } from '../common';
import { Button } from '../ui/button';
import type { Asking } from './shared';

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What waits, in one line. */
function said({ interaction }: Asking): string {
  if (interaction.kind === 'plan_review') return 'The plan is ready for your review.';
  if (interaction.kind === 'permission') {
    const { kind, title } = requestHead(interaction, {});
    return flat(`${kind}: ${title}`);
  }
  return flat(interaction.questions?.[0]?.text ?? '') || flat(interaction.title ?? '') || 'The agent asked a question.';
}

/** A request that came while the owner writes: the field stays theirs until they go to it (useHeldRequest). The page says it to a screen reader. */
export function HeldRequest({
  asking,
  more,
  onTake,
}: Readonly<{
  asking: Asking;
  /** How many wait behind it. */
  more: number;
  onTake: () => void;
}>) {
  const words = said(asking);
  return (
    <Note tone="warn">
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate" title={words}>
          {words}
        </span>
        {more > 0 && <span className="shrink-0 text-muted">and {more} more</span>}
        <Button size="xs" className="shrink-0" onClick={onTake}>
          Answer it
        </Button>
      </span>
    </Note>
  );
}
