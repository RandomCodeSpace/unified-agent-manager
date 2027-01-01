// The form of a provider with its own models: an endpoint, whose models are chosen from its list or typed in.
import { CheckboxGroup, Code, Field, Fieldset, InlineForm, Question, Separator } from '@nodaic/ui';
import { Fragment, useCallback, useState, type SubmitEvent } from 'react';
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
import { Note } from '../common';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input, SearchInput } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import { RowAnswer, ClosedLine } from './parts';
import { useKept, useRows } from './save';

/** The provider that is added or edited; `original` is its saved name, none for a new one. */
export interface ProviderDraft {
  original?: string;
  name: string;
  base_url: string;
  api_key_env: string;
  key_source: 'direct' | 'env';
  wire_api?: CustomModel['wire_api'];
  /** The IDs in the list: from the endpoint, saved, or typed in. */
  ids: string[];
  selected: string[];
  vision: string[];
  efforts: Map<string, string[]>;
  roles: Map<string, DecisionRole>;
  query: string;
  manual: string;
}

export const useProviderDraft = () => useKept<ProviderDraft | null>('provider', null);

export const draftOf = (p?: CustomProvider): ProviderDraft => ({
  original: p?.name,
  name: p?.name ?? '',
  base_url: p?.base_url ?? '',
  api_key_env: p?.api_key_env ?? '',
  key_source: p?.api_key_env ? 'env' : 'direct',
  wire_api: p?.wire_api,
  ids: p?.models.map((m) => m.model_id) ?? [],
  selected: p?.models.map((m) => m.model_id) ?? [],
  vision: p?.models.filter((m) => m.vision).map((m) => m.model_id) ?? [],
  efforts: new Map(p?.models.map((m) => [m.model_id, m.efforts ?? []])),
  roles: new Map(
    p?.models.flatMap((m) => (m.role ? [[m.model_id, { role: m.role, system_one: !!m.system_one }] as const] : [])),
  ),
  query: '',
  manual: '',
});

/** What a person wrote or chose. A saved variable that gives way to a key is no loss. */
const wordsOf = (d: ProviderDraft, env: string) =>
  JSON.stringify([
    d.name,
    d.base_url,
    d.api_key_env || env,
    d.wire_api,
    d.selected,
    d.vision,
    [...d.efforts],
    [...d.roles],
    d.manual,
  ]);

type Change = (next: Partial<ProviderDraft>) => void;
/** The test of a model as Decision model. */
type Test = { id: string; pending?: boolean; error?: string };

const ID = 'provider';

