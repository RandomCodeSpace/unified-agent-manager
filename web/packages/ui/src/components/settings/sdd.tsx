import { useRef, useState, type ReactNode } from 'react';
import { DEFAULT_SDD_FIRST, type SddFirstField, type Settings, type SettingsPatch, type SpecTool } from '../../api';
import { FIRST_KEY, specToolAvailable } from '../../lib/spec';
import { useApp, Note } from '../common';
import { OrgSourceChip } from '../spec/OrgFiles';
import { StepAgentsTable, stepAgentProvider, useStepAgentChoices } from '../spec/StepAgents';
import { SddExtensions } from '../SddExtensions';
import { Row } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { Section, type AddSetting, type SearchSources, type SettingsSave } from './parts';

type SddKey = 'sdd_speckit_constitution' | 'sdd_speckit_catalogs' | 'sdd_openspec_config';

const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{s}</code>;

/** One org file's default: a path or an https address, with the chip that says which, saved with Save. */
function OrgFileField({
  id,
  label,
  value,
  hint,
  onSave,
}: Readonly<{
  id: string;
  label: string;
  value: string;
  hint: ReactNode;
  /** Saves the value, answering the service's refusal or null. */
  onSave: (value: string) => Promise<string | null>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = draft ?? value;
  const changed = shown.trim() !== value;
  return (
    <form
      data-setting={id}
      className="flex min-w-0 flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (saving || !changed) return;
        setSaving(true);
        void onSave(shown.trim()).then((refused) => {
          setSaving(false);
          setError(refused);
          if (!refused) setDraft(null);
        });
      }}
    >
      <label htmlFor={id} className="text-ui font-medium text-ink">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          className="min-w-0 flex-1 basis-64 font-mono text-code-sm"
          spellCheck={false}
          autoComplete="off"
          placeholder="A file path or an HTTPS address"
          aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`}
          aria-invalid={!!error || undefined}
          value={shown}
          readOnly={saving}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
        />
        <OrgSourceChip value={shown} long />
        <Button
          type="submit"
          variant="primary"
          aria-label={`Save ${label}`}
          loading={saving}
          disabled={saving || !changed}
        >
          Save
        </Button>
      </div>
      {error && (
        <Note id={`${id}-error`} tone="error" role="alert">
          {error}
        </Note>
      )}
      <p id={`${id}-hint`} className="text-caption text-muted">
        {hint}
      </p>
    </form>
  );
}

/**
 * The text sent with a tool's first step after a setup (q1 A), saved with Save; Reset to default shows while the saved
 * text is not the default. An empty text is saved as none: the step goes alone.
 */
function FirstStepField({
  id,
  label,
  name,
  value,
  fallback,
  placeholder,
  hint,
  onSave,
  onReset,
}: Readonly<{
  id: string;
  label: string;
  /** The field with its tool, for its buttons' names: "Spec Kit first step for existing code". */
  name: string;
  value: string;
  fallback: string;
  placeholder: string;
  hint?: string;
  onSave: (value: string) => Promise<string | null>;
  onReset: () => Promise<string | null>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = draft ?? value;
  const changed = shown.trim() !== value;
  // A second press before the first re-renders must not send twice.
  const inFlight = useRef(false);
  const settle = (op: () => Promise<string | null>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    void op().then((refused) => {
      inFlight.current = false;
      setSaving(false);
      setError(refused);
      if (!refused) setDraft(null);
    });
  };
  const described = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ') || undefined;
  return (
    <form
      data-setting={id}
      className="flex min-w-0 flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && changed) settle(() => onSave(shown.trim()));
      }}
    >
      <label htmlFor={id} className="text-ui font-medium text-ink">
        {label}
      </label>
      <Textarea
        id={id}
        rows={value || draft ? 4 : 2}
        placeholder={placeholder}
        aria-describedby={described}
        aria-invalid={!!error || undefined}
        value={shown}
        readOnly={saving}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
      />
      {error && (
        <Note id={`${id}-error`} tone="error" role="alert">
          {error}
        </Note>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <p id={hint ? `${id}-hint` : undefined} className="min-w-48 flex-1 text-caption text-muted">
          {hint}
        </p>
        {value !== fallback && !changed && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Reset ${name} to default`}
            disabled={saving}
            onClick={() => settle(onReset)}
          >
            Reset to default
          </Button>
        )}
        <Button
          type="submit"
          size="sm"
          variant="primary"
          aria-label={`Save ${name}`}
          loading={saving}
          disabled={saving || !changed}
        >
          Save
        </Button>
      </div>
    </form>
  );
}

