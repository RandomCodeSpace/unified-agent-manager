import { type ConfigurationKind, type Model } from '../../api';
import { Note } from '../common';
import { Field } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { TextArea } from './DocumentViewer';
import { agentEfforts, authoredModels, type DraftFieldProps } from './model';

export function AgentSkillPrimaryFields({
  kind,
  prefix,
  draft,
  busy,
  locked,
  change,
  models,
  modelStatus,
  invalidModel,
}: Readonly<
  DraftFieldProps & {
    kind: ConfigurationKind;
    models: Model[];
    modelStatus: string;
    invalidModel: boolean;
  }
>) {
  const selectedModel = draft.modelOrder[0] ?? draft.model;
  return (
    <>
      <Field
        id={`${prefix}-description`}
        label="Description"
        hint={
          kind === 'skills'
            ? 'Describe when the agent should use this skill.'
            : 'Describe the work this agent should handle.'
        }
      >
        <Input
          id={`${prefix}-description`}
          required
          maxLength={kind === 'skills' ? 1024 : undefined}
          value={draft.description}
          disabled={busy || locked}
          onChange={(e) => change({ description: e.target.value })}
        />
      </Field>
      {kind === 'agents' && (
        <Field
          id={`${prefix}-model`}
          label="Model (optional)"
          hintVisible={!!modelStatus || draft.modelOrder.length > 0}
          hint={
            draft.modelOrder.length
              ? 'The priority list in Advanced settings replaces this single-model choice.'
              : modelStatus || 'Choose an available Copilot model, or inherit the thread model.'
          }
        >
          <Select
            id={`${prefix}-model`}
            value={selectedModel}
            disabled={busy || locked || draft.modelOrder.length > 0}
            items={[
              { value: '', label: 'Inherit thread model' },
              ...(selectedModel && !models.some((model) => model.id === selectedModel)
                ? [{ value: selectedModel, label: `${selectedModel} (unavailable)`, hidden: true }]
                : []),
              ...models.map((model) => ({ value: model.id, label: model.name })),
            ]}
            onValueChange={(model) => change({ model })}
          />
          {invalidModel && (
            <Note tone="error" role="alert">
              A selected model is no longer available. Choose available models or inherit the thread model before adding
              this agent.
            </Note>
          )}
        </Field>
      )}
      <Field id={`${prefix}-prompt`} label={kind === 'agents' ? 'Agent instructions' : 'Skill instructions'}>
        <TextArea
          id={`${prefix}-prompt`}
          rows={10}
          required
          value={draft.prompt}
          disabled={busy || locked}
          onChange={(e) => change({ prompt: e.target.value })}
        />
      </Field>
    </>
  );
}

