import type { Project, Settings, ThreadPlace } from '../api';
import { offers } from '../api/types-workspace.ts';

/** The Project folder, as it is. */
export const FOLDER: ThreadPlace = { mode: 'current' };

/** A new worktree from what the Project folder has checked out, its commits not pushed included (Local). */
export function localWorktree(project: Project): ThreadPlace {
  return { mode: 'worktree', base: project.branch ?? 'HEAD' };
}

/** A new worktree from origin's default branch, or its copy of the folder's branch while the default is not known (Remote). */
export function remoteWorktree(project: Project): ThreadPlace {
  const base = project.default_branch ?? project.branch;
  return { mode: 'worktree', ...(base && { base }), remote: true };
}

/**
 * A new worktree as UAM offers it first: from the remote, so the work starts from what is merged. From the folder where
 * Copilot's worktreeBaseRef says `head`, or origin has no default branch that UAM knows.
 */
export function newWorktree(project: Project): ThreadPlace {
  return project.default_branch && !project.worktree_from_head && offers(project, 'worktree_remote')
    ? remoteWorktree(project)
    : localWorktree(project);
}

/**
 * Where a new Thread runs until another place is picked: in a new worktree, when origin and its default branch are known
 * and Settings do not say Project folder; else in the Project folder.
 */
export function defaultPlace(project: Project, settings: Settings): ThreadPlace {
  const fresh =
    !settings.threads_in_folder &&
    !!project.default_branch &&
    !project.scratch &&
    offers(project, 'worktree') &&
    offers(project, 'worktree_remote');
  return fresh ? newWorktree(project) : FOLDER;
}
