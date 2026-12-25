import {
  AppWindow,
  ChevronRight,
  DatabaseBackup,
  Globe,
  Laptop,
  ListChecks,
  ListTree,
  MessagesSquare,
  Repeat2,
  SquareTerminal,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import type { Settings } from '../../api';
import { INSTALL_SPECIFY } from '../../lib/specKit';
import { Note, useApp, useSettings } from '../common';
import { Field } from '../TaskDefaults';
import type { SettingsPage } from '../SettingsNav';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { BACKUPS_SUBTITLE } from './backups';
import { SERVER_BROWSER_HELP } from './my-browser';
import {
  PendingSection,
  Section,
  SwitchRow,
  onCount,
  type AddSetting,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** The major features' switches, in the order Features lists them. */
const FEATURE_KEYS = [
  'spec_kit',
  'check_gate',
  'thread_messages',
  'autopilot',
  'my_browser',
  'server_browser',
  'my_computer',
  'routine_events',
  'terminal',
  'backups',
] as const;

export const featuresSummary = (settings: Settings) => onCount(settings, FEATURE_KEYS);

// Deep links to disabled pages open the feature switches instead.
export function featureHidden(id: SettingsPage, settings: Settings): boolean {
  return (
    (id === 'backups' && !settings.backups) ||
    (id === 'my-browser' && !settings.my_browser && !settings.server_browser) ||
    (id === 'my-computer' && !settings.my_computer)
  );
}

/** One row of Features: the feature's icon, then its switch row, then its choices and a link to its settings while on. */
function FeatureRow({
  icon: Icon,
  children,
  more,
}: Readonly<{ icon: LucideIcon; children: ReactNode; more?: ReactNode }>) {
  return (
    <div className="flex items-start gap-3 border-t border-hairline pt-3 first:border-t-0 first:pt-0">
      <Icon aria-hidden="true" className="mt-2 size-4 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {children}
        {more && <div className="flex flex-wrap items-center gap-2">{more}</div>}
      </div>
    </div>
  );
}

/** Every feature's switch is found in Features, on or off. */
export function searchFeatures(add: AddSetting, { settings }: SearchSources) {
  add(
    'features',
    'spec-kit',
    'Spec Kit',
    'specification plan tasks specify speckit company constitution extensions',
    !!settings.spec_kit,
  );
  if (settings.spec_kit) {
    add('features', 'spec-kit-constitution', 'Company constitution', 'spec kit rules principles path address');
    add('features', 'spec-kit-extensions', 'Extensions to install', 'spec kit extension names');
  }
  add('features', 'check-gate', 'Check gate', 'check command tests', !!settings.check_gate);
  add(
    'features',
    'thread-messages',
    'Thread messaging',
    'threads can message each other messaging peer link uam_send',
    !!settings.thread_messages,
  );
  add('features', 'autopilot', 'Autopilot', 'unattended execution high risk mode', !!settings.autopilot);
  add(
    'features',
    'my-browser',
    'My browser',
    'edge chrome computer sign-in web page uam_browser',
    !!settings.my_browser,
  );
  add(
    'features',
    'server-browser',
    'Browser on the server',
    'chrome chromium headless web page playwright uam_browser',
    !!settings.server_browser,
  );
  add(
    'features',
    'my-computer',
    'My computer',
    'windows powershell command script uam_powershell',
    !!settings.my_computer,
  );
  add(
    'features',
    'routine-events',
    'Event triggers for routines',
    'issue label pipeline pull merge request',
    !!settings.routine_events,
  );
  add('features', 'terminal', 'Terminal', 'shell access high risk', !!settings.terminal);
  add('features', 'backups', 'Backups', 'backup export import restore', !!settings.backups);
}

/** One optional company setting of Spec Kit, saved with Save; the service's refusal goes to the page's error line. */
function SpecKitField({
  id,
  label,
  hint,
  value,
  saving,
  lines,
  placeholder,
  onSave,
}: Readonly<{
  id: string;
  label: string;
  hint: string;
  value: string;
  saving: boolean;
  lines?: boolean;
  placeholder: string;
  onSave: (value: string) => Promise<boolean>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const changed = shown.trim() !== value;
  const field = {
    id,
    placeholder,
    className: 'min-w-0 flex-1 basis-48 font-mono text-code-sm',
    spellCheck: false,
    autoComplete: 'off',
    'aria-describedby': `${id}-hint`,
    value: shown,
    readOnly: saving,
  };
  return (
    <form
      data-setting={id}
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && changed) void onSave(shown.trim()).then((saved) => saved && setDraft(null));
      }}
    >
      <Field id={id} label={label} hint={hint} hintVisible>
        <div className="flex flex-wrap items-start gap-2">
          {lines ? (
            <Textarea {...field} rows={2} onChange={(e) => setDraft(e.target.value)} />
          ) : (
            <Input {...field} onChange={(e) => setDraft(e.target.value)} />
          )}
          <Button type="submit" variant="secondary" aria-label={`Save ${label}`} disabled={saving || !changed}>
            Save
          </Button>
        </div>
      </Field>
    </form>
  );
}

