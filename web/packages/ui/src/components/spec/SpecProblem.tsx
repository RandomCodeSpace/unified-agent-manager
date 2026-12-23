// Why a spec tool cannot be used here, in words, and the restart that fixes one of the reasons.
import { useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type ServiceStatus, type SpecProblem, type SpecToolStatus } from '../../api';
import { SPEC_TOOL_LABEL } from '../../lib/spec';
import { Button } from '../ui/button';
import { useApp } from '../common';
import { RestartConfirm, clearRestartReceipt, restartBusyCount, saveRestartReceipt } from '../UamService';
import { CLI, WORK } from './SpecParts';

/**
 * What a problem says, with no install or upgrade instructions: the owner installs the tools their own way. `files`:
 * the Thread has a feature whose files the Feature panel still lists.
 */
export function problemWords(
  t: SpecToolStatus,
  problem: Exclude<SpecProblem, ''>,
  files: boolean,
): { title: string; body: ReactNode } {
  const name = t.label || SPEC_TOOL_LABEL[t.tool];
  const cli = <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{CLI[t.tool]}</code>;
  switch (problem) {
    case 'unsupported_version':
      return {
        title: t.version
          ? `This Project uses ${name} ${t.version}, which this UAM doesn't support yet.`
          : `This Project uses a ${name} setup this UAM doesn't support yet.`,
        body: `UAM guides ${name} ${t.supported}.${files ? ` You can still open this ${WORK[t.tool].thing}'s files.` : ''}`,
      };
    case 'cli_missing':
      return {
        title: `This Project uses ${name}, but the ${name} CLI is not installed.`,
        body: <>Its steps call {cli}, which UAM cannot find. Check again once it is on this machine.</>,
      };
    case 'cli_outside_path':
      return {
        title: `${name} is installed, but UAM cannot see it yet.`,
        body: (
          <>
            Found at <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{t.cli.path}</code> in your
            login shell, outside the PATH UAM started with. A restart picks it up; running threads continue after it.
          </>
        ),
      };
    case 'not_for_copilot':
      return {
        title: `This Project uses ${name}, but not for Copilot.`,
        body: `It was set up for another agent, so Copilot has no ${name} steps.${
          t.setup?.mode === 'add_copilot'
            ? ` Set it up for Copilot to use them here.`
            : ' Check again once it has them.'
        }`,
      };
    case 'store_elsewhere':
      return {
        title: `This Project keeps its ${name} specs outside the repository.`,
        body: `Its config sets a store, and UAM reads only inside the thread's folder, so it cannot follow the steps.`,
      };
  }
}

/**
 * Restart UAM for a CLI UAM's PATH misses, as the logo menu's: at once with no Thread busy, else after the confirm that
 * names the busy Threads (Restart now first, then Restart when idle, then Cancel).
 */
export function RestartButton({
  disabled,
  onError,
}: Readonly<{ disabled: boolean; onError: (reason: string) => void }>) {
  const api = useApi();
  const { refreshMeta } = useApp();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [pressing, setPressing] = useState(false);
  const [confirm, setConfirm] = useState<ServiceStatus | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState<'now' | 'idle' | null>(null);
  async function restart(status: ServiceStatus, now: boolean, kind?: 'now' | 'idle') {
    setRunning(kind ?? null);
    saveRestartReceipt(status, now);
    try {
      await api.restartService({ now });
      setConfirmOpen(false);
      refreshMeta();
    } catch (e) {
      clearRestartReceipt();
      onError(`Could not restart: ${describeError(e)}`);
    } finally {
      setRunning(null);
    }
  }
  async function press() {
    onError('');
    setPressing(true);
    try {
      const status = await api.service();
      if (status.error) onError(`Could not restart: ${status.error}`);
      else if (status.restart === 'pending' || status.restart === 'restarting') refreshMeta();
      else if (restartBusyCount(status) > 0) {
        setConfirm(status);
        setConfirmOpen(true);
      } else await restart(status, false);
    } catch (e) {
      onError(`Could not restart: ${describeError(e)}`);
    } finally {
      setPressing(false);
    }
  }
  return (
    <>
      <Button ref={setAnchor} size="sm" variant="primary" disabled={disabled || pressing} onClick={() => void press()}>
        Restart UAM
      </Button>
      {confirm && (
        <RestartConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onClosed={() => setConfirm(null)}
          anchor={anchor}
          side="bottom"
          align="end"
          busy={confirm.busy ?? []}
          busyTotal={restartBusyCount(confirm)}
          runningAction={running}
          onForce={() => void restart(confirm, true, 'now')}
          onIdle={() => void restart(confirm, false, 'idle')}
        />
      )}
    </>
  );
}
