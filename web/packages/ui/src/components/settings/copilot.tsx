import { CopilotAccount } from '../CopilotAccount';
import { CopilotCli } from '../CopilotCli';
import { useApp } from '../common';
import { Row } from '../TaskDefaults';
import { Switch } from '../ui/switch';
import { Section, type AddSetting, type Catalog, type SearchSources, type SettingsSave } from './parts';

/** The providers that sign in to an account. */
export const accountProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.account);

export function searchCopilot(add: AddSetting, { settings }: SearchSources) {
  add(
    'copilot',
    'ci-fix-loop',
    'Send failed pipelines back to the Thread',
    'ci actions fix loop',
    !!settings.ci_fix_loop,
  );
  add(
    'copilot',
    'review-feedback',
    'Send review comments back to the Thread',
    'pr pull request feedback',
    !!settings.review_feedback,
  );
  add(
    'copilot',
    'merge-when-green',
    'Merge when green',
    'auto merge automerge squash pull request checks ci',
    !!settings.merge_when_green,
  );
}

export function CopilotPage({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const { settings, meta, loaded } = useApp();
  return (
    <>
      {accountProviders(meta).map((p) => (
        <Section key={p.name} id={`account-${p.name}`} title={p.display_name}>
          <CopilotAccount provider={p} />
          {p.capabilities.cli_update && <CopilotCli provider={p} />}
        </Section>
      ))}
      {loaded && (
        <Section id="pipelines" title="Pipelines and reviews">
          <Row
            id="ci-fix-loop"
            label="Send failed pipelines back to the Thread"
            help="When the pipeline of a branch a Thread pushed fails, UAM sends the failed jobs and the end of their logs to that Thread as a new turn. GitHub Actions is checked with gh every minute, GitLab by the pipeline monitor. At most 2 rounds before your next message; none while the Thread is working, stopped, settled, over its budget or has your messages queued."
          >
            <Switch
              aria-label="Send failed pipelines back to the Thread"
              aria-describedby="ci-fix-loop-help"
              checked={!!settings.ci_fix_loop}
              disabled={saving}
              onCheckedChange={(ci_fix_loop) => void save({ ci_fix_loop })}
            />
          </Row>
          <Row
            id="review-feedback"
            label="Send review comments back to the Thread"
            help="When a Thread's branch has an open pull request or merge request, UAM sends new comments of its unresolved review threads, from people with write access to the repository, to that Thread as a new turn, each comment once; your own comments and pull requests from forks are left out. Checked every 2 minutes with gh or glab; none while the Thread is working, stopped, settled, over its budget or has your messages queued."
          >
            <Switch
              aria-label="Send review comments back to the Thread"
              aria-describedby="review-feedback-help"
              checked={!!settings.review_feedback}
              disabled={saving}
              onCheckedChange={(review_feedback) => void save({ review_feedback })}
            />
          </Row>
          <Row
            id="merge-when-green"
            label="Merge when green"
            help="UAM squash-merges a Thread's pull request or merge request into the default branch once it is mergeable with its required checks passed, no review thread is unresolved, no collaborator requested changes, and the Thread is idle with the request's head checked out. It merges as you would, pinned to that head: never forced, never as an admin, never past a rule. The conversation notes the merge."
          >
            <Switch
              aria-label="Merge when green"
              aria-describedby="merge-when-green-help"
              checked={!!settings.merge_when_green}
              disabled={saving}
              onCheckedChange={(merge_when_green) => void save({ merge_when_green })}
            />
          </Row>
        </Section>
      )}
    </>
  );
}
