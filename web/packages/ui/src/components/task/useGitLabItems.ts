// The GitLab side of the thread: its project, merge request and pipeline, and what a GitLab number or link in it opens.

import { useMemo } from 'react';
import type { SessionDetail } from '../../api';
import { useGitLabOrigin, type GitLabItems } from '../GitLabStrip';

/** `gitlabItems` is for `GitLabItemsContext`: null without a GitLab project. */
export function useGitLabItems(session: SessionDetail, working: boolean) {
  const [gitlabState, updateGitlab] = useGitLabOrigin(session.id, working, session.gitlab_version);
  const gitlabItems = useMemo<GitLabItems | null>(() => {
    const origin = gitlabState?.origin;
    if (!gitlabState || !origin) return null;
    const { commit, pipeline } = gitlabState;
    const own =
      commit && pipeline && pipeline.sha === commit.sha ? { sha: commit.sha, pipelineId: pipeline.id } : undefined;
    return { sessionId: session.id, origin, own, state: gitlabState, branch: session.branch, update: updateGitlab };
  }, [session.id, session.branch, gitlabState, updateGitlab]);
  return { gitlabState, gitlabItems };
}
