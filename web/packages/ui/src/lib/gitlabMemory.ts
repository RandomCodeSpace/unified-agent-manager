// What the page keeps of the text of GitLab beside the threads. It goes with the sign-in that could read it.
import type { Item, Settings } from '../api';
import { keptMap } from './kept';

/** The whole `glab` calls that the strips of a thread read (components/GitLabStrip.tsx), by "<thread> <call> <state>". */
export const callBodies = keptMap<Item>(300);

/** How often this page saved the hosts: a new token of another account changes nothing that the settings say. */
let saves = 0;
export const gitLabSaved = () => void saves++;

/** Another value after a sign-in to a GitLab host, or a sign-out of one. */
export const gitLabSignIn = ({ gitlab_hosts = [] }: Settings): string =>
  [
    saves,
    ...gitlab_hosts.map(({ host, auth_source, token_present }) => `${host} ${auth_source} ${token_present}`),
  ].join('\n');
