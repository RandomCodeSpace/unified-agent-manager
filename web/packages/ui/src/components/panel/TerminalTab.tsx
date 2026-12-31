import { CopyButton, Dot, Text } from '@nodaic/ui';
import { Fragment, useMemo } from 'react';
import { useApi } from '../../ApiContext';
import type { Project, SessionDetail } from '../../api';
import { readOnly } from '../../api';
import { cn } from '../../lib/cn';
import { outputHeading, outputKey, shellOutput, type CommandOutput } from '../../lib/commandOutput';
import { backgroundCommands, commandRunning, commandStatus, type BackgroundCommand } from '../../lib/subagents';
import { isRunning, ownTerminal, type Terminal } from '../../lib/terminals';
import { PlaceContext, type OpenOutput, type Opened } from '../../lib/threadPanel';
import { useShellOutput } from '../../lib/useShellOutput';
import { useStopCommand } from '../StopCommand';
import { Button } from '../ui/button';
import { PanelBar, PanelLine } from '../ui/side-panel';
import { Elapsed } from '../workColumn/runs';
import { CommandRead, ShellRead } from './CommandRead';
import { NameMenu } from './NameMenu';
import { OwnTerminal, RunningTime, useTerminal } from './OwnTerminal';

const OWN = 'own';

/** The folder that the next command runs in, from the name of the first one on. */
export function shownFolder(first: string, now = first): string {
  const name = first.split('/').filter(Boolean).pop() ?? first;
  if (now === first) return name;
  return now.startsWith(`${first}/`) ? `${name}${now.slice(first.length)}` : now;
}

/** The outputs that are open, and the commands of the agents that have one. */
function useOutputs(session: SessionDetail, open: Opened<OpenOutput>) {
  const { id, background_tasks } = session;
  return useMemo(() => {
    const commands = backgroundCommands(background_tasks).filter((c) => !c.output_unreadable);
    const shells = new Map(commands.map((c) => [outputKey(shellOutput(id, c)), c]));
    return { commands, shells, others: open.docs.filter((doc) => !shells.has(doc.key)) };
  }, [id, background_tasks, open.docs]);
}

/**
 * Terminal: the owner's own commands, and by their names the commands that agents run in the background and the outputs
 * that somebody opened.
 */
export function TerminalTab({
  session,
  project,
  outputs,
  asked,
  onShow,
  onOpen,
  onAdd,
}: Readonly<{
  session: SessionDetail;
  /** The folder's Project; without one there is no terminal, only outputs. */
  project?: Project;
  outputs: Opened<OpenOutput>;
  /** The owner opened it, not only its tab. */
  asked: boolean;
  /** Shows one that is open, or (null) the owner's terminal. */
  onShow: (key: string | null) => void;
  onOpen: (output: OpenOutput['output']) => void;
  /** Puts a command and its output in the message; absent where the Thread takes none. */
  onAdd?: (text: string) => void;
}>) {
  const { commands, shells, others } = useOutputs(session, outputs);
  const doc = outputs.docs.find(({ key }) => key === outputs.shown);
  const groups = [
    { label: 'You', options: [{ value: OWN, label: 'Your terminal' }] },
    {
      label: 'Agents',
      options: commands.map((c) => ({
        value: outputKey(shellOutput(session.id, c)),
        label: c.description || c.command,
        detail: c.description ? c.command : undefined,
        end: commandRunning(c) ? <Dot tone="work" label="running" /> : undefined,
      })),
    },
    { label: 'Outputs', options: others.map(({ key, output }) => ({ value: key, label: outputHeading(output) })) },
  ];
  const show = (value: string) => {
    if (value === OWN) return onShow(null);
    const shell = shells.get(value);
    if (shell) onOpen(shellOutput(session.id, shell));
    else onShow(value);
  };
  const names = { groups, value: doc?.key ?? OWN, what: 'another output', onShow: show };
  if (!doc) {
    const terminal = ownTerminal(session, project);
    return project && terminal ? (
      <Own key={session.worktree ? session.id : project.id} {...{ session, project, terminal, names, asked, onAdd }} />
    ) : (
      <PanelBar className="border-b border-hairline">
        <NameMenu {...names} name="Terminal" />
        <Text as="span" size="s" tone="neutral">
          The project of this thread is gone.
        </Text>
      </PanelBar>
    );
  }
  return (
    <PlaceContext value={doc.place}>
      {doc.output.shell ? (
        <Shell
          key={doc.key}
          {...{ session, names }}
          output={doc.output}
          shell={doc.output.shell}
          command={shells.get(doc.key)}
        />
      ) : (
        <Fragment key={doc.key}>
          <OutputBar
            {...{ session, names }}
            output={doc.output}
            text={doc.output.markdown || doc.output.reasons ? doc.output.text : ''}
          />
          <CommandRead output={doc.output} />
        </Fragment>
      )}
    </PlaceContext>
  );
}

