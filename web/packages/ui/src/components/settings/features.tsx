import {
  ChevronRight,
  DatabaseBackup,
  FileStack,
  ListChecks,
  MessagesSquare,
  Repeat2,
  SquareTerminal,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Settings } from '../../api';
import { specToolAvailable } from '../../lib/spec';
import { useApp } from '../common';
import type { SettingsPage } from '../SettingsNav';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { BACKUPS_SUBTITLE } from './backups';
import {
  PendingSection,
  Section,
  SwitchRow,
  SETTINGS_SEGMENTS,
  type AddSetting,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** The major features' switches, in the order Features lists them. */
const FEATURE_KEYS = [
  'spec_tools',
  'check_gate',
  'thread_messages',
  'autopilot',
  'routine_events',
  'terminal',
  'backups',
] as const;

export function featuresSummary(settings: Settings): string {
  return `${FEATURE_KEYS.filter((k) => settings[k]).length} of ${FEATURE_KEYS.length} on`;
}

/** The SDD workflows chosen in Features: Spec Kit, OpenSpec or both (each is on while absent). */
type SddWorkflows = 'speckit' | 'openspec' | 'both' | '';

function sddWorkflows(settings: Settings): SddWorkflows {
  const speckit = settings.speckit_enabled !== false;
  const openspec = settings.openspec_enabled !== false;
  if (speckit && openspec) return 'both';
  if (speckit) return 'speckit';
  return openspec ? 'openspec' : '';
}

const SDD_WORKFLOW_ITEMS = [
  { value: 'speckit', label: 'Spec Kit' },
  { value: 'openspec', label: 'OpenSpec' },
  { value: 'both', label: 'Both' },
];

// Deep links to disabled pages open the feature switches instead.
export function featureHidden(id: SettingsPage, settings: Settings): boolean {
  if (id === 'sdd') return !specToolAvailable(settings, 'speckit') && !specToolAvailable(settings, 'openspec');
  if (id === 'backups') return !settings.backups;
  return false;
}

/** The workflows' own switches: a service too old for them has Spec-driven development alone. */
const canChooseWorkflows = (settings: Settings) =>
  settings.speckit_enabled !== undefined && settings.openspec_enabled !== undefined;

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
  if (settings.spec_tools !== undefined) {
    add(
      'features',
      'spec-tools',
      'Spec-driven development',
      'sdd spec kit speckit openspec specification feature steps workflow',
      settings.spec_tools,
    );
    if (settings.spec_tools && canChooseWorkflows(settings))
      add(
        'features',
        'sdd-workflows',
        'SDD workflows',
        'spec kit speckit openspec both',
        SDD_WORKFLOW_ITEMS.find((i) => i.value === sddWorkflows(settings))?.label,
        SDD_WORKFLOW_ITEMS.map((i) => i.label),
      );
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
    'routine-events',
    'Event triggers for routines',
    'issue label pipeline pull merge request',
    !!settings.routine_events,
  );
  add('features', 'terminal', 'Terminal', 'shell access high risk', !!settings.terminal);
  add('features', 'backups', 'Backups', 'backup export import restore', !!settings.backups);
}

export function FeaturesPage({
  saving,
  save,
  open,
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { open: (id: SettingsPage, target?: string) => void }>) {
  const { settings, loaded } = useApp();
  const sddFound = settings.sdd_found;
  return loaded ? (
    <Section id="features" title="Features" subtitle="Turning a feature off hides its settings and keeps your choices.">
      <div className="flex flex-col gap-3">
        {settings.spec_tools !== undefined && (
          <FeatureRow
            icon={FileStack}
            more={
              settings.spec_tools && (
                <>
                  {canChooseWorkflows(settings) && (
                    <div data-setting="sdd-workflows">
                      <Segmented
                        aria-label="SDD workflows"
                        className={SETTINGS_SEGMENTS}
                        value={sddWorkflows(settings)}
                        disabled={saving}
                        items={SDD_WORKFLOW_ITEMS}
                        onValueChange={(v) =>
                          void save({ speckit_enabled: v !== 'openspec', openspec_enabled: v !== 'speckit' })
                        }
                      />
                    </div>
                  )}
                  {!featureHidden('sdd', settings) ? (
                    <Button size="sm" variant="link" onClick={() => open('sdd')}>
                      SDD settings
                      <ChevronRight aria-hidden="true" />
                    </Button>
                  ) : (
                    sddFound && (
                      <span className="text-caption text-muted">
                        SDD settings appear when a selected workflow's CLI is installed.
                      </span>
                    )
                  )}
                </>
              )
            }
          >
            <SwitchRow
              id="spec-tools"
              label="Spec-driven development"
              helpVisible
              help="Offer Spec Kit or OpenSpec in new Threads and show the steps above the composer. UAM reads local files and sends the tool's commands. On by default."
              checked={settings.spec_tools}
              disabled={saving}
              onChange={(spec_tools) =>
                void save(
                  spec_tools && !sddWorkflows(settings)
                    ? { spec_tools, speckit_enabled: true, openspec_enabled: true }
                    : { spec_tools },
                )
              }
            />
          </FeatureRow>
        )}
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
            help="After a turn that edited files, UAM runs the Project's check command in the Thread's folder and sends the failures back to the agent, at most twice per message. It runs without asking, so only in Allow all Threads. Off by default."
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
            help="Threads can message each other. Starting a new thread links it to its creator, even when unattended. Other pairs need your approval. Each pair gets 6 deliveries by default. You can deny messages in Linked threads. Reopen existing conversations to get the tool."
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
        <FeatureRow icon={Zap}>
          <SwitchRow
            id="routine-events"
            label="Event triggers for routines"
            helpVisible
            help="Routines can also start when an issue gets a label, a pull request or merge request opens, or a pipeline fails on the default branch. Each such routine is checked every 5 minutes with gh or glab for its Project's repository, and runs once for each new event. Off, the choices are hidden and stored event routines do not run."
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
            help="High risk. Run shell commands in the project folder from a Thread's header. Anyone signed in can then run them on this machine as the uam user, without the agent's permission prompts. Turning this off ends every open shell."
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
