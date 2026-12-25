import type { Interaction } from '../api';
import { Markdown } from './common';
import { CopyRow, inspectAddresses } from './CopyRow';
import { Spinner } from './ui/spinner';

/** What the one button of the card does: the agent goes on without the browser. */
export const WITHOUT_BROWSER = 'Continue without it';

/** The paragraphs of the text. One that is only code is there to copy; the addresses stand in the owner's order. */
function parts(text: string): ({ label?: string; text: string } | string)[] {
  const addresses = inspectAddresses();
  let next = 0;
  return text.split('\n\n').map((paragraph) => {
    const code = /^`([^`]+)`$/.exec(paragraph)?.[1];
    if (!code) return paragraph;
    return addresses.some((a) => a.text === code) ? addresses[next++] : { text: code };
  });
}

/**
 * A thread waits for the browser on the owner's computer, on the composer in place of the message box: what is missing
 * and what to do. UAM looks again by itself, and the card goes away once the browser is there.
 */
export function ComposerBrowser({ interaction }: Readonly<{ interaction: Interaction }>) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-3.5 pt-3">
      <p className="text-title text-ink">{interaction.title}</p>
      <div
        className="flex max-h-[max(6rem,30cqh)] flex-col gap-1.5 overflow-x-hidden overflow-y-auto text-ui text-body"
        aria-live="polite"
      >
        {parts(interaction.questions?.[0]?.text ?? '').map((part) =>
          typeof part === 'string' ? <Markdown key={part} uam text={part} /> : <CopyRow key={part.text} {...part} />,
        )}
      </div>
      <p className="flex items-center gap-2 text-caption text-muted">
        <Spinner className="border-2 border-current/22 border-t-current text-muted" />
        Waiting for your browser
      </p>
    </div>
  );
}
