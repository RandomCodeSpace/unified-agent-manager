import { Cpu, Star } from 'lucide-react';
import { modelName, providerLabel, type Model } from '../../api';
import { effortLabel } from '../../lib/composer';
import { estimateTurnCost, formatCredits } from '../../lib/cost';
import { ModelIcon } from '../ModelIcon';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { Picker } from './Picker';
import { PRICE_COLUMNS, PRICE_UNIT, costNotes, hasPrice, priceCells } from './modelPrices';
import { ModelSettings } from './ModelSettings';
import { SPAWNED, sizeWords, type Choice, type ComposerTask } from './shared';
import type { NextSettings, SettingsChoices } from './useNextSettings';

const NO_ICON = <Cpu aria-hidden="true" className="text-faint" />;

/** The model and its effort in words; Default goes without saying. */
const spokenModel = (name: string, effort: string) => (effort ? `${name} · ${effortLabel(effort)} effort` : name);

/**
 * Who works on the next message, and how hard: the model, its effort and its context size. Each model stands with its
 * price where the provider reports usage.
 */
export function ModelPicker({
  task: { session, newTask, subagent },
  settings,
  disabled,
  busy,
  onSettings,
}: Readonly<{
  task: ComposerTask;
  settings: NextSettings;
  disabled: boolean;
  busy: boolean;
  onSettings: SettingsChoices['onSettings'];
}>) {
  const { catalog, models, selection, modelLabel, routed } = settings;
  const { meta, settings: appSettings, openModels } = useApp();
  // The model new Threads start on (Settings, New threads) is the favourite: it leads the list with a star. No new setting.
  const favorite = appSettings.task_defaults?.provider === session.provider ? appSettings.task_defaults.model : '';
  const listed = favorite
    ? [...models.filter((m) => m.id === favorite), ...models.filter((m) => m.id !== favorite)]
    : models;
  // The models hidden in Settings are not in the menu: its last row counts them and opens Settings on Models.
  const hiddenCount = subagent ? 0 : catalog.length - models.length;
  // What a model costs, where the provider reports usage. A custom provider bills on its own, as in Settings, Models.
  const customOf = (m: Model) => appSettings.custom_models?.find((c) => `${c.name}/${c.model_id}` === m.id)?.name;
  const billed = (m: Model) => !!session.capabilities.usage && !customOf(m);
  // Prices in aligned columns under one unit, once one listed model has a price: columns of "Unknown" say nothing.
  const priced = listed.some((m) => billed(m) && hasPrice(m));
  const recentRoute =
    session.model === 'auto' && session.last_model ? models.find((m) => m.id === session.last_model) : undefined;
  const effort = subagent ? (subagent.effort ?? '') : selection.effort;
  const shown = subagent ? (subagent.model ?? '') : selection.model;

  function choice(m: Model): Choice {
    const estimate = estimateTurnCost(m, session.context, selection.context_size);
    const starred = m.id === favorite;
    const costs = billed(m);
    return {
      value: m.id,
      icon: <ModelIcon model={m.id} fallback={<span aria-hidden="true" className="size-4" />} className="size-4" />,
      label: starred ? (
        <span className="flex items-center gap-1">
          <span className="truncate">{m.name}</span>
          <Star aria-hidden="true" className="size-3 shrink-0 fill-current text-attention" />
        </span>
      ) : (
        m.name
      ),
      cells: priced && costs ? priceCells(m) : undefined,
      group: customOf(m),
      description: [
        starred ? 'Default for new threads' : '',
        ...(costs ? costNotes(m, m.id === selection.model ? effort : '', recentRoute) : []),
        costs && estimate !== null
          ? `Estimate: ≈ ${formatCredits(estimate)} AI credits per model request, input only`
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    };
  }

  const display = subagent
    ? subagent.model
      ? modelName(meta, session.provider, subagent.model)
      : 'Not reported'
    : modelLabel;
  return (
    <Picker
      id="composer-model"
      side={newTask ? 'bottom' : 'top'}
      icon={<ModelIcon model={shown} fallback={NO_ICON} />}
      label="Model"
      heading={providerLabel(meta, session.provider)}
      value={shown}
      display={display}
      detail={effort && effortLabel(effort)}
      spoken={spokenModel(display, effort)}
      choices={listed.map(choice)}
      columns={priced ? { names: PRICE_COLUMNS, note: PRICE_UNIT } : undefined}
      notice={
        settings.hiddenModel && openModels && !subagent
          ? { label: 'You hid this model', action: 'Show it in Settings', onSelect: openModels }
          : undefined
      }
      footer={
        hiddenCount && openModels
          ? {
              label: `${hiddenCount} hidden ${hiddenCount === 1 ? 'model' : 'models'} · Manage`,
              onSelect: openModels,
            }
          : undefined
      }
      disabled={disabled}
      className="pointer-coarse:min-w-11"
      reason={subagent ? SPAWNED : undefined}
      hint={routed && !subagent ? `Latest turn ran on ${routed}` : undefined}
      lock={!!subagent}
      below={
        !subagent && (
          <ModelSettings
            settings={settings}
            contextSizes={!!session.capabilities.context_size}
            busy={busy}
            onEffort={(e) => onSettings({ effort: e })}
            onContextSize={(size) => onSettings({ context_size: size })}
          />
        )
      }
      onChange={(model) => onSettings({ model })}
    />
  );
}

/** A value, not a control: a settled Thread's model, effort and context size cannot change. */
export function ModelValue({
  settings: { selection, modelLabel },
  contextSizes,
}: Readonly<{ settings: NextSettings; contextSizes: boolean }>) {
  const { model, effort, context_size: size } = selection;
  const words = [
    `Model: ${spokenModel(modelLabel, effort)}.`,
    ...(contextSizes ? [`${sizeWords(size)}.`] : []),
    'This thread is read-only.',
  ];
  return (
    <Tip openOnClick label={words.join(' ')}>
      <Button
        size="sm"
        variant="subtle"
        tone="neutral"
        aria-label={words.join(' ')}
        className="min-w-8 shrink-99 cursor-default"
      >
        <ModelIcon model={model} fallback={NO_ICON} />
        <span className="truncate">{modelLabel}</span>{' '}
        {effort && <span className="shrink-0">{effortLabel(effort)}</span>}
      </Button>
    </Tip>
  );
}
