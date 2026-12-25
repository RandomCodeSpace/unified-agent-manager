import { ChevronDown } from 'lucide-react';
import type { Interaction } from '../api';
import { useScrolled } from './common';

/** The question, and what "Always allow" adds, as `computer.go` writes them. */
const parts = (interaction: Interaction) => (interaction.questions?.[0]?.text ?? '').split('\n\n');

/**
 * A command waits for the owner before it runs on their computer, on the composer in place of the message box. The whole
 * command is here: a long one scrolls, and says so.
 */
export function ComposerComputer({ interaction }: Readonly<{ interaction: Interaction }>) {
  const [more, end] = useScrolled();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-3.5 pt-3">
      <p className="text-title text-ink">{parts(interaction)[0]}</p>
      <div className="relative flex min-h-0 flex-col">
        <section
          aria-label="Command"
          className="max-h-[max(6rem,35cqh)] overflow-x-hidden overflow-y-auto rounded-sm bg-code-bg px-2.5 py-1.5"
        >
          <pre
            translate="no"
            className="font-mono text-code-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink select-text"
          >
            {interaction.detail}
          </pre>
          <div ref={end} aria-hidden="true" className="-mt-px h-px" />
        </section>
        {more && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 flex h-6 items-end justify-end rounded-b-sm bg-linear-to-t from-raised pr-2 text-caption text-muted forced-colors:bg-[Canvas]"
          >
            <span className="flex items-center gap-0.5 bg-raised pl-1">
              More below
              <ChevronDown className="size-3.5" />
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** What "Always allow" adds to the owner's list, left of the buttons: the rule itself, or that it is this command. */
export function ComputerRuleLine({ interaction }: Readonly<{ interaction: Interaction }>) {
  const text = parts(interaction)[1] ?? '';
  const [, words, rule] = /^([^`]*)`([^`]*)`$/.exec(text) ?? [];
  return (
    <p className="max-h-24 min-w-0 flex-1 basis-56 self-center overflow-y-auto pt-1 pl-3.5 text-caption [overflow-wrap:anywhere] text-muted">
      {rule === undefined ? (
        text
      ) : (
        <>
          {words}
          <code translate="no" className="font-mono text-code-sm whitespace-pre-wrap text-ink">
            {rule}
          </code>
        </>
      )}
    </p>
  );
}
