import { Card, ConfirmDialog, Disclosure } from '@nodaic/ui';
import { useState, type SetStateAction, type SubmitEvent } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type CustomModel } from '../../api';
import {
  customEfforts,
  customProviders,
  matchingIds,
  withProvider,
  type CustomProvider,
  type DecisionRole,
} from '../../lib/customModels';
import { effortLabel } from '../../lib/models';
import { byCodeUnit } from '../../lib/order';
import { Note, useApp } from '../common';
import { Field, SectionAction, useInlineForm } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { useConfirm } from '../ui/confirm';
import { Input, SearchInput } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import { Tip } from '../ui/tooltip';
import { PendingSection, Section, type SettingsSave } from './parts';

/** The provider being added or edited; `original` is its saved name, none for a new one. */
interface ProviderDraft {
  original?: string;
  name: string;
  base_url: string;
  api_key_env: string;
  api_key: string;
  key_source: 'direct' | 'env';
  wire_api?: CustomModel['wire_api'];
  /** The IDs offered in the checklist: loaded from the endpoint, saved, or typed in. */
  ids: string[];
  selected: string[];
  vision: string[];
  efforts: Map<string, string[]>;
  roles: Map<string, DecisionRole>;
  query: string;
  manual: string;
}

const newProvider: ProviderDraft = {
  name: '',
  base_url: '',
  api_key_env: '',
  api_key: '',
  key_source: 'direct',
  ids: [],
  selected: [],
  vision: [],
  efforts: new Map(),
  roles: new Map(),
  query: '',
  manual: '',
};

/** What Remove is about to take away: one of a provider's models, or the provider with all of them. */
interface Removal {
  provider: CustomProvider;
  model?: string;
}

function removalTitle(pending: Removal | null): string {
  if (!pending) return 'Remove?';
  return pending.model
    ? `Remove ${pending.provider.name}/${pending.model}?`
    : `Remove provider ${pending.provider.name}?`;
}

function removalDescription(pending: Removal | null): string | undefined {
  if (!pending) return undefined;
  if (pending.model) return 'It leaves the model menus. Threads already using it keep it until their model is changed.';
  const count = pending.provider.models.length;
  const leave = count === 1 ? 'Its one model leaves' : `Its ${count} models leave`;
  return `${leave} the model menus. Threads already using one keep it until their model is changed.`;
}

/**
 * Custom (BYOM) models, by provider: an endpoint whose models are chosen
 * from what it lists (the service loads the list) or typed in. Direct keys are write-only;
 * the edit form can keep a saved key without receiving its value.
 */
