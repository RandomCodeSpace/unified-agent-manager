import { useRef, useState, type ReactNode } from 'react';
import { DEFAULT_SDD_FIRST, type SddFirstField, type Settings, type SettingsPatch } from '../api';
import { FIRST_KEY } from '../lib/spec';
import { OrgSourceChip } from './spec/OrgFiles';
import { Note } from './common';
import { SddExtensions } from './SddExtensions';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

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
          variant="positive"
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
          variant="positive"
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
      <div className="flex flex-col gap-0.5 border-t border-hairline pt-4">
        <h3 className="text-ui font-semibold text-ink">Found on this machine</h3>
        <p className="text-ui text-muted">{names}</p>
      </div>
      {found?.speckit && (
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
      {found?.openspec && (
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
      {found?.speckit && <SddExtensions initialProject={project} onSave={onSave} />}
    </>
  );
}
