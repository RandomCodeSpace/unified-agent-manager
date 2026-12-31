// Models: what the menus offer, by provider, with the prices, and the providers of the owner.
import { List, ListCell, ListItem, PlusIcon, SettingGroup } from '@nodaic/ui';
import { useState } from 'react';
import type { CustomModel, Model, Settings } from '../../api';
import { customProviders, withProvider, type CustomProvider } from '../../lib/customModels';
import { byModelName, unlistedModel } from '../../lib/models';
import { counted } from '../../lib/worktrees';
import { Skeleton, useApp } from '../common';
import { ModelIcon } from '../ModelIcon';
import { Button } from '../ui/button';
import { SearchInput } from '../ui/input';
import { Switch } from '../ui/switch';
import {
  CatalogError,
  Fault,
  GroupQuestion,
  Mono,
  Page,
  RowAnswer,
  Said,
  type AddSetting,
  type Catalog,
} from './parts';
import { OtherPrices, PriceButton, PriceForm, usePrices, type Prices, PRICES } from './prices';
import { ProviderForm, draftOf, useProviderDraft } from './provider-form';
import { useRows } from './save';

/** For a finger, the price of a narrow list stands beside the switch: above it, the areas of the two would be one on the other. */
const PRICE_CELL =
  'pointer-coarse:@max-[40rem]/nd-list:col-[2/3] pointer-coarse:@max-[40rem]/nd-list:row-auto pointer-coarse:@max-[40rem]/nd-list:-ms-[11px] pointer-coarse:@max-[40rem]/nd-list:justify-self-start';

interface ModelGroup {
  key: string;
  label: string;
  /** Whose hidden models and prices they are. */
  owner: string;
  models: Model[];
  offered: Model[];
  /** Copilot says what it bills for them. */
  usage: boolean;
  custom?: CustomProvider;
}

/** The groups of the page. Copilot also serves the models of the owner's providers, which stand in groups of their own. */
export function modelGroups(meta: Catalog, settings: Settings): ModelGroup[] {
  const configured = customProviders(settings.custom_models ?? []);
  const customIds = new Set(configured.flatMap((p) => p.models.map((m) => `${p.name}/${m.model_id}`)));
  const copilotModels = meta?.providers.find((p) => p.name === 'copilot')?.models ?? [];
  return [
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
    ...configured.map((p) => ({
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
          return copilotModels.find((offered) => offered.id === id) ?? unlistedModel(id, m.display_name || m.model_id);
        }),
    })),
  ];
}

export function searchModels(add: AddSetting) {
  add('models', PRICES, 'Token costs', 'prices pricing usd dollars model input output cache read write litellm');
  add('models', 'providers', 'Add provider', 'custom byom endpoint openai compatible api key base url decision');
}

export function ModelsPage() {
  const { settings, meta, metaError } = useApp();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useProviderDraft();
  const [asked, setAsked] = useState<string | null>(null);
  const prices = usePrices();
  const custom = settings.custom_models ?? [];
  const groups = modelGroups(meta, settings);
  const find = query.trim().toLowerCase();
  const fits = (m: { name: string; id: string }) => `${m.name} ${m.id}`.toLowerCase().includes(find);
  const listed = (owner: string, id: string) =>
    groups.some((g) => g.owner === owner && g.models.some((m) => m.id === id));
  const others = prices.catalog?.models.filter((m) => !listed(m.provider, m.model)) ?? [];
  const priced = prices.catalog && others.every((m) => m.rates);
  const shown = groups.filter((g) => !find || g.models.some(fits));
  const form = draft && <ProviderForm models={custom} draft={draft} setDraft={setDraft} />;
  const add = (
    <Button
      size="sm"
      variant="secondary"
      data-setting="providers"
      disabled={!!draft}
      onClick={() => setDraft(draftOf())}
    >
      <PlusIcon />
      Add provider
    </Button>
  );
  return (
    <Page
      ready={!!meta || !!metaError}
      tools={
        <>
          <SearchInput
            className="w-52"
            label="Find a model"
            placeholder="Find a model"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {add}
        </>
      }
    >
      <CatalogError />
      {draft && !draft.original && <SettingGroup title="Add a provider">{form}</SettingGroup>}
      {meta && !groups.length && <Said>No models are available.</Said>}
      {find && !shown.length && <Said>No model matches “{query.trim()}”.</Said>}
      {shown
        .filter((g) => !g.custom)
        .map((g) => (
          <SettingGroup
            key={g.key}
            title={g.label}
            detail={`${g.models.filter((m) => !settings.hidden_models?.[g.owner]?.includes(m.id)).length} of ${g.models.length} in the menus. A hidden model cannot be used by subagents either.`}
            aside={
              <span data-setting={priced ? PRICES : undefined} tabIndex={-1} className="text-caption text-muted">
                USD for 1M tokens
              </span>
            }
          >
            <ModelList group={g} prices={prices} fits={fits} />
          </SettingGroup>
        ))}
      {!prices.catalog && !prices.error && <Skeleton label="Reading the prices…" rows={1} />}
      {!find && <OtherPrices prices={prices} others={others} />}
      {shown.map(({ custom: p, ...g }) => {
        if (!p) return null;
        if (draft?.original === p.name)
          return (
            <SettingGroup key={g.key} title={`Edit ${p.name}`}>
              {form}
            </SettingGroup>
          );
        return (
          <SettingGroup
            key={g.key}
            title={p.name}
            detail={`${p.base_url}${p.key_present ? (p.api_key_env ? `, key from ${p.api_key_env}` : ', key saved') : ''}`}
            aside={
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Edit ${p.name}`}
                  disabled={!!draft}
                  onClick={() => setDraft(draftOf(p))}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Remove ${p.name}`}
                  disabled={!!draft || !!asked}
                  onClick={() => setAsked(p.name)}
                >
                  Remove…
                </Button>
              </>
            }
          >
            {asked === p.name && <RemoveProvider models={custom} provider={p} onEnd={() => setAsked(null)} />}
            <RowAnswer id={`provider ${p.name}`} />
            {p.key_present === false && (
              <Fault
                tone="warning"
                title="The key is missing"
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!!draft}
                    onClick={() => setDraft({ ...draftOf(p), key_source: 'direct', api_key_env: '' })}
                  >
                    Enter the key
                  </Button>
                }
              >
                {p.api_key_env ? (
                  <>
                    <Mono>{p.api_key_env}</Mono> is not set where the service starts. Set it there and restart UAM, or
                    enter the key here.
                  </>
                ) : (
                  (p.key_error ?? 'Its models do not answer without it.')
                )}
              </Fault>
            )}
            <ModelList group={g} prices={prices} fits={fits} provider={p} />
          </SettingGroup>
        );
      })}
    </Page>
  );
}

