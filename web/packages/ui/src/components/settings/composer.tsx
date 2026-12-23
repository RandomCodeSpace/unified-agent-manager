import type { SendDefault } from '../../api';
import { cn } from '../../lib/cn';
import { resumeText } from '../../lib/utility';
import { Note, useApp } from '../common';
import { ROW_GRID, Row } from '../TaskDefaults';
import { Segmented } from '../ui/segmented';
import { Switch } from '../ui/switch';
import {
  PendingSection,
  Section,
  SETTINGS_SEGMENTS,
  type AddSetting,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** How often finished Threads are checked for the settle suggestion, in minutes (store.SettleCheckMinutes). */
const SETTLE_CHECK_MINUTES = [5, 15, 30, 60];
const DEFAULT_SETTLE_CHECK_MINUTES = 15;

export function searchComposer(add: AddSetting, { settings }: SearchSources) {
  add(
    'composer',
    'send-default',
    'Enter while a thread is running',
    'keyboard steer queue composer',
    settings.send_default === 'steer' ? 'Send now' : 'After this turn',
    ['Send now', 'After this turn'],
  );
  add('composer', 'suggest-replies', 'Suggest replies', 'suggested reply', settings.suggest_replies !== false);
  add('composer', 'suggest-settle', 'Suggest settling', 'settle finished', settings.suggest_settle !== false);
  if (settings.suggest_settle !== false) {
    add(
      'composer',
      'settle-check-minutes',
      'Check finished threads every',
      'settle interval minutes',
      `${settings.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES} min`,
      SETTLE_CHECK_MINUTES.map((n) => `${n} min`),
    );
  }
  add(
    'composer',
    'provider-icons',
    'Show provider icons on Threads',
    'sidebar row model brand claude openai gemini',
    !!settings.provider_icons,
  );
  add('composer', 'failure-retry', 'Retry failed turns', 'rate limit context full', !!settings.failure_retry);
  add(
    'composer',
    'auto-mode-recovery',
    'Offer Fusion when a model is rate-limited',
    'rate limit auto mode recovery fallback',
    !!settings.auto_mode_recovery,
  );
  add(
    'composer',
    'resume-interrupted',
    'Resume interrupted turns',
    'restart reboot crash',
    !!settings.resume_interrupted,
  );
  add(
    'composer',
    'handoff-evidence',
    "Report child Threads' checks and merge conflicts",
    'handoff hand-off evidence children',
    !!settings.handoff_evidence,
  );
  add(
    'composer',
    'secret-input',
    "Type secrets for agents' commands",
    'password token key credential sudo ssh git npm hidden',
    !!settings.secret_input,
  );
  add(
    'composer',
    'allow-all-launch',
    'Skip confirmation for direct Thread requests in Allow all',
    'launch card create thread other projects high risk mode',
    !!settings.allow_all_launch,
  );
}

export function ComposerPage({
  saving,
  save,
  repliesPaused,
  resetsAt,
}: Readonly<
  Pick<SettingsSave, 'saving' | 'save'> & {
    /** Suggested replies are paused after unusable answers, until `resetsAt`. */
    repliesPaused: boolean;
    resetsAt: string;
  }
>) {
  const { settings, loaded } = useApp();
  const other = settings.send_default === 'steer' ? 'After this turn' : 'Send now';
  return loaded ? (
    <>
      <Section id="composer" title="Conversation">
        <Row
          id="send-default"
          label="Enter while a thread is running"
          help={
            <>
              Send now adds the message to the running turn; After this turn holds it until the turn ends. {other} stays
              on Ctrl+Enter (⌘+Enter on a Mac) and in the menu beside the send button.
            </>
          }
        >
          <Segmented
            aria-labelledby="send-default-label"
            aria-describedby="send-default-help"
            className={SETTINGS_SEGMENTS}
            disabled={saving}
            value={settings.send_default}
            onValueChange={(v) => void save({ send_default: v as SendDefault })}
            items={[
              { value: 'steer', label: 'Send now' },
              { value: 'queue', label: 'After this turn' },
            ]}
          />
        </Row>
        <Row
          id="suggest-replies"
          label="Suggest replies"
          help="Suggests the reply you would likely send next, written by the Utility model; none when no reply is clearly likely."
        >
          <Switch
            aria-label="Suggest replies"
            aria-describedby="suggest-replies-help"
            checked={settings.suggest_replies !== false}
            disabled={saving}
            onCheckedChange={(suggest_replies) => void save({ suggest_replies })}
          />
        </Row>
        <Row
          id="suggest-settle"
          label="Suggest settling"
          help="Marks a thread as ready to settle when its last turn looks finished and nothing waits on you. The decision model checks each finished turn once, on the interval below; nothing is settled for you."
        >
          <Switch
            aria-label="Suggest settling"
            aria-describedby="suggest-settle-help"
            checked={settings.suggest_settle !== false}
            disabled={saving}
            onCheckedChange={(suggest_settle) => void save({ suggest_settle })}
          />
        </Row>
        {settings.suggest_settle !== false && (
          // Part of Suggest settling, so it sits under its switch rather than in a row of its own.
          <div
            id="settle-check-minutes"
            data-setting="settle-check-minutes"
            className={cn(ROW_GRID, '-mt-2 items-center')}
          >
            <div className="flex flex-col border-l-2 border-hairline pl-3">
              <span id="settle-check-label" className="text-ui text-body">
                Check finished threads every
              </span>
              <span id="settle-check-default" className="text-caption text-muted">
                {DEFAULT_SETTLE_CHECK_MINUTES} min by default
              </span>
            </div>
            <div>
              <Segmented
                aria-labelledby="settle-check-label"
                aria-describedby="settle-check-default"
                className={SETTINGS_SEGMENTS}
                value={String(settings.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES)}
                disabled={saving}
                items={SETTLE_CHECK_MINUTES.map((n) => ({ value: String(n), label: `${n} min` }))}
                onValueChange={(v) =>
                  void save({ settle_check_minutes: Number(v) === DEFAULT_SETTLE_CHECK_MINUTES ? null : Number(v) })
                }
              />
            </div>
          </div>
        )}
        <Row
          id="provider-icons"
          label="Show provider icons on Threads"
          help="Each thread in the sidebar ends its title with the marks of the 2 providers whose models used the most AI units, then +N for the rest. Every Claude model counts as Claude."
        >
          <Switch
            aria-label="Show provider icons on Threads"
            aria-describedby="provider-icons-help"
            checked={!!settings.provider_icons}
            disabled={saving}
            onCheckedChange={(provider_icons) => void save({ provider_icons })}
          />
        </Row>
        <Row
          id="failure-retry"
          label="Retry failed turns"
          help="When a turn fails on a rate limit, UAM tells the agent to continue after 30 seconds, then 2 and 5 minutes, at most 3 times in a row; when the context is full, it compacts and continues once. It never sends your message again. Your next message, Stop or settling cancels a retry that waits."
        >
          <Switch
            aria-label="Retry failed turns"
            aria-describedby="failure-retry-help"
            checked={!!settings.failure_retry}
            disabled={saving}
            onCheckedChange={(failure_retry) => void save({ failure_retry })}
          />
        </Row>
        <Row
          id="auto-mode-recovery"
          label="Offer Fusion when a model is rate-limited"
          help="When a model hits its rate limit during a turn, Copilot can finish that request on Fusion. UAM asks you first, every time; usage and cost on Fusion may differ. Uses a Copilot preview feature. Reopen existing conversations to use it."
        >
          <Switch
            aria-label="Offer Fusion when a model is rate-limited"
            aria-describedby="auto-mode-recovery-help"
            checked={!!settings.auto_mode_recovery}
            disabled={saving}
            onCheckedChange={(auto_mode_recovery) => void save({ auto_mode_recovery })}
          />
        </Row>
        <Row
          id="resume-interrupted"
          label="Resume interrupted turns"
          help="When UAM starts, ask agents to continue work interrupted by the last shutdown or crash. Agents use their saved permissions and may repeat actions or use more tokens. An unanswered question is asked again once; after later restarts it waits for your answer. Queued messages stay paused."
        >
          <Switch
            aria-label="Resume interrupted turns"
            aria-describedby="resume-interrupted-help"
            checked={!!settings.resume_interrupted}
            disabled={saving}
            onCheckedChange={(resume_interrupted) => void save({ resume_interrupted })}
          />
        </Row>
        <Row
          id="handoff-evidence"
          label="Report child Threads' checks and merge conflicts"
          help="Adds a finished child Thread's outcome, failed or unverified checks, commits ahead, and a read-only merge check against your branch (plus a merge order when several children finish) to the note its creator receives."
        >
          <Switch
            aria-label="Report child Threads' checks and merge conflicts"
            aria-describedby="handoff-evidence-help"
            checked={!!settings.handoff_evidence}
            disabled={saving}
            onCheckedChange={(handoff_evidence) => void save({ handoff_evidence })}
          />
        </Row>
        <Row
          id="secret-input"
          label="Type secrets for agents' commands"
          help="When a command needs a password or a token, the composer shows you the exact command and asks for the value. UAM gives the value to that command only, hides it in the output and does not save it. The command itself can still use or leak it, so read it first. Threads you start get this when their conversation next opens."
        >
          <Switch
            aria-label="Type secrets for agents' commands"
            aria-describedby="secret-input-help"
            checked={!!settings.secret_input}
            disabled={saving}
            onCheckedChange={(secret_input) => void save({ secret_input })}
          />
        </Row>
        {repliesPaused && (
          <Note tone="warn" role="status" className="max-w-3xl">
            {`Paused until tomorrow (${resumeText(resetsAt)}) after repeated unusable answers from the Utility model. Settings → Background AI lists them in its log.`}
          </Note>
        )}
      </Section>
      <Section id="high-risk" title="High risk">
        <Row
          id="allow-all-launch"
          label="Skip confirmation for direct Thread requests in Allow all"
          helpVisible
          help="A direct command like “Start thread” can start one Thread without a card. Delegation and agent messages never count as your request. Turn this off to review every launch. A thread with a budget always asks."
        >
          <Switch
            aria-label="Skip confirmation for direct Thread requests in Allow all"
            aria-describedby="allow-all-launch-help"
            checked={!!settings.allow_all_launch}
            disabled={saving}
            onCheckedChange={(allow_all_launch) => void save({ allow_all_launch })}
          />
        </Row>
      </Section>
    </>
  ) : (
    <PendingSection id="composer" title="Conversation" label="Loading settings…" />
  );
}
