import type { SendDefault, Settings } from '../../api';
import { cn } from '../../lib/cn';
import { resumeText } from '../../lib/utility';
import { Note, useApp } from '../common';
import { ROW_GRID, Row } from '../TaskDefaults';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import { Switch } from '../ui/switch';
import {
  PendingSection,
  Section,
  SwitchRow,
  SETTINGS_SEGMENTS,
  type AddSetting,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** How often finished Threads are checked for the settle suggestion, in minutes (store.SettleCheckMinutes). */
const SETTLE_CHECK_MINUTES = [5, 15, 30, 60];
const DEFAULT_SETTLE_CHECK_MINUTES = 15;
/** How many Threads may work at the same time (store.MaxThreadLimit), and the number a limit starts with. */
const THREAD_LIMITS = Array.from({ length: 20 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
const FIRST_THREAD_LIMIT = 4;
/** The choices of Resume interrupted turns; In Allow all is the default. */
const RESUME_TURNS = [
  { value: 'never', label: 'Never' },
  { value: 'allow_all', label: 'In Allow all' },
  { value: 'always', label: 'Always' },
];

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
    'thread-limit',
    'Threads that work at the same time',
    'limit parallel concurrent waiting line start memory rate limit',
    settings.thread_limit ? String(settings.thread_limit) : 'No limit',
  );
  add(
    'composer',
    'provider-icons',
    'Show provider icons on threads',
    'sidebar row model brand claude openai gemini',
    !!settings.provider_icons,
  );
  add('composer', 'failure-retry', 'Retry failed turns', 'rate limit context full', settings.failure_retry !== false);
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
    'restart reboot crash never always allow all',
    RESUME_TURNS.find((r) => r.value === (settings.resume_turns ?? 'allow_all'))!.label,
  );
  add(
    'composer',
    'keep-cache',
    'Keep the cache while subagents work',
    'prompt cache expire keep alive warm cost credits subagent wait',
    !!settings.keep_cache,
  );
  add(
    'composer',
    'handoff-evidence',
    "Report child threads' checks and merge conflicts",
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
    'token-warning',
    'Warn before you send a token',
    'secret password key credential leak gitlab github aws message',
    !!settings.token_warning,
  );
  add(
    'composer',
    'allow-all-launch',
    'Start threads without confirmation in Allow all',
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
        <SwitchRow
          id="suggest-replies"
          label="Suggest replies"
          help="Suggests the reply you would likely send next, written by the Utility model; none when no reply is clearly likely."
          checked={settings.suggest_replies !== false}
          disabled={saving}
          onChange={(suggest_replies) => void save({ suggest_replies })}
        />
        <SwitchRow
          id="suggest-settle"
          label="Suggest settling"
          help="Marks a thread as ready to settle when its last turn looks finished and nothing waits on you. The decision model checks each finished turn once, on the interval below; nothing is settled for you."
          checked={settings.suggest_settle !== false}
          disabled={saving}
          onChange={(suggest_settle) => void save({ suggest_settle })}
        />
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
          id="thread-limit"
          label="Threads that work at the same time"
          help="With a limit, further threads wait and start by themselves, your messages first. A thread that waits for you or for another thread does not count."
        >
          <Switch
            aria-label="Limit the threads that work at the same time"
            aria-describedby="thread-limit-help"
            checked={!!settings.thread_limit}
            disabled={saving}
            onCheckedChange={(on) => void save({ thread_limit: on ? FIRST_THREAD_LIMIT : null })}
          />
          {!!settings.thread_limit && (
            <Select
              className="h-8"
              aria-label="Threads that work at the same time"
              aria-describedby="thread-limit-help"
              value={String(settings.thread_limit)}
              disabled={saving}
              items={THREAD_LIMITS}
              onValueChange={(v) => void save({ thread_limit: Number(v) })}
            />
          )}
        </Row>
        <SwitchRow
          id="provider-icons"
          label="Show provider icons on threads"
          help="Each thread in the sidebar ends its title with the marks of the 2 providers whose models used the most AI credits, then +N for the rest. Every Claude model counts as Claude."
          checked={!!settings.provider_icons}
          disabled={saving}
          onChange={(provider_icons) => void save({ provider_icons })}
        />
        <SwitchRow
          id="failure-retry"
          label="Retry failed turns"
          help="When a turn fails on a rate limit, UAM waits until the limit lifts, up to 24 hours, then tells the agent to continue. If Copilot gives no time, it waits 30 seconds, then 2 and 5 minutes. It tries at most 3 times in a row. When the context is full, it compacts and continues once. It never sends your message again. Your next message, Stop or settling cancels a retry that waits."
          checked={settings.failure_retry !== false}
          disabled={saving}
          onChange={(failure_retry) => void save({ failure_retry })}
        />
        <SwitchRow
          id="auto-mode-recovery"
          label="Offer Fusion when a model is rate-limited"
          help="Fusion lets Copilot choose the models. When a model hits its rate limit during a turn, Copilot can finish that request on Fusion. UAM asks you first, every time; usage and cost on Fusion may differ. Uses a Copilot preview feature. Reopen existing conversations to use it."
          checked={!!settings.auto_mode_recovery}
          disabled={saving}
          onChange={(auto_mode_recovery) => void save({ auto_mode_recovery })}
        />
        <Row
          id="resume-interrupted"
          label="Resume interrupted turns"
          help="Whose agents UAM asks at its start to continue work that the last shutdown or crash interrupted. Agents use their saved permissions and may repeat actions or use more tokens. An unanswered question is asked again once; after later restarts it waits for your answer. Messages queued behind a continued turn go after it."
        >
          <Segmented
            aria-labelledby="resume-interrupted-label"
            aria-describedby="resume-interrupted-help"
            className={SETTINGS_SEGMENTS}
            value={settings.resume_turns ?? 'allow_all'}
            disabled={saving}
            items={RESUME_TURNS}
            onValueChange={(v) => void save({ resume_turns: v as NonNullable<Settings['resume_turns']> })}
          />
        </Row>
        <SwitchRow
          id="keep-cache"
          label="Keep the cache while subagents work"
          help="Shortly before the prompt cache expires, UAM sends a very small message to a thread that waits for its subagents. This costs a little and avoids paying for the whole context again."
          checked={!!settings.keep_cache}
          disabled={saving}
          onChange={(keep_cache) => void save({ keep_cache })}
        />
        <SwitchRow
          id="handoff-evidence"
          label="Report child threads' checks and merge conflicts"
          help="Adds a finished child thread's outcome, failed or unverified checks, commits ahead, and a read-only merge check against your branch (plus a merge order when several children finish) to the note its creator receives."
          checked={!!settings.handoff_evidence}
          disabled={saving}
          onChange={(handoff_evidence) => void save({ handoff_evidence })}
        />
        <SwitchRow
          id="secret-input"
          label="Type secrets for agents' commands"
          help="When a command needs a password or a token, the composer shows you the exact command and asks for the value. UAM gives the value to that command only, hides it in the output and does not save it. The command itself can still use or leak it, so read it first. Threads you start get this when their conversation next opens."
          checked={!!settings.secret_input}
          disabled={saving}
          onChange={(secret_input) => void save({ secret_input })}
        />
        <SwitchRow
          id="token-warning"
          label="Warn before you send a token"
          help="When the text in the message box has a token of a known form, such as a GitLab or GitHub token, a private key or a password in a URL, a note shows and Enter does not send it. You take the token out, or send it anyway. The check runs in your browser. It does not find plain passwords, and it does not read attached files, prompts of routines, forms in the conversation or comments in Changes."
          checked={!!settings.token_warning}
          disabled={saving}
          onChange={(token_warning) => void save({ token_warning })}
        />
        {repliesPaused && (
          <Note tone="warn" role="status" className="max-w-3xl">
            {`Paused until tomorrow (${resumeText(resetsAt)}) after repeated unusable answers from the Utility model. Settings → Background AI lists them in its log.`}
          </Note>
        )}
      </Section>
      <Section id="high-risk" title="High risk">
        <SwitchRow
          id="allow-all-launch"
          label="Start threads without confirmation in Allow all"
          helpVisible
          help="An agent starts the threads you ask for, and those it finds necessary, without asking you first, up to five active ones. Turn this off to review every launch. A thread with a budget always asks, and so does a turn that another thread started or joined. The same is true for the routines that an agent creates or starts. On by default."
          checked={!!settings.allow_all_launch}
          disabled={saving}
          onChange={(allow_all_launch) => void save({ allow_all_launch })}
        />
      </Section>
    </>
  ) : (
    <PendingSection id="composer" title="Conversation" label="Loading settings…" />
  );
}
