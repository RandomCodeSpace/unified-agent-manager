import { type Model, type ProviderInfo, type Settings } from '../../api';
import { MODEL_PRICE_UNIT, modelCostLine } from '../../lib/cost';
import { customProviders, type CustomProvider } from '../../lib/customModels';
import { byModelName } from '../../lib/models';
import { Note, useApp } from '../common';
import { Field } from '../TaskDefaults';
import { TokenPricing } from '../TokenPricing';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import { Switch } from '../ui/switch';
import { PendingSection, Section, type AddSetting, type Catalog, type SettingsSave } from './parts';

function DecisionSelect({
  providers,
  settings,
  disabled,
  onChange,
}: Readonly<{ providers: ProviderInfo[]; settings: Settings; disabled: boolean; onChange: (value: string) => void }>) {
  const active = settings.decision_model ?? '';
  const first = providers.find((p) => p.available && p.capabilities.decision_model);
  const items = [
    { value: '', label: first ? `Account default · ${first.capabilities.decision_model}` : 'Account default' },
    ...providers.flatMap((p) =>
      (p.capabilities.decision_models ?? []).map((m) => ({
        value: `${p.name}/${m.id}`,
        label: `${p.display_name} · ${m.name}`,
        disabled: !p.available,
      })),
    ),
    ...(settings.custom_models ?? [])
      .filter((m) => m.role)
      .map((m) => ({
        value: `custom:${m.name}/${m.model_id}`,
        label: `${m.name} · ${m.display_name || m.model_id}`,
        disabled: m.key_present === false,
      })),
  ];
  if (!items.some((item) => item.value === active))
    items.push({ value: active, label: `${active} (unavailable)`, disabled: true });
  const unavailable = providers.find((p) => p.capabilities.decision_unavailable)?.capabilities.decision_unavailable;
  return (
    <Field
      id="decision-model"
      label="Decision model"
      hint="Icon suggestions send the project name only when no local icon is found. CI failure classification and settle checks send CI details or thread excerpts."
    >
      <Select
        id="decision-model"
        aria-label="Decision model"
        items={items}
        value={active}
        disabled={disabled}
        onValueChange={onChange}
      />
      {!first && !active && unavailable && (
        <Note tone="warn">
          Decision API unavailable: {unavailable}. CI failure classification and settle checks need a decision model.
          Project icons use a local choice.
        </Note>
      )}
    </Field>
  );
}

/** The page's groups of models. Custom providers own their display groups, but Copilot still owns their selection IDs and visibility settings. */
export function modelGroups(meta: Catalog, settings: Settings) {
  const configured = customProviders(settings.custom_models ?? []);
  const customIds = new Set(configured.flatMap((p) => p.models.map((m) => `${p.name}/${m.model_id}`)));
  const copilotModels = meta?.providers.find((p) => p.name === 'copilot')?.models ?? [];
  const groups: {
    key: string;
    label: string;
    owner: string;
    models: Model[];
    offered: Model[];
    usage: boolean;
    custom?: CustomProvider;
  }[] = [
    ...(meta?.providers ?? []).map((p) => ({
      key: p.name,
      label: p.display_name,
      owner: p.name,
      offered: p.models,
      usage: !!p.capabilities.usage,
      models: [
        ...p.models,
        ...(settings.hidden_models?.[p.name] ?? [])
          .filter((id) => !p.models.some((m) => m.id === id))
          .map((id) => ({ id, name: id })),
      ].filter((m) => p.name !== 'copilot' || !customIds.has(m.id)),
    })),
    ...configured
      .filter((p) => p.models.some((m) => m.role !== 'decision'))
      .map((p) => ({
        key: `custom:${p.name}`,
        label: p.name,
        owner: 'copilot',
        offered: copilotModels,
        usage: false,
        custom: p,
        models: p.models
          .filter((m) => m.role !== 'decision')
          .map((m) => {
            const id = `${p.name}/${m.model_id}`;
            return copilotModels.find((offered) => offered.id === id) ?? { id, name: m.display_name || m.model_id };
          }),
      })),
  ];
  return groups;
}

