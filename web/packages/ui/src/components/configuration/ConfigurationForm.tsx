import { useState, type SubmitEvent } from 'react';
import { describeError, type ConfigurationKind, type Model } from '../../api';
import { Note, Summary } from '../common';
import { Field, useInlineForm } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { AgentSkillAdvancedFields, AgentSkillPrimaryFields } from './AgentSkillFields';
import { TextArea } from './DocumentViewer';
import { HookAdvancedFields, HookPrimaryFields } from './HookFields';
import { LABELS, documentOf, fileName, type Draft } from './model';

export function ConfigurationForm({
  kind,
  draft,
  busy,
  locked,
  error,
  models,
  modelStatus,
  invalidModel,
  invalidEffort,
  onChange,
  onSave,
  onCancel,
}: Readonly<{
  kind: ConfigurationKind;
  draft: Draft;
  busy: boolean;
  locked: boolean;
  error: string | null;
  models: Model[];
  modelStatus: string;
  invalidModel: boolean;
  invalidEffort: boolean;
  onChange: (value: Draft) => void;
  onSave: (event: SubmitEvent) => void;
  onCancel: () => void;
}>) {
  const prefix = `configuration-${kind}`;
  const label = kind === 'instructions' ? fileName(draft) : LABELS[kind];
  const editing = !!draft.revision;
  const change = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const [previewError, setPreviewError] = useState<string | null>(null);
  const nativeEditor = (
    <Field
      id={`${prefix}-document`}
      label={kind === 'instructions' ? `${label} (Markdown)` : 'Full native document'}
      hint={
        kind === 'instructions'
          ? 'Written to this file in the selected scope. These instructions are shared with Copilot CLI.'
          : 'All native fields are preserved. Edit Markdown with YAML frontmatter, or the complete JSON hook file.'
      }
    >
      <TextArea
        id={`${prefix}-document`}
        rows={16}
        disabled={busy || locked}
        value={draft.raw ?? ''}
        onChange={(e) => change({ raw: e.target.value })}
      />
    </Field>
  );
  const formRef = useInlineForm<HTMLFormElement>(() => {
    if (!busy) onCancel();
  });
  return (
    <form
      ref={formRef}
      aria-label={`${editing ? 'Edit' : 'Add'} ${label}`}
      className="flex min-w-0 flex-col gap-3 rounded-md bg-tint-well p-3"
      onSubmit={onSave}
    >
      {kind !== 'instructions' && (
        <Field
          id={`${prefix}-name`}
          label="Name"
          hint={
            kind === 'skills'
              ? 'Lowercase letters, numbers and hyphens. The service chooses the file path.'
              : 'Letters, digits, dots, underscores and hyphens, starting with a letter or digit. The service chooses the file path.'
          }
        >
          {/* Agents and hooks follow the service's rule (configuration.go): no ".." anywhere. */}
          <Input
            id={`${prefix}-name`}
            required
            pattern={kind === 'skills' ? '[a-z0-9]+(-[a-z0-9]+)*' : '(?!.*\\.\\.)[A-Za-z0-9][A-Za-z0-9_.\\-]*'}
            maxLength={kind === 'skills' ? 64 : 128}
            value={draft.name}
            disabled={busy || locked || editing}
            onChange={(e) => change({ name: e.target.value })}
          />
        </Field>
      )}
      {draft.path && (
        <Note className="break-all">
          {draft.path}
          {kind === 'skills' && (
            <span className="mt-1 block">Saving changes this resolved file and any aliases that link to it.</span>
          )}
        </Note>
      )}
      {draft.raw !== null ? (
        kind === 'instructions' ? (
          nativeEditor
        ) : (
          <details open className="group">
            <Summary className="text-ui font-medium">Advanced settings</Summary>
            <div className="mt-3">{nativeEditor}</div>
          </details>
        )
      ) : (
        <>
          {kind === 'hooks' ? (
            <HookPrimaryFields prefix={prefix} draft={draft} busy={busy} locked={locked} change={change} />
          ) : (
            <AgentSkillPrimaryFields
              kind={kind}
              prefix={prefix}
              draft={draft}
              busy={busy}
              locked={locked}
              change={change}
              models={models}
              modelStatus={modelStatus}
              invalidModel={invalidModel}
            />
          )}
          <details className="group">
            <Summary className="text-ui font-medium">Advanced settings</Summary>
            <div className="mt-3 flex flex-col gap-3">
              {kind === 'hooks' ? (
                <HookAdvancedFields prefix={prefix} draft={draft} busy={busy} locked={locked} change={change} />
              ) : (
                <AgentSkillAdvancedFields
                  kind={kind}
                  prefix={prefix}
                  draft={draft}
                  busy={busy}
                  locked={locked}
                  change={change}
                  models={models}
                />
              )}
              <Button
                className="self-start"
                size="sm"
                disabled={busy || locked || invalidModel || invalidEffort}
                onClick={() => {
                  try {
                    change({ raw: documentOf(kind, draft) });
                    setPreviewError(null);
                  } catch (e) {
                    setPreviewError(describeError(e));
                  }
                }}
              >
                Edit full document for advanced options
              </Button>
            </div>
          </details>
        </>
      )}
      {(error || previewError) && (
        <Note tone="error" role="alert">
          {error || previewError}
        </Note>
      )}
      {invalidEffort && (
        <Note tone="error" role="alert">
          The selected reasoning effort is not supported by every selected model. Choose another effort in Advanced
          settings.
        </Note>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="positive" type="submit" disabled={locked || invalidModel || invalidEffort} loading={busy}>
          {editing || kind === 'instructions' ? 'Save' : 'Add'} {label}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
