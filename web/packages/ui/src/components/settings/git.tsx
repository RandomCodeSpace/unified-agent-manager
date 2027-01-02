// Git and pipelines: what goes back to a thread, Ship, and the texts of commits and requests.
import { SettingGroup } from '@nodaic/ui';
import { useContext } from 'react';
import { DEFAULT_COMMIT_PROMPT, DEFAULT_MR_PROMPT, type Settings } from '../../api';
import { shipping } from '../../lib/ship';
import { counted } from '../../lib/worktrees';
import { useSettings } from '../common';
import { TaskList } from '../taskActions';
import { Instructions } from './instructions';
import { Page, SwitchRow, TextRow, onCount } from './parts';
import { useRows } from './save';

export const gitState = (s: Settings) => onCount([s.ci_fix_loop, s.review_feedback, s.gitlab_auto_investigate, s.ship]);

export function GitPage() {
  const settings = useSettings();
  const { save } = useRows();
  const coauthor = settings.coauthor ?? { enabled: false, name: '' };
  const ships = useContext(TaskList).sessions.filter(shipping).length;
  return (
    <Page>
      <SettingGroup
        title="Back to the thread"
        info="UAM sends these to the thread as a new turn. Never while it works, is stopped or is settled."
      >
        <SwitchRow
          id="ci-fix-loop"
          title="Failed pipelines"
          help="The failed jobs and the end of their logs. At most 2 rounds before your next message."
          more="For the branch that a thread pushed. GitHub Actions is checked with gh every minute, GitLab by the pipeline monitor. None while the thread is over its budget or has your messages queued."
          on={!!settings.ci_fix_loop}
          patch={(ci_fix_loop) => ({ ci_fix_loop })}
        />
        <SwitchRow
          id="review-feedback"
          title="Review comments"
          help="New comments of people who can write to the repository, each one once."
          more="From the unresolved review threads of the open pull request or merge request of the thread's branch. Your own comments and requests from forks are left out. Checked every 2 minutes with gh or glab. None while the thread is over its budget or has your messages queued."
          on={!!settings.review_feedback}
          patch={(review_feedback) => ({ review_feedback })}
        />
        <SwitchRow
          id="gitlab-auto"
          title="Investigate failed GitLab pipelines"
          help="Starts a thread on the Utility model when the pipeline of a UAM commit fails."
          more="Off: choose Investigate on the pipeline of the thread."
          on={!!settings.gitlab_auto_investigate}
          patch={(gitlab_auto_investigate) => ({ gitlab_auto_investigate })}
        />
      </SettingGroup>
      <SettingGroup title="Ship">
        <SwitchRow
          id="ship"
          title="Ship"
          help="One click in the menu of a thread or in Changes: the agent commits, pushes and opens the request. UAM follows it until it is merged. Turned off, it ends the ones that run."
          // What a press would end now, only while a thread ships.
          fact={
            !!settings.ship &&
            ships > 0 &&
            `${counted(ships, 'thread')} ${ships === 1 ? 'ships' : 'ship'} now. Off ends that.`
          }
          more="UAM follows the request for that thread alone, sends failed checks, review comments and conflicts back to the agent, and merges it into its base branch once its checks pass, or only opens it if you choose so."
          on={!!settings.ship}
          patch={(ship) => ({ ship })}
        />
        {settings.ship && (
          <SettingGroup>
            <SwitchRow
              id="ship-review"
              title="Review by a second model"
              help="Before Ship merges, another model looks once for real faults in the changes."
              on={!!settings.ship_review}
              patch={(ship_review) => ({ ship_review })}
            />
          </SettingGroup>
        )}
      </SettingGroup>
      <SettingGroup
        title="Texts"
        info="Rules for every project. A thread that is open now takes them when it opens again."
      >
        <Instructions
          id="git-commit-prompt"
          title="Commit messages"
          standard="Conventional Commits"
          placeholder={DEFAULT_COMMIT_PROMPT}
          saved={settings.commit_prompt ?? ''}
          onSave={(commit_prompt) => save('git-commit-prompt', { commit_prompt })}
        />
        <Instructions
          id="git-mr-prompt"
          title="Pull and merge requests"
          help="The Utility model also writes a missing description with it."
          placeholder={DEFAULT_MR_PROMPT}
          saved={settings.gitlab_mr_prompt ?? ''}
          onSave={(gitlab_mr_prompt) => save('git-mr-prompt', { gitlab_mr_prompt })}
        />
        <SwitchRow
          id="git-coauthor"
          title="Co-author"
          help="Adds a Co-authored-by line to agents' commits. Off: commits carry no AI credit."
          on={!!coauthor.enabled}
          patch={(enabled) => ({ coauthor: { ...coauthor, enabled } })}
        />
        {coauthor.enabled && (
          <SettingGroup>
            <TextRow
              id="git-coauthor-name"
              title="Co-author name"
              help="Name and email, as git writes them. Empty lets Copilot name the co-author."
              width="w-72"
              field={{ maxLength: 200, placeholder: 'Name <name@example.com>' }}
              value={coauthor.name ?? ''}
              onSave={(name) => save('git-coauthor-name', { coauthor: { enabled: true, name } })}
            />
          </SettingGroup>
        )}
      </SettingGroup>
    </Page>
  );
}