function Defaults({
  id,
  title,
  lead,
  children,
}: Readonly<{ id: string; title: string; lead: string; children: ReactNode }>) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4 border-t border-hairline pt-4">
      <h3 id={`${id}-title`} className="text-ui">
        <span className="font-semibold text-ink">{title}</span> <span className="text-muted">{lead}</span>
      </h3>
      {children}
    </section>
  );
}

/** Start specs from GitLab issues: From issue on a Thread's first step, off by default. */
function IssuesSwitch({
  on,
  onSave,
}: Readonly<{ on: boolean; onSave: (patch: SettingsPatch) => Promise<string | null> }>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = 'Start specs from GitLab issues';
  return (
    <div className="flex flex-col gap-2 border-t border-hairline pt-4">
      <Row
        id="sdd-gitlab-issues"
        label={label}
        helpVisible
        help="Uses glab for the Project's GitLab host. UAM reads one issue when you give its number, with one glab call. It never lists or searches issues, and never writes to them."
      >
        <Switch
          aria-label={label}
          aria-describedby="sdd-gitlab-issues-help"
          checked={on}
          disabled={saving}
          onCheckedChange={(sdd_gitlab_issues) => {
            setSaving(true);
            void onSave({ sdd_gitlab_issues }).then((refused) => {
              setSaving(false);
              setError(refused);
            });
          }}
        />
      </Row>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </div>
  );
}

/** Start the next step by itself (mock D): off by default; off, every mode waits for the owner's click. */
function AutoRunSwitch({
  on,
  onSave,
}: Readonly<{ on: boolean; onSave: (patch: SettingsPatch) => Promise<string | null> }>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (spec_auto_run: boolean) => {
    setSaving(true);
    setError(await onSave({ spec_auto_run }));
    setSaving(false);
  };
  return (
    <section aria-label="Start the next step by itself" className="flex flex-col gap-2 border-t border-hairline pt-4">
      <Row
        id="sdd-auto-run"
        label="Start the next step by itself"
        helpVisible
        help="When a guided step ends, Allow all starts the next one. Assisted asks the Decision model whether the step left a question for you, and waits only then, saying why. Safe always waits. A blocker, a question from the agent, a queued message or Stop always pauses. Hold in the step row keeps a Thread waiting until you resume. Off by default."
      >
        <Switch
          aria-label="Start the next step by itself"
          aria-describedby="sdd-auto-run-help"
          checked={on}
          disabled={saving}
          onCheckedChange={(next) => void change(next)}
        />
      </Row>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </section>
  );
}

/**
 * Send steps to agents (rsa D): the switch, and with it on, the step agents table. Off, steps go as they always did.
 */
