import {
  ChoiceMenu,
  type ChoiceMenuGroup,
  type ChoiceMenuOption,
  type ChoiceMenuSetting,
  type ChoiceMenuValues,
} from '@nodaic/ui';
import { Star } from 'lucide-react';
import { useState, type ReactNode, type RefObject } from 'react';
import { providerLabel, type Model, type SessionDetail, type TaskSettings } from '../../api';
import { effortLabel } from '../../lib/composer';
import { estimateTurnCost, formatCount, formatCredits } from '../../lib/cost';
import { effortStops, modelChoices } from '../../lib/models';
import { sessionGrants } from '../../lib/transcript';
import { ModelIcon } from '../ModelIcon';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { ModelButton } from './ModelButton';
import { PRICE_UNIT, costNotes, hasPrice, priceWords } from './modelPrices';
import { permissionFace } from './permissionFace';
import { COMPOSER_FORM, contextReason, sizeLabel, type ComposerTask } from './shared';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';
import { usePermissionSettings } from './usePermissionSettings';

const FUSION = 'auto';
const NO_GROUPS: ChoiceMenuGroup[] = [];

// Session grants bypass Safe and Assisted; in Allow all they allow nothing more, so they are not listed.
export const grantsOf = ({ session, newTask, subagent }: ComposerTask, { mode }: NextSettings) =>
  newTask || subagent || mode === 'yolo' ? [] : sessionGrants(session.interactions, session.grants_cleared_at);

/** How hard a model works and how much it reads: what of the two it has a choice in. */
function valuesOf(
  model: Model | undefined,
  shown: TaskSettings,
  onSettings: SettingsChoices['onSettings'],
  /** The provider takes a context size. */
  contextSizes: boolean,
): ChoiceMenuValues[] {
  const sets: ChoiceMenuValues[] = [];
  const own = model?.default_effort;
  const stops = effortStops(model);
  // An effort that the model lost can still be taken back.
  const lost = shown.model === model?.id && !!shown.effort && !stops.some((s) => s.effort === shown.effort);
  if (stops.length || lost)
    sets.push({
      label: 'Effort',
      value: shown.effort === own ? '' : shown.effort,
      onValueChange: (effort: string) => onSettings({ effort }),
      options: [
        ...(own && stops.some((s) => s.effort === own) ? [] : [{ value: '', label: 'Default' }]),
        ...stops.map(({ effort, reason }) => ({
          value: effort === own ? '' : effort,
          label: effortLabel(effort),
          hint: effort === own ? 'Default' : undefined,
          disabled: !!reason,
          reason,
        })),
        ...(lost
          ? [{ value: shown.effort, label: effortLabel(shown.effort), disabled: true, reason: 'Not offered now' }]
          : []),
      ],
    });
  const sizes = contextReason(model, contextSizes) ? [] : (model?.context_sizes ?? []);
  if (sizes.length)
    sets.push({
      label: 'Context',
      value: shown.context_size,
      onValueChange: (size: string) => onSettings({ context_size: size }),
      options: [
        ...(sizes.some((s) => s.id === 'default') ? [] : [{ value: 'default', label: 'Default' }]),
        ...sizes.map(({ id, tokens }) => ({
          value: id,
          label: formatCount(tokens),
          hint: id === 'default' ? 'Default' : id === 'long_context' ? 'May cost more' : sizeLabel(id),
        })),
      ],
    });
  return sets;
}

/**
 * Who works on the next message, how hard, and what it may do, in one menu: the models with their prices, beside them
 * the effort and the context size of the chosen one, and at its foot the permissions and Autopilot. It stays open, so
 * that all of it is set in one visit, and it stands beside the message field and not on the words in it.
 */
export function ModelMenu({
  task,
  settings,
  choices,
  execution,
  busy,
  openAtStart = false,
  onOpened,
  onClosed,
  finalFocus,
}: Readonly<{
  task: ComposerTask;
  settings: NextSettings;
  choices: SettingsChoices;
  execution: ExecutionControl;
  busy: boolean;
  /** Another menu opened it: its own button comes with it. */
  openAtStart?: boolean;
  onOpened?: () => void;
  onClosed?: () => void;
  /** What takes the focus at its end, where its button goes away. */
  finalFocus?: RefObject<HTMLElement | null>;
}>) {
  const { session, newTask } = task;
  const { shown } = settings;
  const [open, setOpen] = useState(openAtStart);
  const grants = grantsOf(task, settings);
  const foot = usePermissionSettings({ task, settings, choices, execution, busy, grants, close: () => setOpen(false) });
  const face = permissionFace(task, { ...settings, mode: shown.mode }, grants.length);
  return (
    <ModelPicker
      id="composer-model"
      shown={shown}
      session={session}
      catalog={settings.catalog}
      hidden={settings.catalog.length - settings.models.length}
      face={face}
      modeUnknown={settings.modeUnknown}
      modelLabel={settings.modelLabel}
      why={settings.routed && `Latest turn ran on ${settings.routed}`}
      foot={foot}
      onSettings={choices.onSettings}
      side={newTask ? 'bottom' : 'top'}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Reading the commands can start the conversation.
        execution.onOpenChange(next && face.executionChoice);
      }}
      onOpened={onOpened}
      onClosed={onClosed}
      finalFocus={finalFocus}
    />
  );
}