/** Spec Kit: the switch, whether the server has its program, and what the company adds to a new setup. */
function SpecKitSettings({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const settings = useSettings();
  const api = useApi();
  const on = !!settings.spec_kit;
  const [found, setFound] = useState<boolean | null>(null);
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    api.specKitStatus('', controller.signal).then(
      (s) => setFound(s.specify),
      () => {},
    );
    return () => controller.abort();
  }, [api, on]);
  return (
    <FeatureRow icon={ListTree}>
      <SwitchRow
        id="spec-kit"
        label="Spec Kit"
        helpVisible
        help="A new thread can write a specification, a plan and tasks before the code. UAM puts Spec Kit in the thread's folder and sends one message that names the steps. Off by default."
        checked={on}
        disabled={saving}
        onChange={(spec_kit) => void save({ spec_kit })}
      />
      {on && (
        <div className="flex flex-col gap-3">
          {found === false && (
            <Note tone="warn">
              UAM does not find <code className="font-mono text-code-sm">specify</code> on this server. Projects that
              have Spec Kit in Git work without it. For all others, install it:{' '}
              <code className="block font-mono text-code-sm [overflow-wrap:anywhere]">{INSTALL_SPECIFY}</code>
            </Note>
          )}
          <SpecKitField
            id="spec-kit-constitution"
            label="Company constitution"
            hint="Optional. UAM copies this text file to a project that has no constitution of its own. Else the agent writes a short one first."
            placeholder="/srv/company/constitution.md or https://…"
            value={settings.spec_kit_constitution ?? ''}
            saving={saving}
            onSave={(spec_kit_constitution) => save({ spec_kit_constitution })}
          />
          <SpecKitField
            id="spec-kit-extensions"
            label="Extensions to install"
            hint="Optional. One name in a line. UAM installs them when it puts Spec Kit in a project."
            placeholder="git"
            lines
            value={(settings.spec_kit_extensions ?? []).join('\n')}
            saving={saving}
            onSave={(names) => save({ spec_kit_extensions: names.split('\n').flatMap((n) => n.trim() || []) })}
          />
        </div>
      )}
    </FeatureRow>
  );
}

/** At the switch of a browser that agents cannot use yet, because the server has no `playwright-cli` that works. */
const NoPlaywright = () => (
  <Note tone="warn">
    This does not work yet: UAM finds no <code className="font-mono text-code-sm">playwright-cli</code> on this server
    that it can use. The page below shows what to do.
  </Note>
);

