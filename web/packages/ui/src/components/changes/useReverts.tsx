// Revert in Changes: it acts at once and leaves a line with Undo at its place (`reverted` of Nodaic's CodeFiles). Where it
// cannot be undone, it asks first. Work can be lost here.
import { ConfirmDialog, type CodeReverted } from '@nodaic/ui';
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, errorCode, readOnly, type ChangeFile, type FileDiff, type SessionSummary } from '../../api';
import { keptMap } from '../../lib/kept';
import { hunkText } from '../../lib/lens';
import { useApp } from '../common/primitives';
import { useConfirm } from '../ui/confirm';
import type { DiffHunk } from './patch';

/** With the start of the service that it was made in: the next one cannot undo it. */
type Kept = CodeReverted & { started?: string };
/** They are there again when the Thread is; the service keeps what they need for longer, until it ends. */
const kept = keptMap<readonly Kept[]>(32);
/** Changes and an open file both show them. */
const readers = new Set<() => void>();
const NONE: readonly Kept[] = [];
const subscribe = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};

/** A part of a diff that somebody reverts. */
export interface Part {
  /** The diff that it is of: the next one does not have it. */
  file: FileDiff;
  hunk: DiffHunk;
}
interface Asked {
  file: ChangeFile;
  part?: Part;
}

/** A committed rename reverts as a pair: its old path comes back and the new one goes. */
const renamedBack = (f: ChangeFile) => !!f.committed && f.status === 'renamed' && !!f.old_path;

const count = (h: DiffHunk, sign: string) => h.lines.filter((line) => line[0] === sign).length;

/** `listed`: the changed files that are there now. */
export function useReverts(session: SessionSummary, refresh: () => void, listed: readonly ChangeFile[]) {
  const api = useApi();
  const { id } = session;
  const started = useApp().meta?.started;
  const all = useSyncExternalStore(
    subscribe,
    useCallback(() => kept.get(id) ?? NONE, [id]),
  );
  const list = useMemo(() => all.filter((r) => !r.started || !started || r.started === started), [all, started]);
  const change = (next: (was: readonly Kept[]) => readonly Kept[]) => {
    kept.set(id, next(kept.get(id) ?? NONE));
    for (const read of readers) read();
  };
  const confirm = useConfirm<Asked>();
  const [error, setError] = useState<string | null>(null);
  /** The revert that runs, or whose new diff is not here yet. */
  const [running, setRunning] = useState<{ path: string; part?: Part } | null>(null);
  // With its last part the file went. The same change can come back, by Undo or by the agent, and the same diff with it.
  if (running?.part && !listed.some((f) => f.path === running.path)) setRunning(null);
  const editable = !readOnly(session);
  const revertible = (f: ChangeFile) => editable && !f.session_tracked && !f.no_revert;

  const send = async ({ file: f, part }: Asked, undo: boolean) => {
    setError(null);
    setRunning({ path: f.path, part });
    try {
      const { undo: name } = await (part
        ? api.revertChange(id, f.path, hunkText(part.hunk), undefined, undefined, undo || undefined)
        : api.revertChange(
            id,
            f.path,
            undefined,
            f.digest,
            renamedBack(f) ? f.old_path : undefined,
            undo || undefined,
          ));
      if (name) {
        const [added, removed] = part ? [count(part.hunk, '+'), count(part.hunk, '-')] : [f.additions, f.deletions];
        // All of a file stands at its start.
        change((was) => [...was, { id: name, path: f.path, line: part?.hunk.oldStart ?? 0, added, removed, started }]);
      }
      if (!part) setRunning(null);
      refresh();
    } catch (e) {
      setRunning(null);
      if (undo && errorCode(e) === 'no_undo') return confirm.ask({ file: f, part });
      // The service's refusal often names the file already, as "<path>: why".
      const message = describeError(e);
      setError(message.includes(`${f.path}:`) ? message : `Could not revert ${f.path}: ${message}`);
    }
  };
  /** Reverts the file, or one part of it. */
  const revert = (file: ChangeFile, part?: Part) =>
    file.undoable ? void send({ file, part }, true) : confirm.ask({ file, part });
  /** The undo that runs: a second press does nothing. */
  const undoing = useRef<string>(undefined);
  const undo = async (r: CodeReverted) => {
    if (undoing.current === r.id) return;
    undoing.current = r.id;
    setError(null);
    try {
      await api.undoRevert(id, r.id);
      drop(r);
      setRunning((now) => (now?.path === r.path ? null : now));
      refresh();
    } catch (e) {
      // Nothing can undo it any more. Another reason can go away, so its Undo stays.
      if (errorCode(e) === 'undo_gone') drop(r);
      setError(`Could not undo the revert in ${r.path}: ${describeError(e)}`);
    } finally {
      undoing.current = undefined;
    }
  };
  const drop = (r: CodeReverted) => change((was) => was.filter((x) => x.id !== r.id));
  return { revertible, revert, reverted: list, undo, running, error, confirm, send };
}

/** The question before a revert that cannot be undone. */
export function RevertDialog({ confirm, send }: Readonly<Pick<ReturnType<typeof useReverts>, 'confirm' | 'send'>>) {
  const { file: f, part } = confirm.target ?? {};
  const back = f && !part && renamedBack(f);
  const gone = f && (f.status === 'untracked' || f.status === 'added') ? ': the new file is deleted' : '';
  let text: string | undefined;
  if (f && part) text = `This part of ${f.path} goes back to how it was before this thread changed it.`;
  else if (f && back)
    text = `${f.old_path} comes back as it was before this thread committed or changed it, and ${f.path} is deleted. Any other changes made to them are lost too.`;
  else if (f)
    text = `${f.path} goes back to how it was before this thread ${f.committed ? 'committed or changed' : 'changed'} it${gone}. Any other changes made to it are lost too.`;
  return (
    <ConfirmDialog
      {...confirm.props}
      title={part ? 'Revert this part?' : 'Revert this file?'}
      description={text && `${text} You cannot undo this.`}
      confirmLabel={part ? 'Revert part' : 'Revert file'}
      variant="danger"
      onConfirm={() => confirm.target && void send(confirm.target, false)}
    />
  );
}