/** Threads and routines share the catalog, prices, search, model button and permission controls.
 * Only a thread can choose an effort or a context size. */
export function ModelPicker({
  id,
  shown,
  catalog,
  hidden,
  face,
  modeUnknown,
  modelLabel,
  why,
  session,
  foot,
  onSettings,
  side,
  open,
  onOpenChange,
  onOpened,
  onClosed,
  finalFocus,
}: Readonly<{
  id: string;
  shown: TaskSettings;
  catalog: Model[];
  hidden: number;
  face: ReturnType<typeof permissionFace>;
  modeUnknown?: boolean;
  modelLabel: string;
  why?: ReactNode;
  session?: SessionDetail;
  foot: ChoiceMenuSetting[];
  onSettings: SettingsChoices['onSettings'];
  side: 'top' | 'bottom';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpened?: () => void;
  onClosed?: () => void;
  finalFocus?: RefObject<HTMLElement | null>;
}>) {
  const { meta, settings: appSettings, openModels } = useApp();
  const [asked, setAsked] = useState(open);
  const formNow = () => (session ? document.getElementById(COMPOSER_FORM) : null);
  const [form, setForm] = useState(() => (open ? formNow() : null));
  const values = (m: Model | undefined) =>
    session ? valuesOf(m, shown, onSettings, !!session.capabilities.context_size) : [];
  const { provider } = shown;
  const selectedModel = catalog.find((m) => m.id === shown.model);

  // The model new Threads start on (Settings, New threads) is the favourite: it leads the list with a star. No new setting.
  const favorite = appSettings.task_defaults?.provider === provider ? appSettings.task_defaults.model : '';
  // What a model costs, where the provider reports usage. A custom provider bills on its own, as in Settings, Models.
  const customOf = (m: Model) => appSettings.custom_models?.find((c) => `${c.name}/${c.model_id}` === m.id)?.name;
  const billed = (m: Model) => (!session || !!session.capabilities.usage) && !customOf(m);

  function option(m: Model, note?: string): ChoiceMenuOption {
    const { id, name } = m;
    const recent = session?.model === FUSION ? catalog.find((one) => one.id === session.last_model) : undefined;
    const estimate = session && billed(m) ? estimateTurnCost(m, session.context, shown.context_size) : null;
    const facts = [
      note === 'Hidden in Settings' ? 'You hid this model in Settings.' : note && `${note}.`,
      id === FUSION && 'Fusion chooses the model for each step.',
      id === favorite && 'New threads start with it.',
      ...(billed(m) ? costNotes(m, id === shown.model ? shown.effort : '', recent).map((text) => `${text}.`) : []),
      estimate !== null && `Estimate: ≈ ${formatCredits(estimate)} AI credits for the input of one model request.`,
      session && !values(m).length && 'This model has one effort and one context size.',
    ].filter(Boolean);
    return {
      value: id,
      label: name,
      icon: <ModelIcon model={id} fallback={<span aria-hidden="true" className="size-4" />} className="size-4" />,
      mark: id === favorite && <Star aria-hidden="true" className="size-3 fill-current" />,
      hint: billed(m) && (hasPrice(m) || id === FUSION) ? priceWords(m) : undefined,
      note: facts.join(' '),
    };
  }

  function groups(): ChoiceMenuGroup[] {
    const listed = modelChoices(catalog, appSettings.hidden_models?.[provider], shown.model).sort(
      (a, b) => Number(b.model.id === favorite) - Number(a.model.id === favorite),
    );
    // The provider's own models, then those of each custom provider.
    const names = new Set(['', ...listed.map(({ model }) => customOf(model) ?? '')]);
    return [...names].flatMap((custom) => {
      const of = listed.filter(({ model }) => (customOf(model) ?? '') === custom);
      if (!of.length) return [];
      return {
        label: custom || providerLabel(meta, provider),
        hint: of.some(({ model }) => billed(model) && hasPrice(model)) ? PRICE_UNIT : undefined,
        options: of.map(({ model, note }) => option(model, note)),
      };
    });
  }

  return (
    <ChoiceMenu
      label="Model and permissions"
      searchLabel="Search models"
      trigger={
        <ModelButton
          id={id}
          model={shown.model}
          name={selectedModel?.name ?? modelLabel}
          effort={shown.effort || (session && selectedModel?.default_effort) || ''}
          mode={modeUnknown ? 'unknown' : shown.mode}
          face={face}
          why={why}
        />
      }
      groups={asked ? groups() : NO_GROUPS}
      value={shown.model}
      onValueChange={(model) => onSettings({ model })}
      values={(id) => values(catalog.find((m) => m.id === id))}
      foot={
        !!hidden &&
        openModels && (
          <>
            {`${hidden} hidden ${hidden === 1 ? 'model' : 'models'}`}{' '}
            <Button
              variant="link"
              onClick={() => {
                onOpenChange(false);
                openModels();
              }}
            >
              Manage
            </Button>
          </>
        )
      }
      settings={asked ? foot : undefined}
      anchor={form}
      side={side}
      open={open}
      onClosed={onClosed}
      finalFocus={finalFocus}
      onOpenChange={(next) => {
        if (next) {
          setAsked(true);
          setForm(formNow());
          onOpened?.();
        }
        onOpenChange(next);
      }}
    />
  );
}