export function searchModels(add: AddSetting) {
  add('models', 'token-prices-title', 'Token costs', 'prices pricing usd dollars cache input output');
}

export function ModelsPage({
  saving,
  save,
  onScreen,
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { onScreen: boolean }>) {
  const { settings, meta, metaError, loaded, refreshMeta } = useApp();
  const catalogPending = !meta && !metaError;
  return (
    <>
      {!loaded || catalogPending ? (
        <PendingSection id="models" title="Models" label="" />
      ) : (
        <Section
          id="models"
          title="Models"
          help="Hidden models leave the selection menus. Threads already using one keep it. New models appear automatically."
        >
          {metaError && (
            <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">Could not load the model catalog: {metaError}</span>
              <Button size="sm" variant="secondary" onClick={refreshMeta}>
                Retry
              </Button>
            </Note>
          )}
          <DecisionSelect
            providers={meta?.providers ?? []}
            settings={settings}
            disabled={saving}
            onChange={(decision_model) => void save({ decision_model })}
          />
          {modelGroups(meta, settings).map((p) => {
            const hidden = settings.hidden_models?.[p.owner] ?? [];
            return (
              <div key={p.key} role="group" aria-label={`${p.label} models`} className="flex flex-col gap-1">
                <h3 className="mb-1 flex flex-wrap items-baseline gap-x-2 text-ui font-medium">
                  {p.label}
                  {p.custom && <span className="text-meta font-normal text-muted">Custom provider</span>}
                  {p.usage && <span className="text-meta font-normal text-muted">Prices in {MODEL_PRICE_UNIT}</span>}
                </h3>
                {p.custom?.key_present === false && (
                  <Note tone="error">
                    {p.custom.api_key_env
                      ? `${p.custom.api_key_env} is not set in the service's environment.`
                      : p.custom.key_error
                        ? `${p.custom.key_error}.`
                        : 'The API key is missing.'}{' '}
                    Check it in Custom providers.
                  </Note>
                )}
                <div className="grid grid-cols-1 gap-x-6 lg:grid-cols-2 xl:grid-cols-3">
                  {[...p.models].sort(byModelName).map((m) => {
                    const shown = !hidden.includes(m.id);
                    const offered = p.offered.some((v) => v.id === m.id);
                    // A hidden ID the catalog no longer lists has no display name: its ID is the name, said once.
                    const idLine = m.name === m.id ? '' : m.id;
                    return (
                      <div key={m.id} className="flex min-h-12 items-center gap-3 py-2">
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="text-ui font-medium text-ink">{m.name}</span>
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-meta text-muted">
                            <span id={`model-${p.key}-${m.id}-offer`} className="min-w-0 break-all">
                              {[idLine, !offered && (idLine ? 'not offered now' : 'Not offered now')]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                            {p.usage && <span className="tabular-nums">{modelCostLine(m, false)}</span>}
                          </div>
                        </div>
                        {/* A model the catalog does not offer has nothing to show or hide: its switch is off-limits until it returns, the line above saying why. A stale hidden entry stays removable. */}
                        {!offered && !shown && (
                          <Button
                            size="sm"
                            disabled={saving}
                            aria-label={`Remove ${m.name} from hidden models`}
                            onClick={() =>
                              void save({
                                hidden_models: {
                                  ...settings.hidden_models,
                                  [p.owner]: hidden.filter((id) => id !== m.id),
                                },
                              })
                            }
                          >
                            Remove
                          </Button>
                        )}
                        <Switch
                          aria-label={`Show ${m.name}`}
                          aria-describedby={offered ? undefined : `model-${p.key}-${m.id}-offer`}
                          checked={shown}
                          disabled={saving || !offered}
                          onCheckedChange={(value) =>
                            void save({
                              hidden_models: {
                                ...settings.hidden_models,
                                [p.owner]: value ? hidden.filter((id) => id !== m.id) : [...hidden, m.id],
                              },
                            })
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </Section>
      )}
      {loaded && onScreen && (
        <Section
          id="token-prices"
          title="Token costs"
          help="Usage estimates use these current base rates for every period, not provider bills or Copilot credits."
        >
          <TokenPricing />
        </Section>
      )}
    </>
  );
}
