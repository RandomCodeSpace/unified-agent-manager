// What a permission would do: the change of a file, a command with what is dangerous in it, or the path or address.
import { Code, CodeBlock, CopyButton, IconButton, Text } from '@nodaic/ui';
import { PanelRight, TriangleAlert } from 'lucide-react';
import { Suspense, useRef, type ReactNode } from 'react';
import type { SessionDetail } from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { plural } from '../../lib/plural';
import type { PermissionFacts } from '../../lib/requests';
import type { ShellRequest } from '../../lib/shellRisk';
import type { CommandOutput } from '../CommandOutput';
import { Note, useApp } from '../common';
import { DirectoryAccess } from '../DirectoryAccess';
import { assistedNote } from '../interactions/permission';
import { Button } from '../ui/button';
import type { Asking } from '../composer/shared';

const InlinePatch = lazyAgain(() => import('../changes/fileView').then((m) => ({ default: m.InlinePatch })));

export function PermissionBody({
  asking: { interaction, permitted },
  facts,
  session,
  onOutput,
}: Readonly<{
  asking: Asking;
  facts: PermissionFacts;
  session: SessionDetail;
  /** Shows a text in the right column. */
  onOutput?: (output: CommandOutput) => void;
}>) {
  const { meta } = useApp();
  const { shell, write, text } = facts;
  const grants =
    permitted &&
    session.capabilities.directory_grants &&
    interaction.path_access &&
    interaction.options?.some((o) => o.allow_once && !o.reject);
  return (
    <>
      {/* The agent's own words. */}
      {interaction.intention && <Text className="[overflow-wrap:anywhere]">{interaction.intention}</Text>}
      {write && <ProposedChange {...write} />}
      {text && (
        // A break after a hyphen ("rm -" / "f") would misstate what is allowed: only spaces break the lines.
        <CodeBlock translate="no" variant="quiet" copy="none" wrap label="Details" code={text} />
      )}
      {shell && <Command key={interaction.id} id={interaction.id} shell={shell} onOutput={onOutput} />}
      {interaction.assisted && <Note>{assistedNote(interaction.assisted, meta)}</Note>}
      {interaction.hold && <Note>{interaction.hold}</Note>}
      {!permitted && <Note>This agent does not take decisions from here.</Note>}
      {grants && <DirectoryAccess key={session.id} id={session.id} collapsed pending />}
    </>
  );
}

function ProposedChange({ path, patch }: Readonly<{ path: string; patch: string }>) {
  return (
    <div role="region" aria-label="Proposed change">
      {/^@@ /m.test(patch) ? (
        <Suspense
          fallback={
            <p role="status" className="text-caption text-muted">
              Loading the diff viewer…
            </p>
          }
        >
          <InlinePatch path={path} text={patch} />
        </Suspense>
      ) : (
        <p className="text-caption text-muted">
          <Code>{path}</Code>: no text change to show.
        </p>
      )}
    </div>
  );
}

/** A reason to look twice, in the color of what needs a person. */
function Warning({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <Text size="s" tone="attention" className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </Text>
  );
}

/**
 * The command, whole. One of many lines has beside it what it does that a person must know, each with its lines: a press
 * on a line number shows that line. A short one has these words in one line.
 */
function Command({
  id,
  shell: { command, warning, unsandboxed, unsandboxedWhy, outside, reasons },
  onOutput,
}: Readonly<{ id: string; shell: ShellRequest; onOutput?: (output: CommandOutput) => void }>) {
  const block = useRef<HTMLElement>(null);
  const lines = command.split('\n');
  const said = (
    <>
      {unsandboxed && <Warning>Runs outside the sandbox{unsandboxedWhy && `: ${unsandboxedWhy}`}</Warning>}
      {warning && <Warning>Copilot warns: {warning}</Warning>}
    </>
  );
  if (lines.length < 2)
    return (
      <>
        <CodeBlock
          translate="no"
          variant="quiet"
          copy="hover"
          copyLabel="Copy the command"
          wrap
          label="Command"
          code={command}
        />
        {said}
        {reasons.length > 0 && <Warning>{reasons.map((r) => r.words).join(' · ')}</Warning>}
      </>
    );
  const marked = [...new Set(reasons.flatMap((r) => r.lines))];
  const lead = `${plural(lines.length, 'line')}${outside ? ', outside the project' : ''}`;
  /** Only the box of the command moves, and the question around it: the page keeps its place. */
  const goTo = (line: number) =>
    block.current?.querySelectorAll('pre > code > *')[line - 1]?.scrollIntoView({ block: 'center', inline: 'nearest' });
  return (
    <div className="grid grid-cols-1 gap-x-5 gap-y-2 @min-[53.75rem]/toolbar:grid-cols-[18.5rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-h-7 items-center gap-1">
          <Text strong="medium" className="min-w-0 flex-1 text-ink">
            {lead}
          </Text>
          <CopyButton size="small" text={command} label="Copy the command" />
          {onOutput && (
            <IconButton
              size="small"
              label="Read it in the right column"
              onClick={() =>
                onOutput({
                  id: `ask ${id}`,
                  name: 'command',
                  title: 'The command that waits',
                  text: command,
                  markdown: false,
                  marked,
                })
              }
            >
              <PanelRight />
            </IconButton>
          )}
        </div>
        {said}
        {reasons.length > 0 && (
          <ul className="flex flex-col gap-1">
            {reasons.map((reason) => (
              <li key={reason.words} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2">
                <Text as="span" size="s" tone="attention" strong>
                  {reason.words}
                </Text>
                <Text as="span" size="s" tone="neutral" numeric>
                  {reason.lines.length > 1 ? 'lines ' : 'line '}
                  {reason.lines.map((line, i) => (
                    <span key={line}>
                      {i > 0 && ', '}
                      <Text as="span" size="s" tone="info">
                        <Button
                          variant="link"
                          quiet
                          aria-label={`${reason.words}: show line ${line}`}
                          onClick={() => goTo(line)}
                        >
                          {line}
                        </Button>
                      </Text>
                    </span>
                  ))}
                </Text>
                <code translate="no" className="col-span-2 truncate font-mono text-caption">
                  {lines[reason.lines[0] - 1].trim()}
                </code>
              </li>
            ))}
          </ul>
        )}
      </div>
      <CodeBlock
        ref={block}
        translate="no"
        variant="quiet"
        copy="none"
        wrap
        lineNumbers
        marked={marked}
        label="Command"
        code={command}
        className="self-start @min-[53.75rem]/toolbar:[&>pre]:max-h-[calc(var(--ask-height)-0.625rem)]"
      />
    </div>
  );
}
