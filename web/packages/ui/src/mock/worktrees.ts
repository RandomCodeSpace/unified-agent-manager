// Settings → Projects and worktrees in mock mode: the Thread worktrees under ~/.uam/worktrees, the disk, and the removal log.
// `?mock&disk=low` drops free space under the 10% line; `?mock&worktree=unread` has one whose files cannot be read.
import type {
  CleanResult,
  DiskInfo,
  KeptBranch,
  RemovedWorktree,
  UncommittedFile,
  WorktreeEntry,
  Worktrees,
} from '../api';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const ROOT = '/home/user/.uam/worktrees';
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const row = (project: string, slug: string, size: number, rest: Partial<WorktreeEntry>): WorktreeEntry => ({
  path: `${ROOT}/${project}/${slug}`,
  branch: `uam/${slug}`,
  size_bytes: size,
  uncommitted: 0,
  unpushed: 0,
  ...rest,
});

/** What is in no commit in a worktree of the demo. */
const LEFT: UncommittedFile[] = [
  { path: 'internal/vterm/redraw.go', status: 'modified' },
  { path: 'notes/redraw.md', status: 'untracked' },
];

/** `dir` is Settings' folder for new worktrees, absent for the default. */
export function worktreesMock() {
  const query = new URLSearchParams(window.location.search);
  const low = query.get('disk') === 'low';
  const disk: DiskInfo = low
    ? { total_bytes: 387 * GB, free_bytes: 31 * GB, low: true }
    : { total_bytes: 387 * GB, free_bytes: 64 * GB, low: false };
  let rows: WorktreeEntry[] = [
    row('unified-agent-manager', 'fix-reattach-redraw', 1.92 * GB, {
      project_id: 'p1',
      task_id: 't1',
      thread: 'Fix re-attach redraw regression',
      stage: 'active',
      uncommitted: 2,
      unpushed: 3,
    }),
    row('unified-agent-manager', 'doctor-terminal-line', 1.71 * GB, {
      project_id: 'p1',
      task_id: 't3',
      thread: 'Doctor: add terminal line',
      stage: 'active',
      incomplete: query.get('worktree') === 'unread' || undefined,
    }),
    row('unified-agent-manager', 'pin-actions-node-24', 1.4 * GB, {
      project_id: 'p1',
      task_id: 't12',
      thread: 'Pin GitHub Actions to Node 24',
      stage: 'archived',
      uncommitted: 1,
      unpushed: 2,
      kept: '1 file not committed',
    }),
    row('notes-site', 'a11y-post-template', 412 * MB, {
      project_id: 'p3',
      task_id: 't8',
      thread: 'Accessibility pass on the post template',
      stage: 'active',
      unpushed: 1,
    }),
  ];
  // One is merged since the last clean-up; the others stay, each for its own reason.
  let branches: KeptBranch[] = [
    {
      project_id: 'p1',
      task_id: 't11',
      thread: 'Speed up the replay test',
      stage: 'settled',
      branch: 'uam/speed-up-replay-test',
      tip: 'a'.repeat(40),
      kept: 'merged: goes with the next clean-up',
      commits: 0,
      pushed: true,
    },
    {
      project_id: 'p1',
      task_id: 't12',
      thread: 'Try a shorter status line',
      stage: 'archived',
      branch: 'uam/shorter-status-line',
      tip: 'b'.repeat(40),
      kept: 'not merged',
      commits: 3,
    },
    {
      project_id: 'p3',
      branch: 'uam/post-reading-time',
      tip: 'c'.repeat(40),
      kept: 'pull request #12 is open',
      url: 'https://github.com/example/notes-site/pull/12',
      commits: 0,
      pushed: true,
    },
  ];
  const remote = {
    deleted: 7,
    refused: [
      {
        branch: 'uam/release-notes',
        reason: 'You can only delete protected branches using the web interface.',
      },
    ],
  };
  const removed: RemovedWorktree[] = [
    {
      path: `${ROOT}/unified-agent-manager/drop-vterm-build-tag`,
      branch: 'uam/drop-vterm-build-tag',
      project_id: 'p1',
      thread: 'Drop the vterm build tag from CI',
      size_bytes: 1.58 * GB,
      at: ago(140),
    },
    {
      path: `${ROOT}/notes-site/rss-footer-link`,
      branch: 'uam/rss-footer-link',
      branch_removed: true,
      project_id: 'p3',
      thread: 'Add an RSS link to the footer',
      size_bytes: 371 * MB,
      at: ago(60 * 26),
    },
  ];
  return {
    disk,
    route(method: string, path: string, body: Record<string, unknown>): Response | null {
      if (path === '/api/worktrees' && method === 'GET') {
        const list: Worktrees = { root: ROOT, default_root: ROOT, disk, worktrees: rows, branches, remote, removed };
        return new Response(JSON.stringify(list), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (path === '/api/worktrees/remove' && method === 'POST') {
        const w = rows.find((r) => r.path === body.path);
        if (!w) return new Response(JSON.stringify({ error: 'worktree not found' }), { status: 404 });
        if ((w.uncommitted || w.incomplete) && !body.force) {
          return new Response(
            JSON.stringify({
              error: w.incomplete
                ? 'UAM could not read what is not committed in this worktree. All of its files would be lost.'
                : `${w.uncommitted} files are not committed and would be lost.`,
              code: 'worktree_unsaved',
              refs: [String(w.uncommitted)],
              uncommitted: {
                total: w.uncommitted,
                files: LEFT.slice(0, w.uncommitted),
                incomplete: w.incomplete,
              },
            }),
            { status: 409 },
          );
        }
        rows = rows.filter((r) => r !== w);
        disk.free_bytes += w.size_bytes ?? 0;
        return new Response(null, { status: 204 });
      }
      if (path === '/api/worktrees/clean' && method === 'POST') {
        const stay = branches.filter((b) => !b.kept.startsWith('merged'));
        const out: CleanResult = {
          worktrees: 0,
          branches: branches.length - stay.length,
          stay: stay.length + rows.filter((r) => r.kept).length,
          remote: branches.filter((b) => b.pushed && b.kept.startsWith('merged')).length + remote.refused.length,
        };
        branches = stay;
        return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (path === '/api/worktrees/branch/remove' && method === 'POST') {
        branches = branches.filter((b) => b.branch !== body.branch);
        return new Response(null, { status: 204 });
      }
      return null;
    },
  };
}
