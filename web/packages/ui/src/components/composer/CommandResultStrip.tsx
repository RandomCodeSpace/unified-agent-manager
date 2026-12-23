import { X } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import type { CommandResult } from '../../api';
import { Markdown } from '../common';
import { Button } from '../ui/button';

/** Memoized: a keystroke does not read a long output again. */
export const CommandResultStrip = memo(CommandResultView);

/** What a command left under the composer: choices to pick from, Markdown, or plain text. */
function CommandResultView({
  result,
  disabled,
  onPick,
  onDismiss,
}: Readonly<{
  result: CommandResult | null | undefined;
  disabled: boolean;
  onPick: (command: string, choice: string) => void;
  onDismiss: () => void;
}>) {
  // An action opened its control (useCommandResults).
  if (!result || result.kind === 'action') return null;
  let body: ReactNode;
  if (result.kind === 'select') {
    body = (
      <>
        <p className="text-caption text-muted">{result.title}</p>
        <div className="max-h-40 overflow-y-auto overflow-x-hidden">
          {result.options.map((choice) => (
            <Button
              key={choice.name}
              size="sm"
              variant="subtle"
              disabled={disabled}
              className="h-auto min-h-8 w-full justify-start whitespace-normal text-left pointer-coarse:min-h-11"
              onClick={() => onPick(result.command, choice.name)}
            >
              <span>{choice.name}</span>
              <span className="text-caption text-muted">{choice.description}</span>
            </Button>
          ))}
        </div>
      </>
    );
  } else if (result.kind === 'text' && result.markdown) {
    body = <Markdown text={result.text} />;
  } else {
    body = (
      <p className="whitespace-pre-wrap" role="status">
        {result.text || 'Command completed.'}
      </p>
    );
  }
  return (
    <div className="px-3.5 py-2 text-ui text-body">
      <div className="flex items-center gap-2 pb-1">
        <span className="text-caption text-muted">Command result</span>
        <span className="flex-1" />
        <Button size="icon-sm" variant="subtle" aria-label="Dismiss command result" onClick={onDismiss}>
          <X />
        </Button>
      </div>
      {body}
    </div>
  );
}