const ROLE = { decision: 'Decision only', 'chat-decision': 'Chat and decision' } as const;

function ModelList({
  group: { label, owner, models, offered, usage },
  prices,
  fits,
  provider,
}: Readonly<{
  group: ModelGroup;
  prices: Prices;
  fits: (m: { name: string; id: string }) => boolean;
  provider?: CustomProvider;
}>) {
  const { settings } = useApp();
  const { save } = useRows();
  const hidden = settings.hidden_models?.[owner] ?? [];
  const hide = (id: string, ids: string[]) =>
    save(`model ${id}`, { hidden_models: { ...settings.hidden_models, [owner]: ids } });
  const roleOf = (id: string) => provider?.models.find((m) => `${provider.name}/${m.model_id}` === id)?.role;
  const decisions = provider?.models.filter((m) => m.role === 'decision') ?? [];
  return (
    <List columns dense aria-label={`${label} models`}>
      {[...models]
        .filter(fits)
        .sort(byModelName)
        .flatMap((m) => {
          const on = !hidden.includes(m.id);
          const isOffered = offered.some((v) => v.id === m.id);
          const role = roleOf(m.id);
          const billed = usage ? m : undefined;
          return [
            <ListItem
              key={m.id}
              mark={<ModelIcon model={m.id} />}
              title={m.name}
              cells={
                <>
                  {/* A hidden model that the catalog lists no more has its ID as its name. */}
                  <ListCell width="xl">{m.name !== m.id && <Mono>{m.id}</Mono>}</ListCell>
                  <ListCell numeric width="l" className={PRICE_CELL}>
                    <PriceButton prices={prices} provider={owner} id={m.id} name={m.name} model={billed} />
                  </ListCell>
                </>
              }
              actions={
                !isOffered && !on ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Remove ${m.name} from hidden models`}
                    onClick={() =>
                      void hide(
                        m.id,
                        hidden.filter((id) => id !== m.id),
                      )
                    }
                  >
                    Remove
                  </Button>
                ) : (
                  <Switch
                    aria-label={`Show ${m.name}`}
                    checked={on}
                    disabled={!isOffered}
                    onCheckedChange={(next) =>
                      void hide(m.id, next ? hidden.filter((id) => id !== m.id) : [...hidden, m.id])
                    }
                  />
                )
              }
            >
              {[!isOffered && 'Not offered now', role && ROLE[role]].filter(Boolean).join(', ')}
              <RowAnswer id={`model ${m.id}`} />
            </ListItem>,
            <PriceForm key={`${m.id} price`} prices={prices} provider={owner} id={m.id} name={m.name} model={billed} />,
          ];
        })}
      {decisions
        .filter((m) => fits({ name: m.display_name || m.model_id, id: m.model_id }))
        .map((m) => (
          <ListItem
            key={m.model_id}
            mark={<ModelIcon model={m.model_id} />}
            title={m.display_name || m.model_id}
            cells={
              <>
                <ListCell width="xl">
                  <Mono>{`${m.name}/${m.model_id}`}</Mono>
                </ListCell>
                <ListCell width="l">{ROLE.decision}</ListCell>
              </>
            }
          />
        ))}
    </List>
  );
}

function RemoveProvider({
  models,
  provider: p,
  onEnd,
}: Readonly<{ models: CustomModel[]; provider: CustomProvider; onEnd: () => void }>) {
  const { save } = useRows();
  const one = p.models.length === 1;
  return (
    <GroupQuestion
      name={p.name}
      title={`${counted(p.models.length, 'model leaves', 'models leave')} the menus:`}
      text={
        <>
          <ul>
            {p.models.map((m) => (
              <li key={m.model_id}>
                <Mono>{m.model_id}</Mono>
              </li>
            ))}
          </ul>
          <p>
            Threads that use {one ? 'it' : 'one'} keep it until you change their model.
            {!p.api_key_env && p.key_present && ' The saved key is lost too.'}
          </p>
        </>
      }
      actions={
        <Button
          variant="destructive"
          onClick={() => {
            onEnd();
            void save(`provider ${p.name}`, { custom_models: withProvider(models, p.name, p, []) }, true);
          }}
        >
          Remove {p.name}
        </Button>
      }
      onCancel={onEnd}
    />
  );
}
