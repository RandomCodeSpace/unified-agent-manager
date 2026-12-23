import { SquareSlash, SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CommandResult } from '../api';
import { BackgroundOutput } from './BackgroundOutput';
import { Markdown } from './common';
import { PanelClose, PanelHeader, SidePanel, useKeptScroll } from './ui/side-panel';

/** A native command's output (`/context`, `/env`, `/skills`…), read beside the conversation. */
export interface CommandOutput {
  /** The submission's request ID: a new run replaces the shown output and starts at its top. */
  id: string;
  name: string;
  /** A shell command's output names the command instead of `/name`. */
  title?: string;
  text: string;
  markdown: boolean;
  /** A background shell: the panel reads its output itself, in chunks, and `text` stays empty. */
  shell?: { sessionId: string; taskId: string };
}

export const outputHeading = (output: CommandOutput): string => output.title ?? `/${output.name}`;

/** Output as a command printed it: mono, its lines kept, a long one wrapped. The command output panel, a background shell's output and the Terminal's log all show it this way. */
export function OutputPre({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <pre translate="no" className="font-mono text-code-sm whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
      {children}
    </pre>
  );
}

/** Output for the panel, not the composer: Markdown, or text (a confirmation's too) longer than one short line. */
export function isPanelOutput(
  result: CommandResult | null | undefined,
): result is Extract<CommandResult, { kind: 'text' | 'completed' }> {
  if (result?.kind !== 'text' && result?.kind !== 'completed') return false;
  const text = result.text ?? '';
  return (result.kind === 'text' && !!result.markdown) || text.includes('\n') || text.length > 160;
}

/** The panel's view of a command result that `isPanelOutput` sent to it. */
export function panelOutput(
  id: string,
  name: string,
  result: Extract<CommandResult, { kind: 'text' | 'completed' }>,
): CommandOutput {
  return { id, name, text: result.text ?? '', markdown: result.kind === 'text' && !!result.markdown };
}

/**
 * The command output panel: a side panel like Files, beside the conversation from the inline
 * breakpoint and a sheet below it, so a long output never grows the composer. Plain output is
 * terminal output, so it keeps its lines in mono; Markdown output renders as Markdown.
 */
export function CommandOutputPanel({
  output,
  inline,
  open,
  onClose,
  onClosed,
}: Readonly<{
  output: CommandOutput;
  inline: boolean;
  /** False while the panel leaves; `onClosed` follows, and the owner unmounts it. */
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}>) {
  const scroller = useKeptScroll();
  const heading = outputHeading(output);
  const Icon = output.title ? SquareTerminal : SquareSlash;
  const label = `Output of ${heading}`;
  return (
    <SidePanel inline={inline} open={open} onClose={onClose} onClosed={onClosed} label="Command output">
      {/* Marks the panel's content, so a close returns focus only when focus was in here. */}
      <div data-command-output="" className="contents">
        <PanelHeader
          title={
            <>
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 truncate text-title text-ink" title={output.title}>
                {heading}
              </span>
              <span className="flex-1" />
            </>
          }
          end={<PanelClose label="Close command output" onClick={onClose} />}
        />
        <div
          key={output.id}
          ref={scroller}
          role="region"
          aria-label={label}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pb-4"
        >
          {output.shell ? (
            <BackgroundOutput sessionId={output.shell.sessionId} taskId={output.shell.taskId} />
          ) : output.markdown ? (
            <Markdown text={output.text} />
          ) : (
            <OutputPre>{output.text}</OutputPre>
          )}
        </div>
      </div>
    </SidePanel>
  );
}
