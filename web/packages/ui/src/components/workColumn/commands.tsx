import { memo } from 'react';
import { commandRunning, commandStatus, workCount, workCountText } from '../../lib/subagents';
import { useActions, useScope } from '../Subagents';
import { CommandRow } from './commandRow';
import { Head, SECTION, useOpened, useStays } from './parts';
import { hasEnded, Runs } from './runs';

/** Commands: the background commands, a row each, which a press opens in its place. The head opens the page Commands. */
export const CommandsSection = memo(function CommandsSection({ sessionId }: Readonly<{ sessionId: string }>) {
  const actions = useActions();
  const commands = useScope((d) => d.background);
  const [opened, onOpen] = useOpened();
  const stays = useStays(opened, !!commands?.some((c) => c.id === opened && hasEnded(commandStatus(c))));
  if (!actions || !commands?.length) return null;
  return (
    <section data-work-section="commands" aria-label="Commands" className={SECTION}>
      <Head
        label="Commands"
        right={workCountText(workCount(commands.map(commandRunning)))}
        title="Show every command"
        action="Show every command"
        onOpen={() => actions.open({ kind: 'commands' })}
      />
      <Runs
        label="Commands"
        items={commands}
        status={commandStatus}
        stays={(c) => c.id === stays}
        row={(c) => <CommandRow key={c.id} c={c} open={c.id === opened} onOpen={onOpen} />}
        storageKey={`${sessionId}:commands`}
      />
    </section>
  );
});
