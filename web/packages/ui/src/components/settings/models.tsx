import { Heading as NdHeading } from '@nodaic/ui';
import type { Model, Settings } from '../../api';
import { MODEL_PRICE_UNIT, modelCostLine } from '../../lib/cost';
import { customProviders, type CustomProvider } from '../../lib/customModels';
import { byModelName, unlistedModel } from '../../lib/models';
import { Note, useApp } from '../common';
import { TokenPricing } from '../TokenPricing';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { CatalogError, PendingSection, Section, type AddSetting, type Catalog, type SettingsSave } from './parts';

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
          .map((id) => unlistedModel(id)),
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
            return (
              copilotModels.find((offered) => offered.id === id) ?? unlistedModel(id, m.display_name || m.model_id)
            );
          }),
      })),
  ];
  return groups;
}

export function searchModels(add: AddSetting) {
  add(
    'models',
    'token-prices-title',
    'Token costs',
    'prices pricing usd dollars show all models model input output cache read write',
  );
}

export function ModelsPage({
  saving,
  save,
  onScreen,
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { onScreen: boolean }>) {
  const { settings, meta, metaError, loaded } = useApp();
  const catalogPending = !meta && !metaError;
  const groups = modelGroups(meta, settings);
  return (
    <>
      {!loaded || catalogPending ? (
        <PendingSection id="models" title="Models" label="" />
      ) : (
        <Section
          id="models"
          title="Models"
          help="Hidden models leave the selection menus, and agents cannot use them for subagents. Threads already using one keep it. New models appear automatically."
        >
          <CatalogError />
          {meta && groups.length === 0 && <Note>No models are available.</Note>}
          {groups.map((p) => {
            const hidden = settings.hidden_models?.[p.owner] ?? [];
            return (
              <div key={p.key} role="group" aria-label={`${p.label} models`} className="flex flex-col gap-1">
                <NdHeading level={3} size="s" className="mb-1 flex flex-wrap items-baseline gap-x-2">
                  {p.label}
                  {p.custom && <span className="text-meta font-normal text-muted">Custom provider</span>}
                  {p.usage && <span className="text-meta font-normal text-muted">Prices in {MODEL_PRICE_UNIT}</span>}
                </NdHeading>
                {p.custom?.key_present === false && (
                  <Note tone="warn">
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
