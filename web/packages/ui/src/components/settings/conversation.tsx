import { SettingGroup } from '@nodaic/ui';
import type { SendDefault, Settings, UtilityLog } from '../../api';
import { resumeText } from '../../lib/utility';
import { useSettings } from '../common';
import { MODIFIED_KEY } from '../composer/shared';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import { Fault, Page, SettingRow, SwitchRow, type AddSetting, type SearchSources } from './parts';
import { useRows } from './save';
import { repliesPaused } from './summary';

/** How often finished Threads are checked for the settle suggestion, in minutes (store.SettleCheckMinutes). */
const SETTLE_CHECK_MINUTES = [5, 15, 30, 60];
const DEFAULT_SETTLE_CHECK_MINUTES = 15;
/** How many Threads may work at the same time (store.MaxThreadLimit), and the number a limit starts with. */
const THREAD_LIMITS = Array.from({ length: 20 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
const FIRST_THREAD_LIMIT = 4;
const SEND = [
  { value: 'steer', label: 'Send now' },
  { value: 'queue', label: 'After this turn' },
];
/** The choices of Resume interrupted turns; In Allow all is the default. */
const RESUME_TURNS = [
  { value: 'never', label: 'Never' },
  { value: 'allow_all', label: 'In Allow all' },
  { value: 'always', label: 'Always' },
];
const labelOf = (items: { value: string; label: string }[], value: string) =>
  items.find((item) => item.value === value)?.label;
const labels = (items: { label: string }[]) => items.map((item) => item.label);

export function searchConversation(add: AddSetting, { settings: s }: SearchSources) {
  const send = labelOf(SEND, s.send_default);
  add(
    'conversation',
    'send-default',
    'Enter while a thread is running',
    'keyboard steer queue composer',
    send,
    labels(SEND),
  );
  add('conversation', 'suggest-replies', 'Suggest replies', 'suggested reply', s.suggest_replies !== false);
  add('conversation', 'suggest-settle', 'Suggest settling', 'settle finished', s.suggest_settle !== false);
  if (s.suggest_settle !== false)
    add(
      'conversation',
      'settle-check-minutes',
      'Check finished threads every',
      'settle interval minutes',
      `${s.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES} min`,
      SETTLE_CHECK_MINUTES.map((n) => `${n} min`),
    );
  const limit = 'limit parallel concurrent waiting line start memory rate limit';
  add(
    'conversation',
    'thread-limit',
    'Limit the threads that work at the same time',
    limit,
    s.thread_limit ? String(s.thread_limit) : 'No limit',
  );
  add('conversation', 'failure-retry', 'Retry failed turns', 'rate limit context full', s.failure_retry !== false);
  const fusion = 'rate limit auto mode recovery fallback';
  add(
    'conversation',
    'auto-mode-recovery',
    'Offer Fusion when a model is rate-limited',
    fusion,
    !!s.auto_mode_recovery,
  );
  add(
    'conversation',
    'resume-interrupted',
    'Resume interrupted turns',
    'restart reboot crash never always allow all',
    labelOf(RESUME_TURNS, s.resume_turns ?? 'allow_all'),
    labels(RESUME_TURNS),
  );
}

export function ConversationPage({
  today,
  open,
}: Readonly<{ today: UtilityLog['today'] | null; open: (page: string) => void }>) {
  const settings = useSettings();
  const { save } = useRows();
  return (
    <Page>
      <SettingGroup title="Send">
        {today && repliesPaused(settings, today) && (
          <Fault
            tone="warning"
            role="status"
            title={`Suggested replies are paused until ${resumeText(today.resets_at)}`}
            action={
              <Button size="sm" variant="secondary" onClick={() => open('background')}>
                Open Background AI
              </Button>
            }
          >
            The Utility model gave answers that UAM could not use. The log of Background AI lists them.
          </Fault>
        )}
        <SettingRow
          id="send-default"
          title="Enter while a thread is running"
          help={`The other choice stays on ${MODIFIED_KEY} and in the menu beside the send button.`}
        >
          <Segmented
            value={settings.send_default}
            onValueChange={(v) => void save('send-default', { send_default: v as SendDefault })}
            items={SEND}
          />
        </SettingRow>
        <SwitchRow
          id="suggest-replies"
          title="Suggest replies"
          help="The Utility model writes the reply that you would likely send next."
          more="It writes none when no reply is clearly likely."
          on={settings.suggest_replies !== false}
          patch={(suggest_replies) => ({ suggest_replies })}
        />
      </SettingGroup>
      <SettingGroup title="When a thread is finished">
        <SwitchRow
          id="suggest-settle"
          title="Suggest settling"
          help="Marks a thread as ready to settle when nothing waits for you. UAM never settles it for you."
          more="The Decision model checks each finished turn once, at the time below."
          on={settings.suggest_settle !== false}
          patch={(suggest_settle) => ({ suggest_settle })}
        />
        {settings.suggest_settle !== false && (
          <div className="pl-7">
            <SettingRow id="settle-check-minutes" title="Check finished threads every">
              <Segmented
                value={String(settings.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES)}
                items={SETTLE_CHECK_MINUTES.map((n) => ({ value: String(n), label: `${n} min` }))}
                onValueChange={(v) =>
                  void save('settle-check-minutes', {
                    settle_check_minutes: Number(v) === DEFAULT_SETTLE_CHECK_MINUTES ? null : Number(v),
                  })
                }
              />
            </SettingRow>
          </div>
        )}
      </SettingGroup>
      <SettingGroup title="Limits and failures">
        <SwitchRow
          id="thread-limit"
          title="Limit the threads that work at the same time"
          help="Further threads wait and start by themselves, your messages first."
          more="A thread that waits for you or for another thread does not count."
          on={!!settings.thread_limit}
          patch={(on) => ({ thread_limit: on ? FIRST_THREAD_LIMIT : null })}
        />
        {!!settings.thread_limit && (
          <div className="pl-7">
            <SettingRow id="thread-limit-number" title="Threads that work at the same time">
              <Select
                className="w-24"
                value={String(settings.thread_limit)}
                items={THREAD_LIMITS}
                onValueChange={(v) => void save('thread-limit-number', { thread_limit: Number(v) })}
              />
            </SettingRow>
          </div>
        )}
        <SwitchRow
          id="failure-retry"
          title="Retry failed turns"
          help="After a rate limit UAM waits, then tells the agent to continue. At most 3 times in a row."
          more="If Copilot gives no time, UAM waits 30 seconds, then 2 and 5 minutes, and at most 24 hours. When the context is full, it compacts and continues one time. It never sends your message again. Your next message, Stop or settling cancels a retry that waits."
          on={settings.failure_retry !== false}
          patch={(failure_retry) => ({ failure_retry })}
        />
        <SwitchRow
          id="auto-mode-recovery"
          title="Offer Fusion when a model is rate-limited"
          help="Copilot can finish the request with other models. UAM asks you first, every time."
          more="Fusion lets Copilot choose the models, so usage and cost can differ. It is a preview feature of Copilot. A conversation that is open now takes a change when it opens again."
          on={!!settings.auto_mode_recovery}
          patch={(auto_mode_recovery) => ({ auto_mode_recovery })}
        />
        <SettingRow
          id="resume-interrupted"
          title="Resume interrupted turns"
          help="After a restart of UAM, agents go on with their saved permissions. They can repeat an action."
          more="They can also use more tokens. An unanswered question is asked again once; after later restarts it waits for your answer. Messages queued behind a continued turn go after it."
        >
          <Segmented
            // Clear of the area around "More" that a finger presses.
            className="pointer-coarse:mt-1.5"
            value={settings.resume_turns ?? 'allow_all'}
            items={RESUME_TURNS}
            onValueChange={(v) =>
              void save('resume-interrupted', { resume_turns: v as NonNullable<Settings['resume_turns']> })
            }
          />
        </SettingRow>
      </SettingGroup>
    </Page>
  );
}
