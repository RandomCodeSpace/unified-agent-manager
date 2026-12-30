import type { Interaction } from '../api';
import { Spinner } from './ui/spinner';

/** What the one button of the card does: the agent goes on without the browser. */
export const WITHOUT_BROWSER = 'Continue without it';

/**
 * A thread waits for Allow in the browser on the owner's computer, on the composer in place of the message box. The card
 * goes away once the owner pressed it there.
 */
export function ComposerBrowser({ interaction }: Readonly<{ interaction: Interaction }>) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-title text-ink">{interaction.title}</p>
      <p className="text-ui text-body">{interaction.questions?.[0]?.text}</p>
      <p className="flex items-center gap-2 text-caption text-muted">
        <Spinner />
        Waiting for your browser
      </p>
    </div>
  );
}
