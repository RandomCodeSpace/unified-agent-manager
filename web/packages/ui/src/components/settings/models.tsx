// Models: what the menus offer, by provider, with the prices, and the providers of the owner.
import { List, ListItem, PlusIcon, SettingGroup, Code } from '@nodaic/ui';
import { useState } from 'react';
import type { Model, Settings } from '../../api';
import { customProviders, withProvider, type CustomProvider } from '../../lib/customModels';
import { byModelName, unlistedModel } from '../../lib/models';
import { counted } from '../../lib/worktrees';
import { Skeleton, useApp } from '../common';
import { ModelIcon } from '../ModelIcon';
import { Button } from '../ui/button';
import { SearchInput } from '../ui/input';
import { Switch } from '../ui/switch';
import { CatalogError, ClosedLine, Fault, Page, RowAnswer, Said, type Catalog, type RowQuestion } from './parts';
import { OtherPrices, PriceButton, PriceForm, unpriced, usePrices, type Prices } from './prices';
import { PRICES } from './names';
import { ProviderForm, draftOf, useProviderDraft } from './provider-form';
import { useRows } from './save';

interface ModelGroup {
  key: string;
  label: string;
  /** Whose hidden models and prices they are. */
  owner: string;
  models: Model[];
  offered: Model[];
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

export function ModelsPage() {
  const { settings, meta, metaError } = useApp();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useProviderDraft();
  const [asked, setAsked] = useState<string | null>(null);
  const prices = usePrices();
  const { save } = useRows();
  const custom = settings.custom_models ?? [];
  const groups = modelGroups(meta, settings);
  const find = query.trim().toLowerCase();
  const fits = (m: { name: string; id: string }) => `${m.name} ${m.id}`.toLowerCase().includes(find);
  const listed = (owner: string, id: string) =>
    groups.some((g) => g.owner === owner && g.models.some((m) => m.id === id));
  const others = prices.catalog?.models.filter((m) => !listed(m.provider, m.model)) ?? [];
  const priced = prices.catalog && !others.some(unpriced);
  const shown = groups.filter((g) => !find || g.models.some(fits));
  const form = draft && <ProviderForm models={custom} draft={draft} setDraft={setDraft} />;
  const removal = (p: CustomProvider): RowQuestion => ({
    title: `${counted(p.models.length, 'model leaves', 'models leave')} the menus:`,
    text: (
      <>
        <ul>
          {p.models.map((m) => (
            <li key={m.model_id}>
              <Code plain>{m.model_id}</Code>
            </li>
          ))}
        </ul>
        <p>
          Threads that use {p.models.length === 1 ? 'it' : 'one'} keep it until you change their model.
          {!p.api_key_env && p.key_present && ' The saved key is lost too.'}
        </p>
      </>
    ),
    actions: (
      <Button
        variant="destructive"
        onClick={() => {
          setAsked(null);
          void save(`provider ${p.name}`, { custom_models: withProvider(custom, p.name, p, []) }, true);
        }}
      >
        Remove {p.name}
      </Button>
    ),
    onCancel: () => setAsked(null),
  });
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
            detail={`${g.models.filter((m) => !settings.hidden_models?.[g.owner]?.includes(m.id)).length} of ${g.models.length} in the menus`}
            info="A hidden model cannot be used by subagents either."
            aside={
              <span data-setting={priced ? PRICES : undefined} tabIndex={-1} className="text-caption text-muted">
                USD for 1M tokens
              </span>
            }
          >
            <ModelList group={g} prices={prices} fits={fits} finds={!!find} />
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
            question={asked === p.name ? removal(p) : null}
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
                    <Code plain>{p.api_key_env}</Code> is not set where the service starts. Set it there and restart
                    UAM, or enter the key here.
                  </>
                ) : (
                  (p.key_error ?? 'Its models do not answer without it.')
                )}
              </Fault>
            )}
            <ModelList group={g} prices={prices} fits={fits} finds={!!find} provider={p} />
          </SettingGroup>
        );
      })}
    </Page>
  );
}

const ROLE = { decision: 'Decision only', 'chat-decision': 'Chat and decision' } as const;

function ModelList({
  group: { label, owner, models, offered },
  prices,
  fits,
  finds,
  provider,
}: Readonly<{
  group: ModelGroup;
  prices: Prices;
  fits: (m: { name: string; id: string }) => boolean;
  /** Find a model has text. */
  finds: boolean;
  provider?: CustomProvider;
}>) {
  const { settings } = useApp();
  const { save, answerOf } = useRows();
  const hidden = settings.hidden_models?.[owner] ?? [];
  const hide = (id: string, ids: string[]) =>
    save(`model ${id}`, { hidden_models: { ...settings.hidden_models, [owner]: ids } });
  // Those that are out of the menus stand in a closed line. One that a press hides or shows stays at its place until the
  // page opens again.
  const [away] = useState(hidden);
  const fit = models.filter(fits).sort(byModelName);
  const rest = fit.filter((m) => away.includes(m.id));
  const [open, setOpen] = useState(false);
  const roleOf = (id: string) => provider?.models.find((m) => `${provider.name}/${m.model_id}` === id)?.role;
  const decisions = provider?.models.filter((m) => m.role === 'decision') ?? [];
  const rows = (m: Model) => {
    const on = !hidden.includes(m.id);
    const isOffered = offered.some((v) => v.id === m.id);
    const role = roleOf(m.id);
    return [
      <ListItem
        key={m.id}
        mark={<ModelIcon model={m.id} />}
        title={m.name}
        answer={answerOf(`model ${m.id}`)}
        actions={
          <>
            <PriceButton prices={prices} provider={owner} id={m.id} name={m.name} />
            {!isOffered && !on ? (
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
            )}
          </>
        }
      >
        {[!isOffered && 'Not offered now', role && ROLE[role]].filter(Boolean).join(', ') || undefined}
      </ListItem>,
      <PriceForm key={`${m.id} price`} prices={prices} provider={owner} id={m.id} name={m.name} />,
    ];
  };
  return (
    <>
      <List split dense aria-label={`${label} models`}>
        {fit.filter((m) => !rest.includes(m)).flatMap(rows)}
        {decisions
          .filter((m) => fits({ name: m.display_name || m.model_id, id: m.model_id }))
          .map((m) => (
            <ListItem
              key={m.model_id}
              mark={<ModelIcon model={m.model_id} />}
              title={m.display_name || m.model_id}
              actions={<span className="text-caption text-muted">{ROLE.decision}</span>}
            />
          ))}
      </List>
      {rest.length > 0 && (
        <ClosedLine
          title="Not in the menus"
          holds={counted(rest.length, 'model')}
          // What Find a model finds is never behind a closed line.
          open={open || finds}
          onOpenChange={setOpen}
        >
          <List split dense aria-label={`${label} models that are not in the menus`}>
            {rest.flatMap(rows)}
          </List>
        </ClosedLine>
      )}
    </>
  );
}
