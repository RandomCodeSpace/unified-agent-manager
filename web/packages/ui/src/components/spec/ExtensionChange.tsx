import { useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SpecExtension, type SpecExtensionProject, type SpecState } from '../../api';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { OrgChip } from './OrgFiles';

const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm break-all">{s}</code>;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** read-write in amber, read-only in green, as the catalogs name an extension's effect. */
export function EffectChip({ effect }: Readonly<{ effect: string }>) {
  if (!effect) return null;
  return (
    <OrgChip tone={effect === 'read-only' ? 'green' : effect === 'read-write' ? 'amber' : 'plain'}>{effect}</OrgChip>
  );
}

/** Spec Kit's own command for the change, as UAM runs it (the catalog's address goes in its environment, not here). */
function command(action: 'install' | 'remove', e: SpecExtension) {
  if (action === 'remove') return `specify extension remove ${e.id} --force --keep-config`;
  return e.builtin ? `specify extension add ${e.id}` : `specify extension add ${e.id} --version ${e.version}`;
}

/** What Install or Remove is about to change: one extension in one Project, through the instance that listed it. */
export interface Change {
  action: 'install' | 'remove';
  ext: SpecExtension;
  project: SpecExtensionProject;
  client: ReturnType<typeof useApi>;
}

/** Install or Remove's confirmation (r7 A): what UAM runs, where from and what it adds, then Spec Kit's answer. */
export function ChangeDialog({
  change: { action, ext: e, project },
  catalogUrl,
  open,
  onOpenChange,
  onClosed,
  onDone,
  finalFocus,
}: Readonly<{
  change: Change;
  catalogUrl: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
  finalFocus: () => HTMLElement | null;
  /** The command went through: the Project's spec state after it. */
  onDone: (state: SpecState) => void;
}>) {
  const api = useApi();
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<{ reason: string; tail?: string } | null>(null);
  // A second press before the first re-renders must not run the command twice.
  const inFlight = useRef(false);
  const install = action === 'install';
  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    setFailure(null);
    try {
      const r = await api.changeSpecExtension(project.id, { action, id: e.id, version: e.version, source: e.source });
      if (r.ok) onDone(r.state);
      else setFailure({ reason: `Spec Kit ended with exit code ${r.exit_code}.`, tail: r.stderr_tail.trim() });
    } catch (err) {
      setFailure({ reason: describeError(err) });
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  }
  return (
    <Dialog
      open={open}
      finalFocus={finalFocus}
      onOpenChange={(o) => !running && onOpenChange(o)}
      onClosed={onClosed}
      className="max-w-sheet-wide"
      title={
        <span className="flex items-start gap-3">
          <span className="min-w-0 flex-1 break-words">
            {install ? `Install ${e.name} in ${project.name}` : `Remove ${e.name} from ${project.name}`}
          </span>
          <span className="mt-1 shrink-0">
            <EffectChip effect={e.effect} />
          </span>
        </span>
      }
      footer={
        <>
          <span className="mr-auto self-center text-caption text-muted max-sm:basis-full">
            Not committed. Review it in Changes.
          </span>
          <Button disabled={running} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={install ? 'primary' : 'danger'}
            loading={running}
            disabled={running}
            onClick={() => void run()}
          >
            {install ? 'Install' : 'Remove'}
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-ui">
        <dt className="text-muted">UAM runs</dt>
        <dd className="min-w-0">{code(command(action, e))}</dd>
        <dt className="text-muted">From</dt>
        <dd className="min-w-0">
          {e.builtin ? (
            'Built-in'
          ) : (
            <>
              {e.source} catalog{catalogUrl && <> · {code(catalogUrl)}</>}
            </>
          )}
        </dd>
        {install && (
          <>
            <dt className="text-muted">Adds</dt>
            <dd className="min-w-0">
              {plural(e.commands, 'command')}, {plural(e.hooks, 'hook')}
            </dd>
          </>
        )}
      </dl>
      {install ? (
        <p className="mt-4 rounded-md bg-warning-wash px-2.5 py-2 text-ui text-warning">
          An extension's scripts and hooks run in this Project's threads. Install only what your team trusts.
        </p>
      ) : (
        <p className="mt-4 text-ui text-body">Keeps its config files.</p>
      )}
      {failure && (
        <div role="alert" className="mt-3 flex flex-col gap-1.5">
          <p className="text-ui text-error">{failure.reason}</p>
          {failure.tail && (
            <pre className="max-h-48 overflow-auto rounded-md bg-sunken p-2 font-mono text-code-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-body">
              {failure.tail}
            </pre>
          )}
        </div>
      )}
    </Dialog>
  );
}