function StepAgentsSettings({
  settings,
  onSave,
}: Readonly<{ settings: Settings; onSave: (patch: SettingsPatch) => Promise<string | null> }>) {
  const on = !!settings.sdd_step_agents;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { agents, error: listError } = useStepAgentChoices(on, null, stepAgentProvider(settings));
  const tools: SpecTool[] = (['speckit', 'openspec'] as const).filter((t) => specToolAvailable(settings, t));
  const save = (patch: SettingsPatch) => {
    setSaving(true);
    void onSave(patch).then((refused) => {
      setSaving(false);
      setError(refused);
    });
  };
  const label = 'Send steps to agents';
  return (
    <section aria-labelledby="sdd-step-agents-label" className="flex flex-col gap-3 border-t border-hairline pt-4">
      <Row
        id="sdd-step-agents"
        label={label}
        helpVisible
        help="When on, UAM adds one line to a step it sends, naming the agent below. Copilot decides sends the step alone."
      >
        <Switch
          aria-label={label}
          aria-describedby="sdd-step-agents-help"
          checked={on}
          disabled={saving}
          onCheckedChange={(sdd_step_agents) => save({ sdd_step_agents })}
        />
      </Row>
      {(error || listError) && (
        <Note tone="error" role="alert">
          {error || listError}
        </Note>
      )}
      {on && (
        <div className="flex min-w-0 flex-col gap-2">
          <h4 className="text-ui font-semibold text-ink">Step agents</h4>
          <p className="text-caption text-muted">
            Offers agents Copilot lists outside a Project: User ({code('~/.copilot/agents')}), Plugin and Remote.
            Project agents ({code('.github/agents')}) are picked in each Project&apos;s settings. Spec Kit&apos;s own{' '}
            {code('speckit.*')} agents and agents only you can start are left out.
          </p>
          <StepAgentsTable
            id="sdd-step-agent"
            tools={tools}
            agents={agents}
            value={settings.sdd_step_agent_map ?? {}}
            disabled={saving}
            onChange={(sdd_step_agent_map) => save({ sdd_step_agent_map })}
          />
        </div>
      )}
    </section>
  );
}

/**
 * Spec Kit extensions' hooks and commands in Threads (owner pick C): their hook blocks leave the replies for the turn's
 * timeline, and More steps on the step row lists the hooks offered and each command set. Off by default.
 */
function ExtensionStepsSwitch({
  on,
  onSave,
}: Readonly<{ on: boolean; onSave: (patch: SettingsPatch) => Promise<string | null> }>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (next: boolean) => {
    setSaving(true);
    setError(null);
    void onSave({ sdd_extension_steps: next }).then((e) => {
      setSaving(false);
      setError(e);
    });
  };
  return (
    <section aria-label="Spec Kit extension steps" className="flex flex-col gap-2 border-t border-hairline pt-4">
      <Row
        id="sdd-extension-steps"
        label="Show extension hooks and commands"
        helpVisible
        help="A Spec Kit Thread lists the hooks its extensions add to a step in the turn's steps, not in the reply, and More steps next to the next step runs an offered hook or an extension's own commands. Off by default."
      >
        <Switch
          aria-label="Show extension hooks and commands"
          aria-describedby="sdd-extension-steps-help"
          checked={on}
          disabled={saving}
          onCheckedChange={change}
        />
      </Row>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </section>
  );
}

/**
 * Specs repos (mock C): a Project may keep its new specs in a separate git checkout, chosen in its setup and in Edit
 * project. Off: every Project keeps its specs in its own folder. Off by default.
 */
function SpecsRepoSwitch({
  on,
  onSave,
}: Readonly<{ on: boolean; onSave: (patch: SettingsPatch) => Promise<string | null> }>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (next: boolean) => {
    setSaving(true);
    setError(null);
    void onSave({ sdd_specs_repo: next }).then((e) => {
      setSaving(false);
      setError(e);
    });
  };
  return (
    <section aria-label="Specs repos" className="flex flex-col gap-2 border-t border-hairline pt-4">
      <Row
        id="sdd-specs-repo"
        label="Allow a specs repo"
        helpVisible
        help="Let a Project keep its specs in a separate git checkout, which several Projects can share. Off: every Project keeps its specs in its own repo, as today. Off by default."
      >
        <Switch
          aria-label="Allow a specs repo"
          aria-describedby="sdd-specs-repo-help"
          checked={on}
          disabled={saving}
          onCheckedChange={change}
        />
      </Row>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </section>
  );
}