type Names = Omit<Parameters<typeof NameMenu>[0], 'name'>;

function Own({
  session,
  project,
  terminal,
  names,
  asked,
  onAdd,
}: Readonly<{
  session: SessionDetail;
  project: Project;
  terminal: Terminal;
  names: Names;
  asked: boolean;
  onAdd?: (text: string) => void;
}>) {
  const api = useApi();
  const { runs, cwd } = useTerminal(terminal);
  const last = runs.at(-1);
  const active = isRunning(last) ? last : undefined;
  const first = session.worktree?.path ?? project.dir;
  const dir = cwd ?? first;
  // No Project's folders are UAM's own: the bar names a folder only outside them.
  const hidden = project.scratch && (dir === project.dir || dir.startsWith(`${project.dir}/`));
  // What a screen reader hears of a command as it ends; the log itself would read every line.
  const said = active ? 'Running' : last && !isRunning(last) ? ended(last) : '';
  return (
    <>
      <PanelBar>
        <NameMenu {...names} name="Your terminal" />
        <Text as="span" size="s" tone="neutral" className="min-w-0 flex-1 truncate" title={hidden ? undefined : dir}>
          {!hidden && `in ${shownFolder(first, dir)}`}
        </Text>
        <output className="sr-only">{said}</output>
        {active && (
          <Text as="span" size="s" tone="neutral" className="shrink-0 tabular-nums">
            <RunningTime key={active.id} since={active.startedAt} />
          </Text>
        )}
        {active ? (
          <Button size="sm" variant="secondary" aria-label="Stop command" onClick={() => terminal.stop(api)}>
            Stop
          </Button>
        ) : (
          <Button size="sm" tone="neutral" disabled={!runs.length} onClick={() => terminal.clear()}>
            Clear
          </Button>
        )}
      </PanelBar>
      <OwnTerminal terminal={terminal} asked={asked} onAdd={onAdd} />
    </>
  );
}

const ended = ({ done, problem }: { done?: { code: number; canceled: boolean }; problem?: string }) =>
  done?.canceled ? 'Stopped' : done && !problem ? `Exit ${done.code}` : 'Failed';

interface OutputProps {
  session: SessionDetail;
  output: CommandOutput;
  command?: BackgroundCommand;
  names: Names;
}

function Shell({ shell, ...props }: Readonly<OutputProps & { shell: NonNullable<CommandOutput['shell']> }>) {
  const { output, command } = props;
  const read = useShellOutput(shell.sessionId, shell.taskId);
  const running = !!command && commandRunning(command);
  return (
    <>
      {/* What ended has Copy below it. */}
      <OutputBar {...props} text={running ? read.out.text : ''} />
      <ShellRead output={output} read={read} status={command && commandStatus(command)} />
    </>
  );
}

/** The line above an output: its name, how long its command runs, and Stop. */
function OutputBar({ session, output, command, names, text }: Readonly<OutputProps & { text: string }>) {
  const { stop, ask, question } = useStopCommand(session.id, command);
  const running = !!command && commandRunning(command);
  const heading = outputHeading(output);
  return (
    <>
      <PanelBar>
        <NameMenu
          {...names}
          name={output.description || heading}
          title={heading}
          mark={running ? <Dot tone="work" label="running" /> : undefined}
        />
        <Text as="span" size="s" tone="neutral" className={cn('min-w-0 flex-1 truncate', running && 'tabular-nums')}>
          {command && <Elapsed start={command.started_at} end={command.ended_at} running={running} />}
        </Text>
        {stop?.step === 'failed' && (
          <Text as="span" size="s" tone="danger" className="min-w-0 truncate" role="alert" title={stop.error}>
            {stop.error}
          </Text>
        )}
        {text && (
          <CopyButton text={text} label={output.reasons ? 'Copy the command' : 'Copy the output'} size="small" />
        )}
        {running && !readOnly(session) && !command.stop_refused && (
          <Button
            size="sm"
            variant="secondary"
            aria-haspopup="dialog"
            loading={stop?.step === 'pending'}
            disabled={stop?.step === 'requested'}
            onClick={ask}
          >
            {stop?.step === 'requested' ? 'Stop requested' : 'Stop…'}
          </Button>
        )}
      </PanelBar>
      {running && command.stop_refused && <PanelLine>UAM cannot stop it. It runs until it ends.</PanelLine>}
      {question}
    </>
  );
}