function CustomModels({
  models,
  disabled,
  onSave,
}: Readonly<{ models: CustomModel[]; disabled: boolean; onSave: (next: CustomModel[]) => Promise<boolean> }>) {
  const api = useApi();
  const [draft, updateDraft] = useState<ProviderDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const providers = customProviders(models);
  const [test, setTest] = useState<{ id: string; pending?: boolean; error?: string }>();
  function setDraft(next: SetStateAction<ProviderDraft | null>) {
    setTest(undefined);
    updateDraft(next);
  }
  const busy = disabled || loading || !!test?.pending;
  async function testDecision(d: ProviderDraft, id: string) {
    setTest({ id, pending: true });
    try {
      await api.testDecisionModel({ ...connection(d), model_id: id, system_one: d.roles.get(id)?.system_one });
      setTest({ id });
    } catch (error) {
      setTest({ id, error: describeError(error) });
    }
  }
  // Removing a provider or one of its models is confirmed first (DESIGN.md Confirmations).
  const removal = useConfirm<Removal>();
  const replacement = useConfirm<{ next: CustomModel[]; removed: string[] }>();
  const pending = removal.target;
  function remove() {
    const r = removal.target;
    if (!r) return;
    removal.close();
    void onSave(
      withProvider(
        models,
        r.provider.name,
        r.provider,
        r.model ? r.provider.models.filter((o) => o.model_id !== r.model).map((o) => o.model_id) : [],
      ),
    );
  }

  function edit(p?: CustomProvider) {
    setLoadError(null);
    setDraft(
      p
        ? {
            ...newProvider,
            original: p.name,
            name: p.name,
            base_url: p.base_url,
            api_key_env: p.api_key_env,
            key_source: p.api_key_env ? 'env' : 'direct',
            wire_api: p.wire_api,
            ids: p.models.map((m) => m.model_id),
            selected: p.models.map((m) => m.model_id),
            roles: new Map(
              p.models.flatMap((m) =>
                m.role ? [[m.model_id, { role: m.role, system_one: !!m.system_one }] as const] : [],
              ),
            ),
            vision: p.models.filter((m) => m.vision).map((m) => m.model_id),
            efforts: new Map(p.models.map((m) => [m.model_id, m.efforts ?? []])),
          }
        : newProvider,
    );
  }
  function connection(d: ProviderDraft) {
    return {
      name: d.name.trim(),
      base_url: d.base_url.trim(),
      wire_api: d.wire_api,
      api_key_env: d.key_source === 'env' ? d.api_key_env.trim() : '',
      ...(d.key_source === 'direct' && d.api_key.trim() ? { api_key: d.api_key.trim() } : {}),
    };
  }
  function keepsKey(d: ProviderDraft) {
    return models.some(
      (m) =>
        m.name === d.name.trim() &&
        m.base_url === d.base_url.trim() &&
        m.wire_api === d.wire_api &&
        !m.api_key_env &&
        m.key_present,
    );
  }
  async function load(d: ProviderDraft) {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.discoverModels(connection(d));
      setDraft((cur) => cur && { ...cur, ids: [...new Set([...res.models, ...cur.selected])].sort(byCodeUnit) });
      if (res.truncated) setLoadError(`Showing the first ${res.models.length} models the endpoint lists.`);
    } catch (e) {
      setLoadError(`Could not load the models: ${describeError(e)}`);
    } finally {
      setLoading(false);
    }
  }
  async function save(e: SubmitEvent, d: ProviderDraft) {
    e.preventDefault();
    const provider = connection(d);
    const next = withProvider(models, d.original, provider, d.selected, d.vision, d.roles, d.efforts);
    const removed = models
      .filter((model) => !next.some((entry) => entry.name === model.name && entry.model_id === model.model_id))
      .map((model) => `${model.name}/${model.model_id}`);
    if (removed.length) replacement.ask({ next, removed });
    else if (await onSave(next)) setDraft(null);
  }
  const formRef = useInlineForm<HTMLFormElement>(() => {
    if (!busy) setDraft(null);
  }, !!draft);
  const field = (
    d: ProviderDraft,
    key: 'name' | 'base_url' | 'api_key_env',
    label: string,
    placeholder: string,
    hint?: string,
  ) => (
    <Field id={`custom-${key}`} label={label}>
      <Input
        id={`custom-${key}`}
        spellCheck={false}
        autoComplete="off"
        required
        placeholder={placeholder}
        disabled={busy}
        value={d[key]}
        onChange={(e) => setDraft({ ...d, [key]: e.target.value })}
      />
      {hint && <Note>{hint}</Note>}
    </Field>
  );

  return (
    <div className="flex flex-col gap-4">
      {!draft && (
        <SectionAction>
          <Button size="sm" variant="secondary" data-section-add="" disabled={disabled} onClick={() => edit()}>
            Add provider
          </Button>
        </SectionAction>
      )}
      {providers.map((p) => (
        <section key={p.name} aria-label={`${p.name} models`}>
          <Card className="flex flex-col">
            <div className="flex min-h-8 items-center gap-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-ui font-medium text-ink">{p.name}</span>
                <span className="min-w-0 break-all text-meta text-muted">{p.base_url}</span>
                <Note tone={p.key_present ? 'muted' : 'warn'} className="[overflow-wrap:anywhere]">
                  {p.api_key_env
                    ? p.key_present
                      ? `Key from ${p.api_key_env}`
                      : `${p.api_key_env} is not set in the service's environment`
                    : p.key_present
                      ? 'API key saved'
                      : (p.key_error ?? 'API key missing')}
                </Note>
              </div>
              <Button size="sm" disabled={busy || !!draft} onClick={() => edit(p)}>
                Edit
              </Button>
              <Button
                size="sm"
                flush="end"
                disabled={busy}
                aria-label={`Remove provider ${p.name}`}
                onClick={() => removal.ask({ provider: p })}
              >
                Remove
              </Button>
            </div>
            <div className="-mb-1.5 flex flex-col">
              {p.models.map((m) => (
                <div key={m.model_id} className="flex min-h-8 items-center gap-2 pl-3 pointer-coarse:min-h-11">
                  <span className="min-w-0 flex-1 truncate text-ui text-ink" title={`${p.name}/${m.model_id}`}>
                    {m.display_name || m.model_id}
                    {m.display_name && m.display_name !== m.model_id && (
                      <span className="ml-2 text-meta text-muted">{m.model_id}</span>
                    )}
                  </span>
                  {m.role && (
                    <span className="text-caption text-muted">
                      {m.role === 'decision' ? 'Decision only' : 'Chat and decision'}
                    </span>
                  )}
                  <Button
                    size="sm"
                    flush="end"
                    disabled={busy}
                    aria-label={`Remove ${p.name}/${m.model_id}`}
                    onClick={() => removal.ask({ provider: p, model: m.model_id })}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          </Card>
        </section>
      ))}
      <ConfirmDialog
        {...removal.props}
        title={removalTitle(pending)}
        description={removalDescription(pending)}
        confirmLabel={pending?.model ? 'Remove model' : 'Remove provider'}
        variant="danger"
        onConfirm={remove}
      />
      <ConfirmDialog
        {...replacement.props}
        title="Remove models from this provider?"
        description={
          <>
            Saving these changes removes the following model IDs from the selection menus. Threads already using them
            keep their current model.
            <span className="mt-2 block">
              {replacement.target?.removed.map((id) => (
                <span key={id} className="block break-all font-mono text-meta">
                  {id}
                </span>
              ))}
            </span>
          </>
        }
        confirmLabel="Save and remove models"
        variant="danger"
        onConfirm={async () => {
          const next = replacement.target?.next;
          if (next && (await onSave(next))) setDraft(null);
        }}
      />
      {draft && (
        <Card>
          <form
            ref={formRef}
            aria-label={draft.original ? `Edit provider ${draft.original}` : 'Add a provider'}
            className="flex flex-col gap-3"
            onSubmit={(e) => void save(e, draft)}
          >
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              {field(draft, 'name', 'Provider name', 'my-provider')}
              {field(draft, 'base_url', 'Base URL', 'https://api.example.com/v1')}
            </div>
            <Field id="custom-wire" label="Chat API">
              <Select
                id="custom-wire"
                value={draft.wire_api ?? 'completions'}
                disabled={busy}
                items={[
                  { value: 'completions', label: 'Chat Completions' },
                  { value: 'responses', label: 'Responses' },
                ]}
                onValueChange={(value) =>
                  setDraft({ ...draft, wire_api: value === 'responses' ? 'responses' : undefined })
                }
              />
            </Field>
            <Segmented
              aria-label="API key source"
              className="self-start"
              value={draft.key_source}
              disabled={busy}
              items={[
                { value: 'direct', label: 'API key' },
                { value: 'env', label: 'Environment variable' },
              ]}
              onValueChange={(value) => {
                setDraft({ ...draft, key_source: value as ProviderDraft['key_source'], api_key: '' });
                setLoadError(null);
              }}
            />
            {draft.key_source === 'env' ? (
              field(
                draft,
                'api_key_env',
                'API key variable',
                'UAM_BYOM_MY_PROVIDER',
                'Export this variable where the service starts, then restart the service.',
              )
            ) : (
              <Field id="custom-api-key" label="API key">
                <Input
                  id="custom-api-key"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={busy}
                  required={!keepsKey(draft)}
                  value={draft.api_key}
                  placeholder={keepsKey(draft) ? 'Leave blank to keep the saved key' : 'Enter API key'}
                  onChange={(e) => setDraft({ ...draft, api_key: e.target.value })}
                />
                <Note>
                  {keepsKey(draft)
                    ? 'Leave blank to keep the saved key, or enter a new key to replace it.'
                    : 'Saved privately on the server. The key is never shown again.'}
                </Note>
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                loading={loading}
                disabled={
                  busy ||
                  !draft.base_url.trim() ||
                  (draft.key_source === 'env' ? !draft.api_key_env.trim() : !draft.api_key.trim() && !keepsKey(draft))
                }
                onClick={() => void load(draft)}
              >
                Load models
              </Button>
              <SearchInput
                label="Search models"
                className="w-48"
                placeholder="Search"
                disabled={busy || !draft.ids.length}
                value={draft.query}
                onChange={(e) => setDraft({ ...draft, query: e.target.value })}
              />
              <Button
                size="sm"
                disabled={busy || !draft.ids.length}
                onClick={() =>
                  setDraft({
                    ...draft,
                    selected: [...new Set([...draft.selected, ...matchingIds(draft.ids, draft.query)])],
                  })
                }
              >
                Select all
              </Button>
              <Button
                size="sm"
                disabled={busy || !draft.selected.length}
                onClick={() =>
                  setDraft({
                    ...draft,
                    selected: draft.selected.filter((id) => !matchingIds(draft.ids, draft.query).includes(id)),
                  })
                }
              >
                None
              </Button>
              <span className="text-caption text-muted tabular-nums">{draft.selected.length} selected</span>
            </div>
            {loadError && (
              <Note tone="warn" role="alert">
                {loadError}
              </Note>
            )}
            {draft.ids.length > 0 && (
              <fieldset
                aria-label="Models to offer"
                className="flex max-h-64 flex-col overflow-y-auto overflow-x-hidden"
              >
                {matchingIds(draft.ids, draft.query).map((id) => (
                  <div key={id} className="flex flex-wrap items-center gap-2 py-1 text-ui text-ink">
                    <Checkbox
                      className="min-w-0 flex-1 basis-44"
                      disabled={busy}
                      checked={draft.selected.includes(id)}
                      onCheckedChange={(checked) =>
                        setDraft({
                          ...draft,
                          selected: checked ? [...draft.selected, id] : draft.selected.filter((s) => s !== id),
                        })
                      }
                    >
                      <span className="break-all">{id}</span>
                    </Checkbox>
                    {draft.selected.includes(id) && (
                      <Select
                        aria-label={`Role for ${id}`}
                        className="w-40"
                        disabled={busy}
                        items={[
                          { value: 'chat', label: 'Chat' },
                          { value: 'chat-decision', label: 'Chat and decision' },
                          { value: 'decision', label: 'Decision only' },
                        ]}
                        value={draft.roles.get(id)?.role ?? 'chat'}
                        onValueChange={(value) => {
                          const roles = new Map(draft.roles);
                          if (value === 'decision' || value === 'chat-decision') {
                            roles.set(id, { role: value, system_one: roles.get(id)?.system_one ?? true });
                          } else roles.delete(id);
                          setDraft({ ...draft, roles });
                        }}
                      />
                    )}
                    {draft.roles.get(id)?.role !== 'decision' && (
                      <Tip label="Only for models that support image input">
                        <Checkbox
                          className="shrink-0"
                          aria-label={`Enable vision for ${id}`}
                          disabled={busy || !draft.selected.includes(id)}
                          checked={draft.vision.includes(id)}
                          onCheckedChange={(checked) =>
                            setDraft({
                              ...draft,
                              vision: checked ? [...draft.vision, id] : draft.vision.filter((s) => s !== id),
                            })
                          }
                        >
                          Vision
                        </Checkbox>
                      </Tip>
                    )}
                    {draft.selected.includes(id) && draft.roles.get(id)?.role !== 'decision' && (
                      <Disclosure
                        className="w-full"
                        summary={
                          <span className="font-normal">
                            Reasoning effort<span className="sr-only"> for {id}</span>
                          </span>
                        }
                      >
                        <fieldset aria-label={`Reasoning effort for ${id}`} className="flex flex-wrap gap-x-3">
                          <legend className="text-caption">
                            Choose the levels this model accepts. Default stays available.
                          </legend>
                          {customEfforts(draft.wire_api).map((level) => (
                            <Checkbox
                              key={level}
                              disabled={busy}
                              checked={draft.efforts.get(id)?.includes(level) ?? false}
                              onCheckedChange={(checked) => {
                                const efforts = new Map(draft.efforts);
                                const current = efforts.get(id) ?? [];
                                efforts.set(id, checked ? [...current, level] : current.filter((v) => v !== level));
                                setDraft({ ...draft, efforts });
                              }}
                            >
                              {effortLabel(level)}
                            </Checkbox>
                          ))}
                        </fieldset>
                      </Disclosure>
                    )}
                    {draft.selected.includes(id) && draft.roles.has(id) && (
                      <div className="flex w-full flex-wrap items-center gap-2 pl-6">
                        <span className="text-muted">Decision API</span>
                        <Select
                          aria-label={`Decision API for ${id}`}
                          className="min-w-0 flex-1"
                          disabled={busy}
                          items={[
                            {
                              value: 'systemone',
                              label: 'System One · /systemone',
                              description: 'Picks one of the given answers',
                            },
                            {
                              value: 'chat',
                              label:
                                draft.wire_api === 'responses'
                                  ? 'Responses · /responses'
                                  : 'Chat Completions · /chat/completions',
                              description: 'Answers in text, which UAM reads',
                            },
                          ]}
                          value={draft.roles.get(id)?.system_one ? 'systemone' : 'chat'}
                          onValueChange={(value) => {
                            const role = draft.roles.get(id);
                            if (role)
                              setDraft({
                                ...draft,
                                roles: new Map(draft.roles).set(id, { ...role, system_one: value === 'systemone' }),
                              });
                          }}
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          loading={test?.id === id && test.pending}
                          aria-label={`Test decision for ${id}`}
                          onClick={() => void testDecision(draft, id)}
                        >
                          Test
                        </Button>
                      </div>
                    )}
                    {test?.id === id && !test.pending && (
                      <Note
                        className="w-full"
                        role={test.error ? 'alert' : 'status'}
                        tone={test.error ? 'error' : 'muted'}
                      >
                        {test.error ?? 'Decision test passed.'}
                      </Note>
                    )}
                  </div>
                ))}
              </fieldset>
            )}
            {draft.selected.some((id) => draft.roles.has(id)) && (
              <Note>
                Load models or save this provider before testing. Test sends one sample decision and may use credits.
                Choose the active decision model in Background AI.
              </Note>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <Field id="custom-manual" label="Add a model ID the endpoint does not list">
                <Input
                  id="custom-manual"
                  className="w-64"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                  value={draft.manual}
                  onChange={(e) => setDraft({ ...draft, manual: e.target.value })}
                />
              </Field>
              <Button
                size="lg"
                disabled={busy || !draft.manual.trim()}
                onClick={() => {
                  const id = draft.manual.trim();
                  setDraft({
                    ...draft,
                    manual: '',
                    ids: [...new Set([...draft.ids, id])].sort(byCodeUnit),
                    selected: [...new Set([...draft.selected, id])],
                  });
                }}
              >
                Add ID
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" size="lg" disabled={busy}>
                Save provider
              </Button>
              <Button size="lg" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </Button>
              {providers.some((p) => p.name !== draft.original) && (
                <Note tone="warn">Save or cancel this form to edit another provider.</Note>
              )}
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}

export function ProvidersPage({ saving, saveList }: Readonly<Pick<SettingsSave, 'saving' | 'saveList'>>) {
  const { settings, meta, metaError, loaded, refreshMeta } = useApp();
  const catalogPending = !meta && !metaError;
  return loaded ? (
    <Section
      id="providers"
      title="Custom providers"
      help="Use OpenAI-compatible endpoints for chat. A decision goes to System One, an API that picks one of the given answers, or to the chat API. Enter an API key here, or use a UAM_BYOM_<NAME> environment variable from the service."
    >
      {catalogPending && <Note role="status">Loading provider accounts…</Note>}
      {metaError && (
        <Note tone="error" role="alert">
          Could not load provider accounts: {metaError}{' '}
          <Button size="sm" onClick={refreshMeta}>
            Retry
          </Button>
        </Note>
      )}
      <CustomModels
        models={settings.custom_models ?? []}
        disabled={saving}
        onSave={(custom_models) => saveList({ custom_models }, 'the custom models')}
      />
    </Section>
  ) : (
    <PendingSection id="providers" title="Custom providers" label="Loading settings…" />
  );
}
