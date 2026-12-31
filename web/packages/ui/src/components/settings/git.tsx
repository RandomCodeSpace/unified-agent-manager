// Git and pipelines: what goes back to a thread, Ship, and the texts of commits and requests.
import { InlineForm, SettingGroup, Code } from '@nodaic/ui';
import { useId } from 'react';
import { DEFAULT_COMMIT_PROMPT, DEFAULT_MR_PROMPT, type Settings } from '../../api';
import { useSettings } from '../common';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { Page, SettingRow, SwitchRow, TextRow, onCount, type AddSetting, type SearchSources } from './parts';
import { useKept, useRows } from './save';

export const gitState = (s: Settings) => onCount([s.ci_fix_loop, s.review_feedback, s.gitlab_auto_investigate, s.ship]);

export function searchGit(add: AddSetting, { settings: s }: SearchSources) {
  const fix = 'send failed pipelines back to the thread ci actions fix loop';
  add('git', 'ci-fix-loop', 'Failed pipelines', fix, !!s.ci_fix_loop);
  const review = 'send review comments back to the thread pr pull request feedback';
  add('git', 'review-feedback', 'Review comments', review, !!s.review_feedback);
  const investigate = 'automatic investigation ci utility';
  add('git', 'gitlab-auto', 'Investigate failed GitLab pipelines', investigate, !!s.gitlab_auto_investigate);
  add('git', 'ship', 'Ship', 'commit push open merge pull request one click', !!s.ship);
  const second = 'ship second opinion reviewer check';
  if (s.ship) add('git', 'ship-review', 'Review by a second model', second, !!s.ship_review);
  add('git', 'git-commit-prompt', 'Commit messages', 'git conventional prompt');
  add('git', 'git-mr-prompt', 'Pull and merge requests', 'git pr mr description prompt');
  const trailer = 'coauthor co-authored-by attribution trailer';
  add('git', 'git-coauthor', 'Co-author', trailer, !!s.coauthor?.enabled);
}

export function GitPage() {
  const settings = useSettings();
  const { save } = useRows();
  const coauthor = settings.coauthor ?? { enabled: false, name: '' };
  return (
    <Page>
      <SettingGroup
        title="Back to the thread"
        detail="UAM sends these to the thread as a new turn. Never while it works, is stopped or is settled."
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
      <SettingGroup
        title="Ship"
        detail="One click: the agent commits, pushes and opens the request. UAM follows it until it is merged."
      >
        <SwitchRow
          id="ship"
          title="Ship"
          help="Offers Ship in the menu of a thread and in Changes. Turned off, it ends the ones that run."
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
        detail="Rules for every project. A thread that is open now takes them when it opens again."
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

/** Instructions for agents: their first line at rest, and a form below the row. Empty is the default. */
function Instructions({
  id,
  title,
  help,
  standard,
  placeholder,
  saved,
  onSave,
}: Readonly<{
  id: string;
  title: string;
  help?: string;
  /** What the default is, in a few words. */
  standard?: string;
  placeholder: string;
  saved: string;
  onSave: (text: string) => Promise<boolean>;
}>) {
  const [draft, setDraft] = useKept<string | null>(id, null);
  const { waits } = useRows();
  const label = useId();
  const busy = waits(id);
  const open = draft !== null;
  const close = () => setDraft(null);
  const first = saved.split('\n', 1)[0]!;
  return (
    <>
      <SettingRow
        id={id}
        title={title}
        help={
          <>
            {saved ? (
              <Code plain>{first.length > 80 ? `${first.slice(0, 80)}…` : first}</Code>
            ) : (
              `Default${standard ? `: ${standard}` : ''}.`
            )}{' '}
            {help}
          </>
        }
      >
        <Button
          size="sm"
          variant="secondary"
          aria-expanded={open}
          aria-label={`Change ${title}`}
          disabled={busy}
          onClick={() => (open ? close() : setDraft(saved))}
        >
          Change
        </Button>
      </SettingRow>
      {open && (
        <InlineForm
          aria-label={title}
          onCancel={close}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && draft.trim() !== saved) void onSave(draft.trim()).then((ok) => ok && close());
          }}
          actions={
            <>
              <Button type="submit" variant="primary" loading={busy} disabled={draft.trim() === saved}>
                Save
              </Button>
              <Button variant="secondary" disabled={busy} onClick={close}>
                Cancel
              </Button>
              {saved && (
                <Button variant="secondary" disabled={busy} onClick={() => void onSave('').then((ok) => ok && close())}>
                  Reset to default
                </Button>
              )}
            </>
          }
          note="Empty uses the default."
        >
          <label htmlFor={label} className="sr-only">
            {title}
          </label>
          <Textarea
            id={label}
            rows={6}
            maxLength={4000}
            spellCheck={false}
            placeholder={placeholder}
            value={draft}
            readOnly={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
        </InlineForm>
      )}
    </>
  );
}
