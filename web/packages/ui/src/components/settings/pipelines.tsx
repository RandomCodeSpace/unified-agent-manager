import type { Settings } from '../../api';
import { useApp } from '../common';
import {
  PendingSection,
  Section,
  SwitchRow,
  onCount,
  type AddSetting,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** The page's switches, for its line in the list; the review is one while Ship is on. */
const PIPELINE_KEYS = [
  'ci_fix_loop',
  'review_feedback',
  'merge_when_green',
  'ship',
  'ship_review',
  'gitlab_auto_investigate',
] as const;
export const pipelinesSummary = (settings: Settings) =>
  onCount(
    settings,
    PIPELINE_KEYS.filter((key) => key !== 'ship_review' || settings.ship),
  );

export function searchPipelines(add: AddSetting, { settings }: SearchSources) {
  add(
    'pipelines',
    'ci-fix-loop',
    'Send failed pipelines back to the thread',
    'ci actions fix loop',
    !!settings.ci_fix_loop,
  );
  add(
    'pipelines',
    'review-feedback',
    'Send review comments back to the thread',
    'pr pull request feedback',
    !!settings.review_feedback,
  );
  add(
    'pipelines',
    'merge-when-green',
    'Merge when green',
    'auto merge automerge squash pull request checks ci',
    !!settings.merge_when_green,
  );
  add('pipelines', 'ship', 'Ship', 'commit push open merge pull request one click', !!settings.ship);
  if (settings.ship)
    add(
      'pipelines',
      'ship-review',
      'Review by a second model',
      'ship second opinion reviewer check',
      !!settings.ship_review,
    );
  add(
    'pipelines',
    'gitlab-auto',
    'Investigate failed GitLab pipelines',
    'automatic investigation ci utility',
    !!settings.gitlab_auto_investigate,
  );
}

/** What UAM does by itself with the pipelines, the reviews and the pull requests of a Thread's branch. */
export function PipelinesPage({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const { settings, loaded } = useApp();
  if (!loaded) return <PendingSection id="pipelines" title="Pipelines & reviews" label="Loading settings…" />;
  return (
    <Section id="pipelines" title="Pipelines & reviews">
      <SwitchRow
        id="ci-fix-loop"
        label="Send failed pipelines back to the thread"
        help="When the pipeline of a branch a thread pushed fails, UAM sends the failed jobs and the end of their logs to that thread as a new turn. GitHub Actions is checked with gh every minute, GitLab by the pipeline monitor. At most 2 rounds before your next message; none while the thread is working, stopped, settled, over its budget or has your messages queued."
        checked={!!settings.ci_fix_loop}
        disabled={saving}
        onChange={(ci_fix_loop) => void save({ ci_fix_loop })}
      />
      <SwitchRow
        id="review-feedback"
        label="Send review comments back to the thread"
        help="When a thread's branch has an open pull request or merge request, UAM sends new comments of its unresolved review threads, from people with write access to the repository, to that thread as a new turn, each comment once; your own comments and pull requests from forks are left out. Checked every 2 minutes with gh or glab; none while the thread is working, stopped, settled, over its budget or has your messages queued."
        checked={!!settings.review_feedback}
        disabled={saving}
        onChange={(review_feedback) => void save({ review_feedback })}
      />
      <SwitchRow
        id="merge-when-green"
        label="Merge when green"
        help="UAM squash-merges a thread's pull request or merge request into the default branch once it is mergeable with its required checks passed, no review thread is unresolved, no collaborator requested changes, and the thread is idle with the request's head checked out. It merges as you would, pinned to that head: never forced, never as an admin, never past a rule. The conversation notes the merge."
        checked={!!settings.merge_when_green}
        disabled={saving}
        onChange={(merge_when_green) => void save({ merge_when_green })}
      />
      <SwitchRow
        id="ship"
        label="Ship"
        help="Offers Ship in a thread's menu and in Changes. One click has the agent commit, push and open a pull request or merge request. UAM then follows it for that thread alone, sends failed checks, review comments and conflicts back to the agent, and merges it into its base branch once its checks pass, or only opens it if you choose so. Turned off, it ends the Ships that run, as Stop shipping does."
        checked={!!settings.ship}
        disabled={saving}
        onChange={(ship) => void save({ ship })}
      />
      {settings.ship && (
        <SwitchRow
          id="ship-review"
          label="Review by a second model"
          help="Before Ship merges, another model looks once for real faults in the changes."
          checked={!!settings.ship_review}
          disabled={saving}
          onChange={(ship_review) => void save({ ship_review })}
        />
      )}
      <SwitchRow
        id="gitlab-auto"
        label="Investigate failed GitLab pipelines"
        help="Starts a thread on the Utility model when the pipeline of a UAM commit fails. Off: choose Investigate on the thread's pipeline."
        checked={!!settings.gitlab_auto_investigate}
        disabled={saving}
        onChange={(gitlab_auto_investigate) => void save({ gitlab_auto_investigate })}
      />
    </Section>
  );
}