export function ProviderForm({
  models,
  draft: d,
  setDraft,
}: Readonly<{
  models: CustomModel[];
  draft: ProviderDraft;
  setDraft: ReturnType<typeof useProviderDraft>[1];
}>) {
  const api = useApi();
  const { save, waits } = useRows();
  /** Not kept with the rest: another page forgets it. */
  const [key, setKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [test, setTest] = useState<Test>();
  /** The models that a save takes away, asked about in the foot. */
  const [losing, setLosing] = useState<string[] | null>(null);
  const busy = waits(ID) || loading || !!test?.pending;
  const change = useCallback(
    (next: Partial<ProviderDraft>) => {
      setTest(undefined);
      setLosing(null);
      setDraft((now) => now && { ...now, ...next });
    },
    [setDraft],
  );
  const env = d.key_source === 'env';
  const connection = {
    name: d.name.trim(),
    base_url: d.base_url.trim(),
    wire_api: d.wire_api,
    api_key_env: env ? d.api_key_env.trim() : '',
    ...(!env && key.trim() ? { api_key: key.trim() } : {}),
  };
  const same = (m: CustomModel) =>
    m.name === connection.name && m.base_url === connection.base_url && m.wire_api === d.wire_api;
  const keepsKey = models.some((m) => same(m) && !m.api_key_env && m.key_present);
  const envMissing = env && models.some((m) => m.api_key_env === connection.api_key_env && m.key_present === false);
  const canLoad = !!connection.base_url && (env ? !!connection.api_key_env : !!key.trim() || keepsKey);

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.discoverModels(connection);
      setDraft((now) => now && { ...now, ids: [...new Set([...res.models, ...now.selected])].sort(byCodeUnit) });
      if (res.truncated) setLoadError(`These are the first ${res.models.length} models of the endpoint.`);
    } catch (e) {
      setLoadError(`Could not load the models: ${describeError(e)}`);
    } finally {
      setLoading(false);
    }
  }
  async function testDecision(id: string) {
    setTest({ id, pending: true });
    try {
      await api.testDecisionModel({ ...connection, model_id: id, system_one: d.roles.get(id)?.system_one });
      setTest({ id });
    } catch (e) {
      setTest({ id, error: describeError(e) });
    }
  }
  const next = () => withProvider(models, d.original, connection, d.selected, d.vision, d.roles, d.efforts);
  const saved = draftOf(customProviders(models).find((p) => p.name === d.original));
  const written = !!key || wordsOf(d, saved.api_key_env) !== wordsOf(saved, saved.api_key_env);
  const send = () => void save(ID, { custom_models: next() }, true).then((ok) => ok && setDraft(null));
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    const stay = new Set(next().map((m) => `${m.name}/${m.model_id}`));
    const gone = models.map((m) => `${m.name}/${m.model_id}`).filter((id) => !stay.has(id));
    if (gone.length) setLosing(gone);
    else send();
  }
  const text = (field: 'name' | 'base_url' | 'api_key_env', placeholder: string, code = false) => (
    <Input
      code={code}
      spellCheck={false}
      autoComplete="off"
      autoCapitalize="none"
      required
      placeholder={placeholder}
      readOnly={busy}
      value={d[field]}
      onChange={(e) => change({ [field]: e.target.value })}
    />
  );
  return (
    <InlineForm
      aria-label={d.original ? `Edit ${d.original}` : 'Add a provider'}
      onCancel={() => !busy && !written && setDraft(null)}
      onSubmit={submit}
      actions={
        <Question
          open={!!losing}
          title={`${losing?.join(', ')} ${losing?.length === 1 ? 'leaves' : 'leave'} the menus. Threads that use ${losing?.length === 1 ? 'it' : 'them'} keep it until you change their model.`}
          onCancel={() => setLosing(null)}
          actions={
            <Button
              variant="destructive"
              onClick={() => {
                setLosing(null);
                send();
              }}
            >
              Save and remove {losing?.length === 1 ? 'the model' : `${losing?.length} models`}
            </Button>
          }
        >
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={waits(ID)} disabled={busy}>
              Save provider
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </Question>
      }
    >
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-3 @md:grid-cols-2 @3xl:grid-cols-3">
          <Field label="Provider name">{text('name', 'my-provider')}</Field>
          <Field label="Base URL">{text('base_url', 'https://api.example.com/v1')}</Field>
          <Field label="Chat API">
            <Select
              wide
              value={d.wire_api ?? 'completions'}
              disabled={busy}
              items={[
                { value: 'completions', label: 'Chat Completions' },
                { value: 'responses', label: 'Responses' },
              ]}
              onValueChange={(value) => change({ wire_api: value === 'responses' ? 'responses' : undefined })}
            />
          </Field>
          <Field label="Key from">
            <Segmented
              value={d.key_source}
              disabled={busy}
              items={[
                { value: 'direct', label: 'API key' },
                { value: 'env', label: 'Environment variable' },
              ]}
              onValueChange={(value) => {
                setKey('');
                setLoadError(null);
                change({ key_source: value as ProviderDraft['key_source'] });
              }}
            />
          </Field>
          {env ? (
            <Field
              label="Name of the variable"
              className="@3xl:col-span-2"
              error={envMissing ? 'It is not set where the service starts. Set it there, then restart UAM.' : undefined}
              info="Set it where the service starts, then restart UAM."
            >
              {text('api_key_env', 'UAM_BYOM_MY_PROVIDER', true)}
            </Field>
          ) : (
            <Field
              label="API key"
              className="@3xl:col-span-2"
              info="UAM keeps it on the server and never shows it again."
              // Only while there is something to lose, or something that stays.
              hint={
                key ? 'Another page forgets it before you save.' : keepsKey ? 'Empty keeps the saved key.' : undefined
              }
            >
              <Input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                readOnly={busy}
                required={!keepsKey}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </Field>
          )}
        </div>
      </div>
      <Models
        draft={d}
        change={change}
        busy={busy}
        load={{ run: () => void load(), can: canLoad, on: loading, error: loadError }}
        test={test}
        onTest={(id) => void testDecision(id)}
      />
      <RowAnswer id={ID} />
    </InlineForm>
  );
}