export function AgentSkillAdvancedFields({
  kind,
  prefix,
  draft,
  busy,
  locked,
  change,
  models,
}: Readonly<DraftFieldProps & { kind: ConfigurationKind; models: Model[] }>) {
  const hasModel = authoredModels(draft).length > 0;
  const supportedEfforts = agentEfforts(draft, models);
  // Keep catalog entries mounted when selection changes; hide unsupported efforts from the menu.
  const effortOptions = [
    ...new Set([
      ...models.flatMap((model) => model.efforts ?? []),
      ...(draft.reasoningEffort ? [draft.reasoningEffort] : []),
    ]),
  ];
  return (
    <>
      <Field
        id={`${prefix}-tools`}
        label={kind === 'agents' ? 'Tools (optional, one per line)' : 'Allowed tools (optional, one per line)'}
        hint={
          kind === 'agents'
            ? 'Leave empty for the provider defaults. Use native tool names.'
            : 'Tools preapproved while this skill is active. Saved as a YAML array.'
        }
      >
        <TextArea
          id={`${prefix}-tools`}
          rows={3}
          value={draft.tools}
          disabled={busy || locked || (kind === 'agents' && draft.noTools)}
          onChange={(e) => change({ tools: e.target.value })}
        />
      </Field>
      {kind === 'agents' ? (
        <>
          <Field
            id={`${prefix}-model-order`}
            label="Model priority list (optional)"
            hint="Replaces the single-model choice. Copilot tries these available models in order."
          >
            <Select
              id={`${prefix}-model-order`}
              value=""
              disabled={busy || locked || !models.some((model) => !draft.modelOrder.includes(model.id))}
              items={[
                { value: '', label: 'Add an available model' },
                ...models
                  .filter((model) => !draft.modelOrder.includes(model.id))
                  .map((model) => ({ value: model.id, label: model.name })),
              ]}
              onValueChange={(model) => {
                if (model) change({ modelOrder: [...draft.modelOrder, model] });
              }}
            />
          </Field>
          {draft.modelOrder.map((model, index) => (
            <div key={model} className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words text-ui">
                {index + 1}. {models.find((entry) => entry.id === model)?.name ?? `${model} (unavailable)`}
              </span>
              <Button
                size="sm"
                aria-label={`Move model ${index + 1} earlier`}
                disabled={busy || locked || index === 0}
                onClick={() => {
                  const order = [...draft.modelOrder];
                  [order[index - 1], order[index]] = [order[index], order[index - 1]];
                  change({ modelOrder: order });
                }}
              >
                Move up
              </Button>
              <Button
                size="sm"
                variant="danger"
                aria-label={`Remove model ${index + 1} from priority list`}
                disabled={busy || locked}
                onClick={() => change({ modelOrder: draft.modelOrder.filter((_, at) => at !== index) })}
              >
                Remove
              </Button>
            </div>
          ))}
          <Field
            id={`${prefix}-model-policy`}
            label="Model policy"
            hintVisible={!hasModel}
            hint={
              hasModel
                ? 'Required refuses dispatch when the configured models cannot be used.'
                : 'Choose a model to set a policy. No policy override is saved while inheriting.'
            }
          >
            <Select
              id={`${prefix}-model-policy`}
              value={hasModel ? draft.modelPolicy : ''}
              disabled={busy || locked || !hasModel}
              items={[
                { value: '', label: 'Preferred (default)' },
                { value: 'required', label: 'Required' },
              ]}
              onValueChange={(modelPolicy) => change({ modelPolicy })}
            />
          </Field>
          <Field
            id={`${prefix}-effort`}
            label="Reasoning effort"
            hintVisible={!hasModel}
            hint={
              hasModel
                ? 'Only effort levels supported by every selected model are offered.'
                : 'Choose a model to override effort. Otherwise the thread effort is inherited.'
            }
          >
            <Select
              id={`${prefix}-effort`}
              value={hasModel ? draft.reasoningEffort : ''}
              disabled={busy || locked || !hasModel}
              items={[
                { value: '', label: 'Inherit thread effort' },
                ...effortOptions.map((effort) => ({
                  value: effort,
                  label: supportedEfforts.includes(effort) ? effort : `${effort} (unavailable)`,
                  hidden: !supportedEfforts.includes(effort),
                })),
              ]}
              onValueChange={(reasoningEffort) => change({ reasoningEffort })}
            />
          </Field>
          <label htmlFor={`${prefix}-include-instructions`} className="flex items-center gap-2 text-ui">
            <Checkbox
              id={`${prefix}-include-instructions`}
              checked={draft.includeInstructions}
              disabled={busy || locked}
              onCheckedChange={(includeInstructions) => change({ includeInstructions })}
            />
            Include repository instructions when used as a subagent
          </label>
          <Field
            id={`${prefix}-target`}
            label="Target (other environments)"
            hint="Used by other Copilot environments; the current CLI ignores this field."
          >
            <Select
              id={`${prefix}-target`}
              value={draft.target}
              disabled={busy || locked}
              items={[
                { value: '', label: 'All environments' },
                { value: 'github-copilot', label: 'GitHub Copilot' },
                { value: 'vscode', label: 'VS Code' },
              ]}
              onValueChange={(target) => change({ target })}
            />
          </Field>
          <label htmlFor={`${prefix}-no-tools`} className="flex items-center gap-2 text-ui">
            <Checkbox
              id={`${prefix}-no-tools`}
              checked={draft.noTools}
              disabled={busy || locked}
              onCheckedChange={(noTools) => change({ noTools })}
            />
            Disable all tools
          </label>
          <Field
            id={`${prefix}-mcp`}
            label="Agent MCP servers (optional JSON)"
            hint="Native mcp-servers object. Shared servers can be configured in MCP servers settings."
          >
            <TextArea
              id={`${prefix}-mcp`}
              rows={4}
              value={draft.mcp}
              disabled={busy || locked}
              onChange={(e) => change({ mcp: e.target.value })}
            />
          </Field>
        </>
      ) : (
        <>
          <Field
            id={`${prefix}-argument-hint`}
            label="Argument hint (optional)"
            hint="Shown in the skill picker, for example [target] [mode]."
          >
            <Input
              id={`${prefix}-argument-hint`}
              value={draft.argumentHint}
              disabled={busy || locked}
              onChange={(e) => change({ argumentHint: e.target.value })}
            />
          </Field>
          <Field id={`${prefix}-license`} label="License (optional)">
            <Input
              id={`${prefix}-license`}
              value={draft.license}
              disabled={busy || locked}
              onChange={(e) => change({ license: e.target.value })}
            />
          </Field>
          <Field
            id={`${prefix}-compatibility`}
            label="Compatibility (optional)"
            hint="Required tools, runtimes or environment."
          >
            <Input
              id={`${prefix}-compatibility`}
              maxLength={500}
              value={draft.compatibility}
              disabled={busy || locked}
              onChange={(e) => change({ compatibility: e.target.value })}
            />
          </Field>
        </>
      )}
      <label htmlFor={`${prefix}-automatic`} className="flex items-center gap-2 text-ui">
        <Checkbox
          id={`${prefix}-automatic`}
          checked={draft.automatic}
          disabled={busy || locked}
          onCheckedChange={(automatic) => change({ automatic })}
        />
        {kind === 'agents' ? 'Allow automatic agent selection' : 'Allow automatic skill invocation'}
      </label>
      <label htmlFor={`${prefix}-invocable`} className="flex items-center gap-2 text-ui">
        <Checkbox
          id={`${prefix}-invocable`}
          checked={draft.invocable}
          disabled={busy || locked}
          onCheckedChange={(invocable) => change({ invocable })}
        />
        {kind === 'agents' ? 'Allow manual agent selection' : 'Allow manual skill invocation'}
      </label>
      {!draft.automatic && !draft.invocable && (
        <Note tone="warn">
          Both automatic and manual invocation are disabled.
          {kind === 'agents'
            ? ' The agent can still be invoked programmatically.'
            : ' This skill will not be available through either method.'}
        </Note>
      )}
      <Field
        id={`${prefix}-metadata`}
        label="Metadata (optional JSON)"
        hint={
          kind === 'agents'
            ? 'Optional metadata for other environments; the current Copilot CLI ignores it.'
            : 'An object of string keys and values.'
        }
      >
        <TextArea
          id={`${prefix}-metadata`}
          rows={3}
          value={draft.metadata}
          disabled={busy || locked}
          onChange={(e) => change({ metadata: e.target.value })}
        />
      </Field>
    </>
  );
}
