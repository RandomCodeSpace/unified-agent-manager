// The demo's Revert and its undo over the changed files (internal/web/revert_undo.go).
import type { Reverted } from '../api';
import type { MockChange } from './data';

type Answer = [status: number, body?: unknown];
const refuse = (status: number, code: string, error: string, path?: string): Answer => [
  status,
  { error, code, ...(path ? { refs: [path] } : {}) },
];

export function revertsMock(changes: () => Record<string, MockChange[]>) {
  /** What each revert took away: the file as listed before it, its place in the list and its patch after the revert. */
  const kept: { undo: string; task: string; project: string; before: MockChange; at: number; left?: string }[] = [];
  let reverts = 0;
  const patchOf = (project: string, path: string) => changes()[project]?.find((f) => f.path === path)?.patch;

  function revert(
    task: string,
    project: string,
    { path, hunk, undo }: { path: string; hunk?: string; undo?: boolean },
  ): Answer {
    const list = changes()[project] ?? [];
    const f = list.find((x) => x.path === path && x.by?.includes(task));
    if (!f) return [400, { error: 'path is not among the files this thread edited' }];
    if (undo && f.large)
      return refuse(
        409,
        'no_undo',
        'This revert could not be undone, because what it takes away is too large or is not a normal file.',
        path,
      );
    const before = { ...f };
    const at = list.indexOf(f);
    // A hunk leaves the patch; the last one, or the whole file, takes the file off the list.
    const from = hunk ? f.patch.indexOf(hunk.split('\n')[0]) : -1;
    if (from >= 0) f.patch = f.patch.slice(0, from) + f.patch.slice(from + hunk!.length);
    if (!hunk || !f.patch.includes('\n@@')) changes()[project] = list.filter((x) => x !== f);
    if (before.large) return [200, { ok: true } satisfies Reverted];
    const id = `undo-${++reverts}`;
    kept.push({ undo: id, task, project, before, at, left: patchOf(project, path) });
    return [200, { ok: true, undo: id } satisfies Reverted];
  }

  function undoRevert(task: string, undo: string): Answer {
    const i = kept.findIndex((u) => u.undo === undo && u.task === task);
    if (i < 0)
      return refuse(
        410,
        'undo_gone',
        'This revert is undone already, it is too old to undo, or UAM started again after it.',
      );
    const { project, before, at, left } = kept[i];
    const { path } = before;
    const later = kept.slice(i + 1).some((u) => u.project === project && u.before.path === path);
    if (later || patchOf(project, path) !== left)
      return refuse(
        409,
        'undo_changed',
        later
          ? `Undo the later revert of ${path} first.`
          : `${path} changed after the revert. Undo would lose that change.`,
        path,
      );
    kept.splice(i, 1);
    const list = (changes()[project] ?? []).filter((f) => f.path !== path);
    changes()[project] = [...list.slice(0, at), before, ...list.slice(at)];
    return [204];
  }

  return { revert, undoRevert };
}