export function FeaturesPage({
  saving,
  save,
  open,
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { open: (id: SettingsPage, target?: string) => void }>) {
  const { settings, loaded } = useApp();
  const api = useApi();
  const browsers = !!settings.my_browser || !!settings.server_browser;
  const [noPlaywright, setNoPlaywright] = useState(false);
  useEffect(() => {
    if (!browsers) return;
    const controller = new AbortController();
    api.browserStatus(controller.signal).then(
      (s) => setNoPlaywright(s.cli.state !== 'ready'),
      () => {},
    );
    return () => controller.abort();
  }, [api, browsers]);
  return loaded ? (
    <Section id="features" title="Features" subtitle="Turning a feature off hides its settings and keeps your choices.">
      <div className="flex flex-col gap-3">
        <SpecKitSettings saving={saving} save={save} />
        <FeatureRow
          icon={ListChecks}
          more={
            settings.check_gate && (
              <Button size="sm" variant="link" onClick={() => open('worktrees', 'check-commands')}>
                Check commands
                <ChevronRight aria-hidden="true" />
              </Button>
            )
          }
        >
          <SwitchRow
            id="check-gate"
            label="Check gate"
            helpVisible
            help="After a turn that edited files, UAM runs the Project's check command and sends failures back to the agent. It does this in the thread's folder, at most twice per message. It runs without asking, so only in Allow all threads. Off by default."
            checked={!!settings.check_gate}
            disabled={saving}
            onChange={(check_gate) => void save({ check_gate })}
          />
        </FeatureRow>
        <FeatureRow icon={MessagesSquare}>
          <SwitchRow
            id="thread-messages"
            label="Thread messaging"
            helpVisible
            help="An agent can write to other threads and read their answers. It can write only to a thread with the same or fewer permissions than its own: Safe, then Assisted, then Allow all. A conversation that is open now gets this when it opens again."
            checked={!!settings.thread_messages}
            disabled={saving}
            onChange={(thread_messages) => void save({ thread_messages })}
          />
        </FeatureRow>
        <FeatureRow icon={Repeat2}>
          <SwitchRow
            id="autopilot"
            label="Autopilot"
            helpVisible
            help="With Autopilot, the agent keeps working, turn after turn, without waiting for you. Your approval rules and spending limits still apply. Turning this off lets a current run finish. Routines have their own Autopilot setting."
            checked={!!settings.autopilot}
            disabled={saving}
            onChange={(autopilot) => void save({ autopilot })}
          />
        </FeatureRow>
        <FeatureRow
          icon={AppWindow}
          more={
            settings.my_browser && (
              <Button size="sm" variant="link" onClick={() => open('my-browser')}>
                Connect the browser
                <ChevronRight aria-hidden="true" />
              </Button>
            )
          }
        >
          <SwitchRow
            id="my-browser"
            label="My browser"
            helpVisible
            help="High risk: agents can use the Edge or Chrome on your own computer, with everything it is signed in to. Turning this off disconnects at once. A conversation that is open now gets this when it opens again. Off by default."
            checked={!!settings.my_browser}
            disabled={saving}
            onChange={(my_browser) => void save({ my_browser })}
          />
          {settings.my_browser && noPlaywright && <NoPlaywright />}
        </FeatureRow>
        <FeatureRow
          icon={Globe}
          more={
            settings.server_browser && (
              <Button size="sm" variant="link" onClick={() => open('my-browser')}>
                See its state
                <ChevronRight aria-hidden="true" />
              </Button>
            )
          }
        >
          <SwitchRow
            id="server-browser"
            label="Browser on the server"
            helpVisible
            help={SERVER_BROWSER_HELP}
            checked={!!settings.server_browser}
            disabled={saving}
            onChange={(server_browser) => void save({ server_browser })}
          />
          {settings.server_browser && noPlaywright && <NoPlaywright />}
        </FeatureRow>
        <FeatureRow
          icon={Laptop}
          more={
            settings.my_computer && (
              <Button size="sm" variant="link" onClick={() => open('my-computer')}>
                Connect the computer
                <ChevronRight aria-hidden="true" />
              </Button>
            )
          }
        >
          <SwitchRow
            id="my-computer"
            label="My computer"
            helpVisible
            help="High risk: agents can run PowerShell commands on your Windows computer, with your rights. UAM asks you before each command that is not on your list, in all permission modes. Turning this off ends the commands at once. A conversation that is open now gets this when it opens again. Off by default."
            checked={!!settings.my_computer}
            disabled={saving}
            onChange={(my_computer) => void save({ my_computer })}
          />
        </FeatureRow>
        <FeatureRow icon={Zap}>
          <SwitchRow
            id="routine-events"
            label="Event triggers for routines"
            helpVisible
            help="Routines can also start on an event: an issue gets a label, a pull or merge request opens, or a pipeline fails. A pipeline counts on the default branch. Each such routine is checked every 5 minutes with gh or glab for its Project's repository, and runs once for each new event. Off, the choices are hidden and stored event routines do not run."
            checked={!!settings.routine_events}
            disabled={saving}
            onChange={(routine_events) => void save({ routine_events })}
          />
        </FeatureRow>
        <FeatureRow icon={SquareTerminal}>
          <SwitchRow
            id="terminal"
            label="Terminal"
            helpVisible
            help="High risk: anyone signed in can run shell commands on this machine as the Linux user that runs UAM. A thread's header opens the terminal in the project folder. No command asks for permission. Turning this off ends every open shell."
            checked={!!settings.terminal}
            disabled={saving}
            onChange={(terminal) => void save({ terminal })}
          />
        </FeatureRow>
        <FeatureRow
          icon={DatabaseBackup}
          more={
            settings.backups && (
              <Button size="sm" variant="link" onClick={() => open('backups')}>
                Manage backups
                <ChevronRight aria-hidden="true" />
              </Button>
            )
          }
        >
          <SwitchRow
            id="backups"
            label="Backups"
            helpVisible
            help={BACKUPS_SUBTITLE}
            checked={!!settings.backups}
            disabled={saving}
            onChange={(backups) => void save({ backups })}
          />
        </FeatureRow>
      </div>
    </Section>
  ) : (
    <PendingSection id="features" title="Features" label="Loading settings…" />
  );
}
