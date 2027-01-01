import {
  AlertIcon,
  BoltIcon,
  ChecklistIcon,
  DatabaseIcon,
  GlobeIcon,
  LaptopIcon,
  MessagesIcon,
  PlusIcon,
  PullRequestIcon,
  RepeatIcon,
  SettingGroup,
  Text,
  TreeIcon,
  Code,
} from '@nodaic/ui';
import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { Settings } from '../../api';
import { INSTALL_SPECIFY } from '../../lib/specKit';
import { counted } from '../../lib/worktrees';
import { Note, useSettings } from '../common';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { Page, SettingRow, SwitchRow, TextRow, onCount } from './parts';
import { useKept, useRows } from './save';

const plain = (s: Settings) => [s.spec_kit, s.check_gate, s.thread_messages !== false, s.routine_events, s.backups];
/** Where an agent acts without the owner's word, or with their rights. */
const risky = (s: Settings) => [s.allow_all_launch, s.autopilot, s.merge_when_green, s.my_browser, s.my_computer];

export const featuresState = (settings: Settings) =>
  `${onCount(plain(settings))}, high risk: ${onCount(risky(settings))}`;

/** What the company adds to a new setup of Spec Kit, and whether the server has its program. */
function SpecKit() {
  const settings = useSettings();
  const api = useApi();
  const { save, waits } = useRows();
  const [found, setFound] = useState<boolean | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.specKitStatus('', controller.signal).then(
      (s) => setFound(s.specify),
      () => {},
    );
    return () => controller.abort();
  }, [api]);
  const id = 'spec-kit-extensions';
  const saved = (settings.spec_kit_extensions ?? []).join('\n');
  const [draft, setDraft] = useKept<string | null>(id, null);
  const names = (draft ?? saved).split('\n').flatMap((n) => n.trim() || []);
  const changed = names.join('\n') !== saved;
  return (
    <SettingGroup>
      {found === false && (
        <div className="py-2">
          <Note tone="warn">
            UAM does not find <Code plain>specify</Code> on this server. Projects that have Spec Kit in Git work without
            it. For all others, install it: <Code plain>{INSTALL_SPECIFY}</Code>
          </Note>
        </div>
      )}
      <TextRow
        id="spec-kit-constitution"
        title="Company constitution"
        help="A path or an address. UAM copies this text to a project that has none of its own."
        more="Optional. Without it, the agent writes a short one first."
        width="w-80"
        field={{ code: true, placeholder: '/srv/company/constitution.md or https://…' }}
        value={settings.spec_kit_constitution ?? ''}
        onSave={(spec_kit_constitution) => save('spec-kit-constitution', { spec_kit_constitution })}
      />
      <SettingRow
        id={id}
        title="Extensions to install"
        help="One name in a line. UAM installs them when it puts Spec Kit in a project."
      >
        <form
          className="flex min-w-0 items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed) void save(id, { spec_kit_extensions: names }).then((ok) => ok && setDraft(null));
          }}
        >
          <Textarea
            code
            rows={2}
            className="w-80 max-w-full"
            spellCheck={false}
            autoComplete="off"
            placeholder="git"
            value={draft ?? saved}
            readOnly={waits(id)}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={waits(id) || !changed}>
            Save
          </Button>
        </form>
      </SettingRow>
    </SettingGroup>
  );
}

const NO_BROWSER = { missing: false, threads: 0 };

/**
 * The owner's browser while its switch is on: agents cannot use it yet, because the server has no `playwright-cli` that
 * works, and how many threads use it now, which a press on the switch would disconnect.
 */
function useBrowserNow(on: boolean) {
  const api = useApi();
  const [now, setNow] = useState(NO_BROWSER);
  // What was read before the switch changed is of another time.
  const [was, setWas] = useState(on);
  if (was !== on) {
    setWas(on);
    setNow(NO_BROWSER);
  }
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    api.browserStatus(controller.signal).then(
      (s) => setNow({ missing: s.cli.state !== 'ready', threads: s.owner?.threads ?? 0 }),
      () => {},
    );
    return () => controller.abort();
  }, [api, on]);
  return on ? now : NO_BROWSER;
}

/** How many commands run on the owner's computer now, while its switch is on: a press on the switch would end them. */
function useCommandsNow(on: boolean) {
  const api = useApi();
  const [running, setRunning] = useState(0);
  const [was, setWas] = useState(on);
  if (was !== on) {
    setWas(on);
    setRunning(0);
  }
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    api.computerHistory('', controller.signal).then(
      ({ commands }) =>
        setRunning(commands.filter((c) => (c.decided === 'rule' || c.decided === 'once') && !c.ended).length),
      () => {},
    );
    return () => controller.abort();
  }, [api, on]);
  return on ? running : 0;
}

/** What a press on a switch that is on would end now: "2 threads use it now. Off disconnects them." */
const ends = (n: number, one: string, [does, doMany]: [string, string], off: string) =>
  n > 0 && `${counted(n, one)} ${n === 1 ? does : doMany} now. Off ${off} ${n === 1 ? 'it' : 'them'}. `;