/** The models of the endpoint: loaded from it or typed in, and chosen. */
function Models({
  draft: d,
  change,
  busy,
  load,
  test,
  onTest,
}: Readonly<{
  draft: ProviderDraft;
  change: Change;
  busy: boolean;
  load: { run: () => void; can: boolean; on: boolean; error: string | null };
  test?: Test;
  onTest: (id: string) => void;
}>) {
  const matches = matchingIds(d.ids, d.query);
  function addId() {
    const id = d.manual.trim();
    if (!id) return;
    change({
      manual: '',
      ids: [...new Set([...d.ids, id])].sort(byCodeUnit),
      selected: [...new Set([...d.selected, id])],
    });
  }
  return (
    <Fieldset
      legend="Models"
      info="Load the models or save this provider before you test a Decision model. Choose the active Decision model in Background AI."
      disabled={busy}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" loading={load.on} disabled={!load.can} onClick={load.run}>
          Load models
        </Button>
        {d.ids.length > 0 && (
          <>
            <SearchInput
              label="Search models"
              className="w-48"
              placeholder="Search"
              value={d.query}
              onChange={(e) => change({ query: e.target.value })}
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => change({ selected: [...new Set([...d.selected, ...matches])] })}
            >
              Select all
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!d.selected.length}
              onClick={() => change({ selected: d.selected.filter((id) => !matches.includes(id)) })}
            >
              None
            </Button>
          </>
        )}
        <span className="text-caption text-muted tabular-nums">{d.selected.length} chosen</span>
      </div>
      {load.error && (
        <Note tone="warn" role="alert">
          {load.error}
        </Note>
      )}
      {matches.length > 0 && (
        <div role="group" aria-label="Models to offer" className="max-h-80 overflow-x-hidden overflow-y-auto">
          {matches.map((id) => (
            <Fragment key={id}>
              <Separator />
              <ModelChoice
                id={id}
                draft={d}
                change={change}
                test={test?.id === id ? test : undefined}
                onTest={() => onTest(id)}
              />
            </Fragment>
          ))}
        </div>
      )}
      {d.selected.some((id) => d.roles.has(id)) && <Note>A test sends one sample decision and may use credits.</Note>}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="An ID that the endpoint does not list">
          <Input
            code
            className="w-64"
            spellCheck={false}
            autoComplete="off"
            value={d.manual}
            onChange={(e) => change({ manual: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              addId();
            }}
          />
        </Field>
        <Button variant="secondary" disabled={!d.manual.trim()} onClick={addId}>
          Add an ID
        </Button>
      </div>
    </Fieldset>
  );
}

/** One model of the endpoint: if it is offered, and what it can do. */
function ModelChoice({
  id,
  draft: d,
  change,
  test,
  onTest,
}: Readonly<{
  id: string;
  draft: ProviderDraft;
  change: Change;
  test?: Test;
  onTest: () => void;
}>) {
  const chosen = d.selected.includes(id);
  const role = d.roles.get(id);
  const toggled = (list: string[], on: boolean) => (on ? [...list, id] : list.filter((one) => one !== id));
  const efforts = d.efforts.get(id) ?? [];
  const chats = role?.role !== 'decision';
  return (
    <div className="py-1.5">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
        <Checkbox
          className="min-w-0 flex-1 basis-56"
          checked={chosen}
          onCheckedChange={(on) => change({ selected: toggled(d.selected, on) })}
        >
          <Code plain>{id}</Code>
        </Checkbox>
        {chosen && chats && (
          <Checkbox
            aria-label={`Enable vision for ${id}`}
            title="Only for models that take pictures"
            checked={d.vision.includes(id)}
            onCheckedChange={(on) => change({ vision: toggled(d.vision, on) })}
          >
            Vision
          </Checkbox>
        )}
        {chosen && (
          <Select
            aria-label={`Role for ${id}`}
            className="w-44"
            items={[
              { value: 'chat', label: 'Chat' },
              { value: 'chat-decision', label: 'Chat and decision' },
              { value: 'decision', label: 'Decision only' },
            ]}
            value={role?.role ?? 'chat'}
            onValueChange={(value) => {
              const roles = new Map(d.roles);
              if (value === 'decision' || value === 'chat-decision')
                roles.set(id, { role: value, system_one: role?.system_one ?? true });
              else roles.delete(id);
              change({ roles });
            }}
          />
        )}
      </div>
      {chosen && chats && (
        <ClosedLine
          className="pl-6"
          title={`Reasoning effort of ${id}`}
          holds={efforts.length ? efforts.map(effortLabel).join(', ') : 'Default'}
        >
          <CheckboxGroup
            columns
            label="The levels that this model accepts. Default is always there."
            options={customEfforts(d.wire_api).map((level) => ({ value: level, label: effortLabel(level) }))}
            value={efforts}
            onValueChange={(levels) => change({ efforts: new Map(d.efforts).set(id, levels) })}
          />
        </ClosedLine>
      )}
      {chosen && role && (
        <div className="flex flex-wrap items-center gap-2 pt-1 pl-6">
          <span className="text-caption text-muted">Decision API</span>
          <Select
            aria-label={`Decision API for ${id}`}
            className="w-72 max-w-full"
            items={[
              { value: 'systemone', label: 'System One, /systemone', description: 'Picks one of the given answers' },
              {
                value: 'chat',
                label: d.wire_api === 'responses' ? 'Responses, /responses' : 'Chat Completions, /chat/completions',
                description: 'Answers in text, which UAM reads',
              },
            ]}
            value={role.system_one ? 'systemone' : 'chat'}
            onValueChange={(value) =>
              change({ roles: new Map(d.roles).set(id, { ...role, system_one: value === 'systemone' }) })
            }
          />
          <Button
            size="sm"
            variant="secondary"
            loading={test?.pending}
            aria-label={`Test decision for ${id}`}
            onClick={onTest}
          >
            Test
          </Button>
          {test && !test.pending && (
            <Note role={test.error ? 'alert' : 'status'} tone={test.error ? 'error' : 'muted'}>
              {test.error ?? 'The decision test passed.'}
            </Note>
          )}
        </div>
      )}
    </div>
  );
}