/**
 * Settings → SDD (E1A): the spec CLIs UAM found, then the org files an init writes into a Project that has none, each
 * a path on this machine or an https address downloaded at every setup. A tool's block shows only with its CLI found.
 */
export function SddSettings({
  settings,
  onSave,
  project,
}: Readonly<{
  settings: Settings;
  onSave: (patch: SettingsPatch) => Promise<string | null>;
  /** The Project the extensions list opens on (Manage). */
  project?: string;
}>) {
  const found = settings.sdd_found;
  const names = [found?.speckit && 'Spec Kit', found?.openspec && 'OpenSpec'].filter(Boolean).join(' · ');
  // A tool's settings show while its CLI is found and it is one of the workflows chosen in Features.
  const speckit = specToolAvailable(settings, 'speckit');
  const openspec = specToolAvailable(settings, 'openspec');
  const field = (key: SddKey) => ({
    value: settings[key] ?? '',
    onSave: (value: string) => onSave({ [key]: value }),
  });
  // A service older than the first-step texts sends none of them: their fields stay away.
  const first = (which: SddFirstField, label: string, placeholder: string, hint?: string) => {
    const key = FIRST_KEY[which];
    const value = settings[key];
    if (value === undefined) return null;
    return (
      <FirstStepField
        id={`sdd-${which.replace('_', '-first-')}`}
        label={label}
        name={`${which.startsWith('speckit') ? 'Spec Kit' : 'OpenSpec'} ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
        value={value}
        fallback={DEFAULT_SDD_FIRST[which]}
        placeholder={placeholder}
        hint={hint}
        onSave={(text) => onSave({ [key]: text })}
        onReset={() => onSave({ sdd_first_reset: [which] })}
      />
    );
  };
  return (
    <>
      {/* A service older than the switch sends no value: the switch stays away. */}
      {settings.spec_auto_run !== undefined && <AutoRunSwitch on={settings.spec_auto_run} onSave={onSave} />}
      <div className="flex flex-col gap-0.5 border-t border-hairline pt-4">
        <h3 className="text-ui font-semibold text-ink">Found on this machine</h3>
        <p className="text-ui text-muted">{names}</p>
      </div>
      <IssuesSwitch on={!!settings.sdd_gitlab_issues} onSave={onSave} />
      {settings.spec_tools !== false && <StepAgentsSettings settings={settings} onSave={onSave} />}
      {speckit && (
        <Defaults id="sdd-speckit" title="Spec Kit setup defaults" lead="Used when UAM sets up Spec Kit in a Project">
          <OrgFileField
            id="sdd-speckit-constitution"
            label="Constitution"
            hint={
              <>
                A file path or an HTTPS address. Written to {code('.specify/memory/constitution.md')} when the Project
                has none.
              </>
            }
            {...field('sdd_speckit_constitution')}
          />
          <OrgFileField
            id="sdd-speckit-catalogs"
            label="Extension catalogs"
            hint={
              <>
                An {code('extension-catalogs.yml')}. Written to {code('.specify/extension-catalogs.yml')}.
              </>
            }
            {...field('sdd_speckit_catalogs')}
          />
          {first(
            'speckit_existing',
            'First step for existing code',
            'Empty: sends the step alone',
            "Sent with Spec Kit's Constitution step when UAM sets up a Project that already has code. Empty sends the step alone.",
          )}
          {first('speckit_new', 'First step for a new project', "Empty: Copilot asks for the project's principles")}
        </Defaults>
      )}
      {openspec && (
        <Defaults id="sdd-openspec" title="OpenSpec setup defaults" lead="Used when UAM sets up OpenSpec in a Project">
          <OrgFileField
            id="sdd-openspec-config"
            label="Project config"
            hint={
              <>
                A {code('config.yaml')} with your {code('context:')} and {code('rules:')}. Written to{' '}
                {code('openspec/config.yaml')} when the Project has none; init adds its own keys to it.
              </>
            }
            {...field('sdd_openspec_config')}
          />
          {first(
            'openspec_existing',
            'First step for existing code',
            'Empty: sends the step alone',
            "Sent with OpenSpec's Explore step when UAM sets up a Project that already has code. Empty sends the step alone.",
          )}
          {first('openspec_new', 'First step for a new project', 'Empty: sends the Explore step alone')}
        </Defaults>
      )}
      {speckit && settings.spec_tools !== undefined && (
        <ExtensionStepsSwitch on={settings.sdd_extension_steps === true} onSave={onSave} />
      )}
      {(speckit || openspec) && settings.spec_tools !== undefined && (
        <SpecsRepoSwitch on={settings.sdd_specs_repo === true} onSave={onSave} />
      )}
      {speckit && <SddExtensions initialProject={project} onSave={onSave} />}
    </>
  );
}

/** Search words for SDD's first-step texts. */
const FIRST_STEP_WORDS = 'setup prompt text constitution explore';

export function searchSdd(add: AddSetting, { settings }: SearchSources) {
  const speckitShown = specToolAvailable(settings, 'speckit');
  const openspecShown = specToolAvailable(settings, 'openspec');
  const sddField = (id: string, label: string, aliases: string, value?: string) =>
    add('sdd', id, label, aliases, value || 'None');
  if (settings.spec_tools !== false)
    add(
      'sdd',
      'sdd-step-agents',
      'Send steps to agents',
      'step agents custom agent subagent reviewer implementer',
      !!settings.sdd_step_agents,
    );
  if ((speckitShown || openspecShown) && settings.spec_auto_run !== undefined)
    add(
      'sdd',
      'sdd-auto-run',
      'Start the next step by itself',
      'spec kit openspec auto run next step hold resume decision model',
      settings.spec_auto_run,
    );
  if (speckitShown) {
    sddField(
      'sdd-speckit-constitution',
      'Constitution',
      'spec kit speckit org file',
      settings.sdd_speckit_constitution,
    );
    sddField(
      'sdd-speckit-catalogs',
      'Extension catalogs',
      'spec kit speckit org file yml',
      settings.sdd_speckit_catalogs,
    );
    if (settings.sdd_speckit_first_existing !== undefined) {
      add('sdd', 'sdd-speckit-first-existing', 'Spec Kit first step for existing code', FIRST_STEP_WORDS);
      add('sdd', 'sdd-speckit-first-new', 'Spec Kit first step for a new project', FIRST_STEP_WORDS);
    }
    add(
      'sdd',
      'sdd-extension-steps',
      'Show extension hooks and commands',
      'spec kit speckit hooks more steps',
      !!settings.sdd_extension_steps,
    );
    add('sdd', 'sdd-extensions-title', 'Spec Kit extensions', 'install remove catalog marketplace');
  }
  if (openspecShown) {
    sddField(
      'sdd-openspec-config',
      'OpenSpec project config',
      'org file yaml context rules',
      settings.sdd_openspec_config,
    );
    if (settings.sdd_openspec_first_existing !== undefined) {
      add('sdd', 'sdd-openspec-first-existing', 'OpenSpec first step for existing code', FIRST_STEP_WORDS);
      add('sdd', 'sdd-openspec-first-new', 'OpenSpec first step for a new project', FIRST_STEP_WORDS);
    }
  }
}

export function SddPage({
  saveChecked,
  project,
}: Readonly<
  Pick<SettingsSave, 'saveChecked'> & {
    /** The Project the extensions list opens on (Manage in the Feature panel and Project settings). */
    project?: string;
  }
>) {
  const { settings } = useApp();
  return (
    <Section
      id="sdd"
      title="SDD"
      subtitle="Spec-driven development with the Spec Kit and OpenSpec CLIs installed on this machine."
    >
      <SddSettings settings={settings} onSave={saveChecked} project={project} />
    </Section>
  );
}