/** The switch of each major feature. Those that can do harm stand together, and one that is on has the ground of a warning. */
export function FeaturesPage({ open }: Readonly<{ open: (page: string, setting?: string) => void }>) {
  const settings = useSettings();
  const browser = useBrowserNow(!!settings.my_browser);
  const commands = useCommandsNow(!!settings.my_computer);
  /** The way to the settings of a feature that is on. */
  const way = (on: boolean | undefined, words: string, page: string, setting?: string) =>
    on && (
      <Button size="sm" variant="link" onClick={() => open(page, setting)}>
        {words}
      </Button>
    );
  return (
    <Page info="A feature that is off shows no settings. Your choices stay saved.">
      <SettingGroup>
        <SwitchRow
          id="spec-kit"
          icon={<TreeIcon />}
          title="Spec Kit"
          help="A new thread can write a specification, a plan and tasks before the code."
          more="UAM puts Spec Kit in the thread's folder and sends one message that names the steps. Off by default."
          on={!!settings.spec_kit}
          patch={(spec_kit) => ({ spec_kit })}
        />
        {settings.spec_kit && <SpecKit />}
        <SwitchRow
          id="check-gate"
          icon={<ChecklistIcon />}
          title="Check gate"
          help="After a turn that edited files, UAM runs the project's check command and sends failures back."
          fact={way(settings.check_gate, 'Check commands', 'worktrees', 'check-commands')}
          more="It runs in the thread's folder, at most twice per message. It runs without asking, so only in Allow all threads. Off by default."
          on={!!settings.check_gate}
          patch={(check_gate) => ({ check_gate })}
        />
        <SwitchRow
          id="thread-messages"
          icon={<MessagesIcon />}
          title="Thread messaging"
          help="An agent can message a thread that it started or that you tag with @, in any project, and gets its reply. The other thread works with its own permissions, which can be more."
          more="On by default. Turning this off blocks new messages at once. When you turn it back on, a conversation gets the tool the next time it opens."
          on={settings.thread_messages !== false}
          patch={(thread_messages) => ({ thread_messages })}
        />
        <SwitchRow
          id="routine-events"
          icon={<BoltIcon />}
          title="Event triggers for routines"
          help="A routine can also start when an issue gets a label, a merge request opens or a pipeline fails."
          more="A pipeline counts on the default branch. UAM checks each such routine every 5 minutes with gh or glab for its project's repository, and starts it once for each new event. Off, the choices are hidden and stored event routines do not run."
          on={!!settings.routine_events}
          patch={(routine_events) => ({ routine_events })}
        />
        <SwitchRow
          id="backups"
          icon={<DatabaseIcon />}
          title="Backups"
          help="Move projects, threads and settings to another machine. The Copilot sign-in never leaves this one."
          fact={way(settings.backups, 'Manage backups', 'backups')}
          on={!!settings.backups}
          patch={(backups) => ({ backups })}
        />
      </SettingGroup>
      <SettingGroup
        risk
        title="High risk"
        icon={<AlertIcon />}
        info="Here an agent acts without your word, or with your rights."
        aside={
          <Text as="span" size="s" tone="neutral">
            {onCount(risky(settings))}
          </Text>
        }
      >
        <SwitchRow
          risk
          id="allow-all-launch"
          icon={<PlusIcon />}
          title="Start threads without confirmation"
          help="In Allow all, an agent starts the threads that it finds necessary, as many as it needs."
          more="These are the threads you ask for, and those it finds necessary. Turn this off to review every launch. A thread with a budget always asks. The same is true for the routines that an agent creates or starts. On by default."
          on={!!settings.allow_all_launch}
          patch={(allow_all_launch) => ({ allow_all_launch })}
        />
        <SwitchRow
          risk
          id="autopilot"
          icon={<RepeatIcon />}
          title="Autopilot"
          help="The agent works turn after turn and does not wait for you. Approval rules and budgets still apply."
          more="Turning this off lets a current run finish. Routines have their own Autopilot setting."
          on={!!settings.autopilot}
          patch={(autopilot) => ({ autopilot })}
        />
        <SwitchRow
          risk
          id="merge-when-green"
          icon={<PullRequestIcon />}
          title="Merge when green"
          help="UAM merges the request of an idle thread into the default branch when its required checks pass."
          more="It squash-merges once no review thread is unresolved, no collaborator requested changes, and the thread has the request's head checked out. It merges as you would, pinned to that head: never forced, never as an admin, never past a rule. The conversation notes the merge."
          on={!!settings.merge_when_green}
          patch={(merge_when_green) => ({ merge_when_green })}
        />
        <SwitchRow
          risk
          id="my-browser"
          icon={<GlobeIcon />}
          title="My browser"
          help="Agents use the Edge or Chrome on your own computer, with everything it is signed in to."
          fact={
            settings.my_browser && (
              <>
                {browser.missing && 'It does not work yet: the server has no playwright-cli that UAM can use. '}
                {ends(browser.threads, 'thread', ['uses it', 'use it'], 'disconnects')}
                {way(settings.my_browser, 'Connect the browser', 'computer', 'my-browser-state')}
              </>
            )
          }
          more="Turning this off disconnects at once. A conversation that is open now gets this when it opens again. Off by default."
          on={!!settings.my_browser}
          patch={(my_browser) => ({ my_browser })}
        />
        <SwitchRow
          risk
          id="my-computer"
          icon={<LaptopIcon />}
          title="My computer"
          help="Agents run PowerShell commands on your Windows computer, with your rights."
          fact={
            settings.my_computer && (
              <>
                {ends(commands, 'command', ['runs', 'run'], 'ends')}
                {way(settings.my_computer, 'Connect the computer', 'computer', 'my-computer-state')}
              </>
            )
          }
          more="UAM asks you before each command that is not on your list, in all permission modes. Turning this off ends the commands at once. A conversation that is open now gets this when it opens again. Off by default."
          on={!!settings.my_computer}
          patch={(my_computer) => ({ my_computer })}
        />
      </SettingGroup>
    </Page>
  );
}
