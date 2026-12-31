// `?mock&home=…`: the states of Home that the usual threads do not have. `settle`: two threads can settle, one with work
// that is saved nowhere else. `long`: a request with 29 lines. `quiet`: all threads are settled. `empty`: projects
// without a thread. `first`: only the place of threads without a project. `arrives`: a request comes after two seconds.
import type { Interaction, Project } from '../api';
import type { MockTask } from './data';

export const homeState = () => new URLSearchParams(window.location.search).get('home');

const LONG = [
  '#!/bin/sh',
  'set -eu',
  ...Array.from({ length: 20 }, (_, i) => `echo "step ${i + 1}"`),
  'rm -f ~/.zcompdump*',
  ...Array.from({ length: 6 }, (_, i) => `echo "check ${i + 1}"`),
].join('\n');

export function putHomeState(st: { tasks: MockTask[]; projects: Project[] }) {
  const thread = (name: string) => st.tasks.find((t) => t.name.startsWith(name));
  switch (homeState()) {
    case 'settle': {
      Object.assign(thread('Doctor: add')!, {
        settle_suggestion: 'Looks finished',
        worktree: { path: '/home/user/worktrees/doctor-line', branch: 'uam/doctor-line' },
        git_pending: { uncommitted: 4, unpushed: 1 },
      });
      Object.assign(thread('Bump dependencies')!, {
        settle_suggestion: 'The change is merged',
        outcome: 'Bumped 6 packages; build passes.',
      });
      break;
    }
    case 'long': {
      for (const { interactions } of st.tasks)
        for (const ask of interactions) if (ask.id === 'perm1') ask.detail = LONG;
      break;
    }
    case 'quiet':
      for (const t of st.tasks)
        Object.assign(t, {
          stage: 'settled',
          state: 'closed',
          interactions: [],
          pending: 0,
          queued: 0,
          subagents_running: 0,
          spawned_by: undefined,
          settled_at: t.updated_at,
        });
      break;
    case 'empty':
    case 'first':
      st.tasks.length = 0;
      if (homeState() === 'first')
        st.projects.splice(0, Infinity, {
          ...st.projects[0],
          id: 'scratch',
          name: 'No Project',
          dir: '/home/user/.config/uam/scratch',
          scratch: true,
          web_url: undefined,
          branch_link: undefined,
        });
  }
}

/** The request of `arrives`. */
export const ARRIVED: Interaction = {
  id: 'perm-arrived',
  kind: 'permission',
  title: 'Run shell command',
  detail: 'npm test',
  state: 'pending',
  time: new Date().toISOString(),
  options: [
    { id: 'once', label: 'Allow once' },
    { id: 'deny', label: 'Deny', reject: true },
  ],
};
