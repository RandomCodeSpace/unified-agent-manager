import { useState, type ReactNode } from 'react';
import type { Settings, SettingsPatch } from '../api';
import { OrgSourceChip } from './spec/OrgFiles';
import { Note } from './common';
import { Button } from './ui/button';
import { Input } from './ui/input';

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
}: Readonly<{ settings: Settings; onSave: (patch: SettingsPatch) => Promise<string | null> }>) {
  const found = settings.sdd_found;
  const names = [found?.speckit && 'Spec Kit', found?.openspec && 'OpenSpec'].filter(Boolean).join(' · ');
  const field = (key: SddKey) => ({
    value: settings[key] ?? '',
    onSave: (value: string) => onSave({ [key]: value }),
  });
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
        </Defaults>
      )}
    </>
  );
}
