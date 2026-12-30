import { CodeBlock, ScrollArea } from '@nodaic/ui';
import type { Interaction } from '../api';
import { cn } from '../lib/cn';

/** The question, and what "Always allow" adds, as `computer.go` writes them. */
const parts = (interaction: Interaction) => (interaction.questions?.[0]?.text ?? '').split('\n\n');

/**
 * A command waits for the owner before it runs on their computer, on the composer in place of the message box. The whole
 * command is here: a long one scrolls, and says so.
 */
export function ComposerComputer({ interaction }: Readonly<{ interaction: Interaction }>) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-title text-ink">{parts(interaction)[0]}</p>
      <ScrollArea label="Command" fade more className="max-h-[max(6rem,35cqh)]">
        <CodeBlock translate="no" variant="quiet" copy="none" wrap="anywhere" code={interaction.detail ?? ''} />
      </ScrollArea>
    </div>
  );
}

/** What "Always allow" adds to the owner's list, left of the buttons: the rule itself, or that it is this command. */
export function ComputerRuleLine({ interaction }: Readonly<{ interaction: Interaction }>) {
  const text = parts(interaction)[1] ?? '';
  const [, words, rule] = /^([^`]*)`([^`]*)`$/.exec(text) ?? [];
  return (
    <p
      className={cn(
        'max-h-24 min-w-0 flex-1 basis-56 self-center overflow-y-auto pt-1 pl-2 [overflow-wrap:anywhere] text-muted',
        rule === undefined ? 'text-meta' : 'text-caption',
      )}
    >
      {rule === undefined ? (
        text
      ) : (
        <>
          {words}
          <code translate="no" className="font-mono whitespace-pre-wrap text-ink">
            {rule}
          </code>
        </>
      )}
    </p>
  );
}
