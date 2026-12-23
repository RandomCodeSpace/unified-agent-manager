import { useApi } from '../ApiContext';
import {
  ChevronLeft,
  ChevronRight,
  DatabaseBackup,
  FileStack,
  FolderOpen,
  ListChecks,
  LogOut,
  MessagesSquare,
  Repeat2,
  SquareTerminal,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
  type SetStateAction,
} from 'react';
import {
  DEFAULT_BRANCH_PREFIX,
  DEFAULT_COMPACT_THRESHOLD,
  describeError,
  modelCatalog,
  resolveTaskDefaults,
  type CustomModel,
  type Model,
  type ProviderInfo,
  type SendDefault,
  type Settings,
  type SettingsPatch,
} from '../api';
import { ArchivedTasks } from './ArchivedTasks';
import { BackgroundAI } from './BackgroundAI';
import { BACKUPS_SUBTITLE, BackupsSettings } from './BackupsSettings';
import { CopilotAccount } from './CopilotAccount';
import { CopilotCli } from './CopilotCli';
import { GitLabSettings } from './GitLabSettings';
import { GitSettings } from './GitSettings';
import { OutputStyleSettings } from './OutputStyles';
import { restartOffered, UamService } from './UamService';
import { SddSettings } from './SddSettings';
import {
  BAR_BOX,
  Note,
  Skeleton,
  Spinner,
  Summary,
  VIEW_BAR,
  useApp,
  useMedia,
  useScrolled,
  ScrollSentinel,
} from './common';
import {
  SETTINGS_PAGES,
  SettingsRail,
  pageMatches,
  pagePath,
  settingSearch,
  type PageAttention,
  type SettingsPage,
  type SettingsScope,
} from './SettingsNav';
import { cn } from '../lib/cn';
import { specToolAvailable } from '../lib/spec';
import { byCodeUnit } from '../lib/order';

import {
  Field,
  FieldHelpProvider,
  ROW_GRID,
  Row,
  SectionAction,
  SectionActionSlot,
  TaskDefaultsFields,
  choiceLabel,
  contextItems,
  modeItems,
  useInlineForm,
} from './TaskDefaults';
import {
  customEfforts,
  customProviders,
  matchingIds,
  withProvider,
  type CustomProvider,
  type DecisionRole,
} from '../lib/customModels';
import { MODEL_PRICE_UNIT, modelCostLine } from '../lib/cost';
import { TokenPricing } from './TokenPricing';
import { SessionStatsSettings } from './SessionStatsSettings';
import { BranchPrefixField, WorktreesSettings } from './WorktreesSettings';
import { diskLowText, percentFree, sizeText } from '../lib/worktrees';
import { purposeLabel, resumeText } from '../lib/utility';
import { byModelName, cheapestLabel, effortLabel, modelChoices, UTILITY_NONE } from '../lib/models';
import { MOTION_NOTICE, loadMotion, markMotionNoticed, motionNoticeDue, saveMotion, type Motion } from '../lib/motion';
import { loadTheme, saveTheme, type Theme } from '../lib/theme';
import { disableNotifications, enableNotifications, loadNotifyMode, notifySupport } from '../lib/notify';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Select } from './ui/select';
import { Switch } from './ui/switch';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Chip } from './ui/chip';
import { Collapse, usePresence } from './ui/collapse';
import { Input } from './ui/input';
import { Segmented } from './ui/segmented';
import { HelpTip, Tip } from './ui/tooltip';
import { uamText } from './ui/uam';

const FolderPicker = lazy(() => import('./FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** Minimum Settings pane width for the rail beside the page (keeps >= 512px for cards beside the 256px rail). */
const WIDE_PX = 768;
const WIDE = `(min-width: ${WIDE_PX}px)`;
// Fit short choices to their labels. On a phone, let longer labels like “Match system” wrap within the track.
const SETTINGS_SEGMENTS =
  'h-auto min-h-7 w-fit max-w-full pointer-coarse:h-auto pointer-coarse:min-h-11 [&_[role=radio]]:px-1.5 [&_[role=radio]]:whitespace-normal';

/**
 * One titled group inside the Settings dialog.
 * A card that is one switch or one select takes it as `control`: the title labels it, in the rows' column system. Its
 * Add button reaches the header's right through `SectionAction`.
 */
function Section({
  id,
  title,
  subtitle,
  help,
  control,
  hidden = false,
  children,
}: Readonly<{
  id: string;
  title: string;
  subtitle?: string;
  help?: ReactNode;
  control?: ReactNode;
  hidden?: boolean;
  children?: ReactNode;
}>) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const heading = (
    <div className="flex min-w-0 flex-col gap-0.5">
      {/* A page's own title: a phone shows it in the sheet's head already (`data-page-title`, hidden there). */}
      <div
        data-page-title={(!control && SETTINGS_PAGES.some((p) => p.label === title)) || undefined}
        className={control ? 'flex min-h-8 items-center gap-1' : 'flex items-center gap-1'}
      >
        <h2
          id={`${id}-title`}
          tabIndex={id === 'token-prices' || id === 'trusted-domains' || id.startsWith('account-') ? -1 : undefined}
          className="text-display-sm text-ink"
        >
          {uamText(title)}
        </h2>
        {help && (
          <HelpTip label={title} id={`${id}-help`}>
            {help}
          </HelpTip>
        )}
      </div>
      {subtitle && <p className="text-caption text-muted">{subtitle}</p>}
    </div>
  );
  return (
    // Plain `flex`: `not-hidden:flex` never applied (the cards stayed display block and lost their gaps); preflight keeps `[hidden]` at display none.
    <section
      hidden={hidden}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 px-1 [&_button[role=combobox]]:w-fit [&_button[role=combobox]]:min-w-40 [&_button[role=combobox]]:max-w-80"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {control ? (
            <div className={ROW_GRID}>
              {heading}
              <div className="flex min-h-8 items-center">{control}</div>
            </div>
          ) : (
            heading
          )}
        </div>
        <div ref={setSlot} className="flex shrink-0 items-center gap-2 empty:hidden" />
      </div>
      <SectionActionSlot value={slot}>{children}</SectionActionSlot>
    </section>
  );
}

/** A section whose content is still on its way (the first snapshot, the catalogs): the card with its title over a skeleton. */
function PendingSection({
  id,
  title,
  label,
  hidden = false,
}: Readonly<{ id: string; title: string; label: string; hidden?: boolean }>) {
  return (
    <section hidden={hidden} aria-labelledby={`${id}-title`} aria-busy="true" className="flex flex-col gap-4 px-1">
      <h2 id={`${id}-title`} className="text-display-sm text-ink">
        {uamText(title)}
      </h2>
      <Skeleton label={label} rows={3} />
    </section>
  );
}

const UTILITY_HELP =
  "The model UAM uses to title new threads, suggest replies, name subagents and branches, write memory notes, convert diagrams and investigate failed GitLab pipelines. Utility calls use the lowest supported reasoning effort. Left as Cheapest, or when the chosen model can no longer be used, the cheapest model is asked; a thread's own model is asked only when no model is priced. None keeps provider titles without utility AI calls.";

/** The Utility model menu of one provider: Cheapest (the default), None, then its visible models with their prices. */
function UtilitySelect({
  provider: p,
  settings,
  saving,
  describedBy,
  onSave,
}: Readonly<{
  provider: ProviderInfo;
  settings: Settings;
  saving: boolean;
  describedBy: string;
  onSave: (patch: Partial<Settings>) => void;
}>) {
  const current = settings.title_model?.[p.name] ?? '';
  const choices = modelChoices(p.models, settings.hidden_models?.[p.name], current === UTILITY_NONE ? '' : current);
  const cost = (m: Model) => (p.capabilities.usage ? modelCostLine(m) : '');
  const cheapest = p.models.find((m) => m.id === p.cheapest_model);
  return (
    <Select
      id={`utility-model-${p.name}`}
      aria-label={`${p.display_name} utility model`}
      aria-describedby={describedBy}
      value={current}
      disabled={saving}
      className="sm:w-72"
      items={[
        { value: '', label: cheapestLabel(p), description: cheapest && cost(cheapest) },
        { value: UTILITY_NONE, label: 'None (no utility AI)' },
        ...choices.map(({ model, note }) => ({
          value: model.id,
          label: choiceLabel(model.name, note),
          description: cost(model),
          hidden: !!note,
        })),
      ]}
      onValueChange={(id) => onSave({ title_model: { ...settings.title_model, [p.name]: id } })}
    />
  );
}

/** The compaction thresholds Settings offers, in percent. */
const motionLabels: Record<Motion, string> = {
  minimal: 'Minimal',
  off: 'Off',
  on: 'Always on',
  system: 'Match system',
};
// Four segments share a phone's width, so Match system reads System there; its name stays Match system.
const motionItems = Object.entries(motionLabels).map(([value, label]) => ({
  value,
  label:
    value === 'system' ? (
      <>
        <span aria-hidden="true" className="sm:hidden">
          System
        </span>
        <span className="max-sm:sr-only">{label}</span>
      </>
    ) : (
      label
    ),
}));

const COMPACT_THRESHOLDS = [50, 55, 60, 65, 70, 75, 80, 85, 90];
/** How often finished Threads are checked for the settle suggestion, in minutes (store.SettleCheckMinutes). */
const SETTLE_CHECK_MINUTES = [5, 15, 30, 60];
const DEFAULT_SETTLE_CHECK_MINUTES = 15;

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
  const field = (d: ProviderDraft, key: 'name' | 'base_url' | 'api_key_env', label: string, placeholder: string) => (
    <Field id={`custom-${key}`} label={label}>
      <Input
        id={`custom-${key}`}
        className="text-ui"
        spellCheck={false}
        autoComplete="off"
        required
        placeholder={placeholder}
        disabled={busy}
        value={d[key]}
        onChange={(e) => setDraft({ ...d, [key]: e.target.value })}
      />
    </Field>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <h3 className="text-ui font-medium">Custom models</h3>
        <HelpTip label="Custom models">
          Use OpenAI-compatible endpoints for chat and System One or the chat API for decisions. Enter an API key here,
          or use a UAM_BYOM_&lt;NAME&gt; environment variable from the service.
        </HelpTip>
      </div>
      {!draft && (
        <SectionAction>
          <Button size="sm" variant="secondary" data-section-add="" disabled={disabled} onClick={() => edit()}>
            Add provider
          </Button>
        </SectionAction>
      )}
      {providers.map((p) => (
        <section
          key={p.name}
          aria-label={`${p.name} models`}
          className="flex flex-col rounded-md bg-tint-well px-3 py-2"
        >
          <div className="flex min-h-8 items-center gap-2">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-ui font-medium text-ink">{p.name}</span>
              <span className="min-w-0 break-all text-meta text-muted">{p.base_url}</span>
              <Note tone={p.key_present ? 'muted' : 'warn'}>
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
              variant="danger"
              disabled={busy}
              aria-label={`Remove provider ${p.name}`}
              onClick={() => removal.ask({ provider: p })}
            >
              Remove
            </Button>
          </div>
          {p.models.map((m) => (
            <div key={m.model_id} className="flex min-h-8 items-center gap-2 pl-3 pointer-coarse:min-h-11">
              <span className="min-w-0 flex-1 truncate text-ui text-ink" title={`${p.name}/${m.model_id}`}>
                {m.display_name || m.model_id}
                {m.display_name && m.display_name !== m.model_id && (
                  <span className="ml-2 text-meta text-muted">{m.model_id}</span>
                )}
              </span>
              {m.role && <Chip>{m.role === 'decision' ? 'Decision only' : 'Chat and decision'}</Chip>}
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                aria-label={`Remove ${p.name}/${m.model_id}`}
                onClick={() => removal.ask({ provider: p, model: m.model_id })}
              >
                Remove
              </Button>
            </div>
          ))}
        </section>
      ))}
      <AlertDialog
        {...removal.props}
        title={removalTitle(pending)}
        description={removalDescription(pending)}
        confirmLabel={pending?.model ? 'Remove model' : 'Remove provider'}
        onConfirm={remove}
      />
      <AlertDialog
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
        busy={busy}
        onConfirm={() => {
          const next = replacement.target?.next;
          if (next)
            void onSave(next).then((saved) => {
              if (saved) setDraft(null);
              replacement.close();
            });
        }}
      />
      {draft && (
        <form
          ref={formRef}
          aria-label={draft.original ? `Edit provider ${draft.original}` : 'Add a provider'}
          className="flex flex-col gap-3 rounded-md bg-tint-well p-3"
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
            className={SETTINGS_SEGMENTS}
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
            <>
              {field(draft, 'api_key_env', 'API key variable', 'UAM_BYOM_MY_PROVIDER')}
              <Note>Export this variable where the service starts, then restart the service.</Note>
            </>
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
            <Input
              aria-label="Search models"
              size="md"
              className="w-48"
              type="search"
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
              variant="danger"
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
            <Chip className="tabular-nums">{draft.selected.length} selected</Chip>
          </div>
          {loadError && (
            <Note tone="warn" role="alert">
              {loadError}
            </Note>
          )}
          {draft.ids.length > 0 && (
            <fieldset
              aria-label="Models to offer"
              className="flex max-h-64 flex-col overflow-y-auto overflow-x-hidden rounded-sm bg-raised px-2 py-1 shadow-well"
            >
              {matchingIds(draft.ids, draft.query).map((id) => (
                <div key={id} className="flex flex-wrap items-center gap-2 py-1 text-ui text-ink">
                  <label htmlFor={`custom-model-${id}`} className="flex min-w-0 flex-1 basis-32 items-center gap-2">
                    <Checkbox
                      id={`custom-model-${id}`}
                      disabled={busy}
                      checked={draft.selected.includes(id)}
                      onCheckedChange={(checked) =>
                        setDraft({
                          ...draft,
                          selected: checked ? [...draft.selected, id] : draft.selected.filter((s) => s !== id),
                        })
                      }
                    />
                    <span className="break-all">{id}</span>
                  </label>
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
                      <label htmlFor={`custom-vision-${id}`} className="flex shrink-0 items-center gap-2 text-muted">
                        <Checkbox
                          id={`custom-vision-${id}`}
                          aria-label={`Enable vision for ${id}`}
                          disabled={busy || !draft.selected.includes(id)}
                          checked={draft.vision.includes(id)}
                          onCheckedChange={(checked) =>
                            setDraft({
                              ...draft,
                              vision: checked ? [...draft.vision, id] : draft.vision.filter((s) => s !== id),
                            })
                          }
                        />
                        Vision
                      </label>
                    </Tip>
                  )}
                  {draft.selected.includes(id) && draft.roles.get(id)?.role !== 'decision' && (
                    <details className="w-full pl-5 text-muted">
                      <Summary>
                        Reasoning effort
                        <span className="sr-only"> for {id}</span>
                      </Summary>
                      <fieldset aria-label={`Reasoning effort for ${id}`} className="flex flex-wrap gap-x-3 pl-6">
                        <legend className="text-caption">
                          Choose the levels this model accepts. Default stays available.
                        </legend>
                        {customEfforts(draft.wire_api).map((level) => (
                          <label key={level} className="flex min-h-6 items-center gap-1.5 pointer-coarse:min-h-11">
                            <Checkbox
                              aria-label={effortLabel(level)}
                              disabled={busy}
                              checked={draft.efforts.get(id)?.includes(level) ?? false}
                              onCheckedChange={(checked) => {
                                const efforts = new Map(draft.efforts);
                                const current = efforts.get(id) ?? [];
                                efforts.set(id, checked ? [...current, level] : current.filter((v) => v !== level));
                                setDraft({ ...draft, efforts });
                              }}
                            />
                            {effortLabel(level)}
                          </label>
                        ))}
                      </fieldset>
                    </details>
                  )}
                  {draft.selected.includes(id) && draft.roles.has(id) && (
                    <div className="flex w-full flex-wrap items-center gap-2 pl-6">
                      <span className="text-muted">Decision API</span>
                      <Select
                        aria-label={`Decision API for ${id}`}
                        className="min-w-0 flex-1"
                        disabled={busy}
                        items={[
                          { value: 'systemone', label: 'System One · /systemone' },
                          {
                            value: 'chat',
                            label:
                              draft.wire_api === 'responses'
                                ? 'Responses · /responses'
                                : 'Chat Completions · /chat/completions',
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
              Choose the active decision model in Models.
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
      )}
    </div>
  );
}

/** Plain-English match description for one normalized trusted domain entry. */
export function describeTrustedDomain(domain: string): string {
  const wildcard = domain.startsWith('*.');
  const withoutWildcard = wildcard ? domain.slice(2) : domain;
  const colon = withoutWildcard.indexOf(':');
  const host = colon === -1 ? withoutWildcard : withoutWildcard.slice(0, colon);
  const port = colon === -1 ? '' : withoutWildcard.slice(colon + 1);
  if (wildcard) {
    return port
      ? `Any subdomain of ${host}, not ${host} itself, on port ${port} only`
      : `Any subdomain of ${host}, not ${host} itself`;
  }
  return port ? `This host, on port ${port} only` : 'This host only';
}

/**
 * Trusted domains for agent-made pages (published pages, opened HTML files and diagrams).
 * Validation stays on the server: adding posts the candidate list and shows the server's message under the input.
 */
function TrustedDomains({
  domains,
  disabled,
  onSave,
}: Readonly<{ domains: string[]; disabled: boolean; onSave: (next: string[]) => Promise<string | null> }>) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [removed, setRemoved] = useState<string | null>(null);
  const busy = disabled || submitting;

  function cancel() {
    setAdding(false);
    setDraft('');
    setFieldError(null);
  }

  const formRef = useInlineForm<HTMLFormElement>(() => {
    if (!busy) cancel();
  }, adding);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    setFieldError(null);
    setRemoveError(null);
    setSubmitting(true);
    try {
      const err = await onSave([...domains, draft]);
      if (err) {
        setFieldError(err);
      } else {
        setAdding(false);
        setDraft('');
        setRemoved(null);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function remove(domain: string) {
    if (busy) return;
    setRemoveError(null);
    const err = await onSave(domains.filter((d) => d !== domain));
    if (err) setRemoveError(err);
    else setRemoved(domain);
  }

  return (
    <div className="flex flex-col gap-3">
      <SectionAction>
        <Button
          size="sm"
          variant="secondary"
          data-section-add=""
          disabled={busy || adding}
          onClick={() => {
            setFieldError(null);
            setRemoveError(null);
            setAdding(true);
          }}
        >
          Add domain
        </Button>
      </SectionAction>
      {domains.length === 0 ? (
        <Note>No trusted domains.</Note>
      ) : (
        <ul aria-label="Trusted domains" className="divide-y divide-hairline rounded-md bg-tint-well px-3">
          {domains.map((domain) => (
            <li key={domain} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2 sm:flex-nowrap">
              <span className="min-w-0 shrink-0 break-all text-ui font-medium text-ink sm:w-56">{domain}</span>
              <span className="min-w-0 flex-1 text-caption text-muted">{describeTrustedDomain(domain)}</span>
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                aria-label={`Remove ${domain}`}
                onClick={() => void remove(domain)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <form
          ref={formRef}
          aria-label="Add trusted domain"
          noValidate
          className="flex flex-col gap-1.5"
          onSubmit={(e) => void submit(e)}
        >
          <label htmlFor="trusted-domain-input" className="text-caption text-muted">
            Domain
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="trusted-domain-input"
              size="md"
              className="min-w-0 flex-1"
              spellCheck={false}
              autoComplete="off"
              placeholder="grafana.corp.example.com"
              disabled={busy}
              aria-invalid={!!fieldError || undefined}
              aria-describedby={fieldError ? 'trusted-domain-error' : undefined}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (fieldError) setFieldError(null);
              }}
            />
            <Button type="submit" size="md" variant="primary" loading={submitting} disabled={busy}>
              Add
            </Button>
            <Button size="md" variant="secondary" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
          </div>
          {fieldError && (
            <Note id="trusted-domain-error" tone="error" role="alert">
              {fieldError}
            </Note>
          )}
        </form>
      )}
      {removeError && (
        <Note tone="error" role="alert">
          {removeError}
        </Note>
      )}
      {removed ? (
        <Note role="status">Removed {removed}. A page already open can still reach it until you reopen the page.</Note>
      ) : (
        domains.length > 0 && (
          <Note>
            Applies to published pages, opened HTML files and diagrams. A page already open uses a change after you
            reopen it.
          </Note>
        )
      )}
    </div>
  );
}

/**
 * The Settings view (issue #183): a page in the main pane, not a dialog, reached from the
 * sidebar's gear and `#settings`. A change shows at once and is saved through PATCH; a
 * refusal puts the old value back and says why.
 */
/** Notifications for this browser (lib/notify.ts): permission is asked only when the switch is turned on. */
function NotifyRow() {
  const [support] = useState(notifySupport);
  const [mode, setMode] = useState(loadNotifyMode);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function toggle(on: boolean) {
    setProblem(null);
    setBusy(true);
    try {
      if (!on) {
        await disableNotifications();
        setMode(null);
        return;
      }
      const result = await enableNotifications();
      if ('error' in result) setProblem(result.error);
      else setMode(result.mode);
    } finally {
      setBusy(false);
    }
  }
  let help =
    'When a thread asks you something, needs your permission, fails or finishes, unless you are looking at it.';
  if (support === 'home-screen')
    help =
      'On iPhone and iPad this works in the Home Screen app only: tap Share, then Add to Home Screen, open UAM from there and turn this on.';
  else if (support === 'none') help = 'This browser cannot show notifications.';
  else if (mode === 'push') help += ' They arrive even with UAM closed.';
  else if (mode === 'page') help += ' This browser shows them only while UAM is open in a tab.';
  return (
    <>
      <Row id="notify" label="Notify me when a thread needs me or finishes" help={help} helpVisible={support !== 'ok'}>
        <Switch
          aria-label="Notify me when a thread needs me or finishes"
          aria-describedby="notify-help"
          checked={mode !== null}
          disabled={busy || support !== 'ok'}
          onCheckedChange={(on) => void toggle(on)}
        />
      </Row>
      {problem && (
        <Note tone="error" role="alert">
          {problem}
        </Note>
      )}
    </>
  );
}

type Catalog = ReturnType<typeof useApp>['meta'];

/** What needs the user, marked on its page in the rail. */
function pageAttention({
  utilityPaused,
  pausedPurposes,
  repliesPaused,
  missingKeys,
  accounts,
  restart,
  meta,
  motionNotice,
}: Readonly<{
  utilityPaused: boolean;
  pausedPurposes: string[];
  repliesPaused: boolean;
  missingKeys: CustomProvider[];
  accounts: ProviderInfo[];
  restart: boolean;
  meta: Catalog;
  motionNotice: boolean;
}>): Partial<Record<SettingsPage, PageAttention>> {
  const attention: Partial<Record<SettingsPage, PageAttention>> = {};
  if (utilityPaused) attention['background-ai'] = { tone: 'warning', text: 'Background AI is paused for today' };
  else if (pausedPurposes.length)
    attention['background-ai'] = {
      tone: 'warning',
      text: `Paused for today: ${pausedPurposes.map(purposeLabel).join(', ')}`,
    };
  if (repliesPaused) attention.composer = { tone: 'warning', text: 'Suggested replies are paused for today' };
  if (missingKeys.length)
    attention.providers = { tone: 'error', text: `API key missing: ${missingKeys.map((p) => p.name).join(', ')}` };
  if (accounts.some((p) => p.sign_in_rejected))
    attention.copilot = { tone: 'error', text: 'GitHub rejects the sign-in' };
  else if (accounts.some((p) => p.signed_out)) attention.copilot = { tone: 'error', text: 'Signed out' };
  // A newer CLI is only offered on the page; the mark asks for an update once the installed CLI is too old to start.
  else if (meta?.providers.some((p) => p.cli_too_old))
    attention.copilot = { tone: 'error', text: 'Copilot CLI update required' };
  if (restart) attention.uam = { tone: 'warning', text: 'Restart available' };
  if (meta?.disk?.low) attention.worktrees = { tone: 'warning', text: diskLowText(meta.disk) };
  if (motionNotice) attention.browser = { tone: 'warning', text: MOTION_NOTICE };
  return attention;
}

/** The Utility model's name for a provider's choice: None, a model by ID (its name when the catalog lists it), or Cheapest. */
function utilityModelName(utility: ProviderInfo, choice: string): string {
  if (choice === UTILITY_NONE) return 'None';
  if (choice) return utility.models.find((m) => m.id === choice)?.name ?? choice;
  return cheapestLabel(utility);
}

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

/** New threads' line: the default model, effort and mode, once the defaults resolve. */
function newThreadsSummary(
  taskDefaults: ReturnType<typeof resolveTaskDefaults>,
  defaultModel: Model | null | undefined,
): string | undefined {
  if (!taskDefaults) return undefined;
  const mode = { safe: 'Safe', assisted: 'Assisted', yolo: 'Allow all' }[taskDefaults.mode];
  return [
    defaultModel?.name ?? 'Provider default',
    taskDefaults.effort && `${effortLabel(taskDefaults.effort)} effort`,
    mode,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** GitHub Copilot's line: signed in or out, and a CLI update when one waits; none without an account. */
function accountSummary(accounts: ProviderInfo[], cliUpdate: ProviderInfo['cli_update']): string | undefined {
  if (!accounts.length) return undefined;
  const signed = accounts.some((p) => p.signed_out) ? 'Signed out' : 'Signed in';
  return [signed, cliUpdate && `CLI ${cliUpdate} available`].filter(Boolean).join(' · ');
}

/** The current values under each page's name in the phone's list. */
function pageSummary({
  settings,
  meta,
  taskDefaults,
  defaultModel,
  menuModels,
  utility,
  accounts,
  cliUpdate,
  configured,
  theme,
}: Readonly<{
  settings: Settings;
  meta: Catalog;
  taskDefaults: ReturnType<typeof resolveTaskDefaults>;
  defaultModel: Model | null | undefined;
  menuModels: { owner: string; id: string }[];
  utility: ProviderInfo | undefined;
  accounts: ProviderInfo[];
  cliUpdate: ProviderInfo['cli_update'];
  configured: CustomProvider[];
  theme: Theme;
}>): Partial<Record<SettingsPage, string>> {
  const utilityChoice = utility ? (settings.title_model?.[utility.name] ?? '') : '';
  const customCount = configured.reduce((n, p) => n + p.models.length, 0);
  const customNoun = customCount === 1 ? 'model' : 'models';
  return {
    'new-tasks': newThreadsSummary(taskDefaults, defaultModel),
    composer: `Enter while running: ${settings.send_default === 'steer' ? 'Send now' : 'After this turn'} · Suggested replies ${settings.suggest_replies === false ? 'off' : 'on'} · Child hand-offs ${settings.handoff_evidence ? 'on' : 'off'} · Retry failed turns ${settings.failure_retry ? 'on' : 'off'}`,
    models: meta
      ? `${menuModels.filter((m) => !settings.hidden_models?.[m.owner]?.includes(m.id)).length} of ${menuModels.length} in the menus`
      : undefined,
    'background-ai': utility && `Utility model: ${utilityModelName(utility, utilityChoice)}`,
    copilot: [
      accountSummary(accounts, cliUpdate),
      `Failed pipelines sent back ${settings.ci_fix_loop ? 'on' : 'off'}`,
      `Review comments sent back ${settings.review_feedback ? 'on' : 'off'}`,
      `Merge when green ${settings.merge_when_green ? 'on' : 'off'}`,
    ]
      .filter(Boolean)
      .join(' · '),
    providers: configured.length
      ? `${configured.map((p) => p.name).join(', ')} · ${customCount} ${customNoun}`
      : 'None added',
    uam: meta?.service && `Running ${meta.service.running}`,
    features: featuresSummary(settings),
    browser: `Theme: ${{ light: 'Light', dark: 'Dark', system: 'Match system' }[theme]}`,
    worktrees: meta?.disk && `${sizeText(meta.disk.free_bytes)} free · ${percentFree(meta.disk)}%`,
  };
}

/** The major features' switches, in the order Features lists them. */
const FEATURE_KEYS = [
  'spec_tools',
  'check_gate',
  'thread_messages',
  'autopilot',
  'routine_events',
  'terminal',
  'backups',
] as const;

function featuresSummary(settings: Settings): string {
  return `${FEATURE_KEYS.filter((k) => settings[k]).length} of ${FEATURE_KEYS.length} on`;
}

/** The SDD workflows chosen in Features: Spec Kit, OpenSpec or both (each is on while absent). */
type SddWorkflows = 'speckit' | 'openspec' | 'both' | '';

function sddWorkflows(settings: Settings): SddWorkflows {
  const speckit = settings.speckit_enabled !== false;
  const openspec = settings.openspec_enabled !== false;
  if (speckit && openspec) return 'both';
  if (speckit) return 'speckit';
  return openspec ? 'openspec' : '';
}

const SDD_WORKFLOW_ITEMS = [
  { value: 'speckit', label: 'Spec Kit' },
  { value: 'openspec', label: 'OpenSpec' },
  { value: 'both', label: 'Both' },
];

// Deep links to disabled pages open the feature switches instead.
function featureHidden(id: SettingsPage, settings: Settings): boolean {
  if (id === 'sdd') return !specToolAvailable(settings, 'speckit') && !specToolAvailable(settings, 'openspec');
  if (id === 'backups') return !settings.backups;
  return false;
}

/** The pages this server can fill; the others are left out of the rail. */
function offeredPages(
  meta: Catalog,
  accounts: boolean,
  settings: Settings,
): readonly (typeof SETTINGS_PAGES)[number][] {
  return SETTINGS_PAGES.filter((p) => {
    if (p.id === 'copilot') return !meta || accounts;
    return !featureHidden(p.id, settings);
  });
}

/** One row of Features: the feature's icon, then its switch row, then its choices and a link to its settings while on. */
function FeatureRow({
  icon: Icon,
  children,
  more,
}: Readonly<{ icon: LucideIcon; children: ReactNode; more?: ReactNode }>) {
  return (
    <div className="flex items-start gap-3 border-t border-hairline pt-3 first:border-t-0 first:pt-0">
      <Icon aria-hidden="true" className="mt-2 size-4 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {children}
        {more && <div className="flex flex-wrap items-center gap-2">{more}</div>}
      </div>
    </div>
  );
}

/** Search words for SDD's first-step texts. */
const FIRST_STEP_WORDS = 'setup prompt text constitution explore';

/** The pages mounted only while on screen. */
const ON_SCREEN_ONLY: readonly SettingsPage[] = ['archived', 'gitlab', 'worktrees', 'session-stats', 'backups'];

/**
 * Whether a page's cards are in the tree: on screen, or shown once before and kept (hidden) with its forms and lists;
 * Background AI from the start, since the rail's dot reads it.
 */
function pageMounted(id: SettingsPage, on: boolean, visited: ReadonlySet<SettingsPage>): boolean {
  if (on) return true;
  if (ON_SCREEN_ONLY.includes(id)) return false;
  return id === 'background-ai' || visited.has(id);
}

/** One page in the scroll area: its breadcrumb while searching (a button to open it), else its line; then its cards. */
function PageSlot({
  page,
  on,
  searching,
  line,
  onOpen,
  children,
}: Readonly<{
  page: (typeof SETTINGS_PAGES)[number];
  on: boolean;
  searching: boolean;
  line: string;
  onOpen: (id: SettingsPage) => void;
  children: ReactNode;
}>) {
  let head: ReactNode = null;
  if (searching) {
    head = (
      <Button size="xs" className="h-auto gap-1 self-start px-1 font-normal text-muted" onClick={() => onOpen(page.id)}>
        {pagePath(page) !== page.label && (
          <>
            {page.group.label}
            <ChevronRight aria-hidden="true" className="size-3.5" />
          </>
        )}
        <span className="font-medium text-ink">{uamText(page.label)}</span>
      </Button>
    );
  } else if (line) {
    head = <p className="px-1 text-caption text-muted">{line}</p>;
  }
  return (
    <div hidden={!on} className="flex flex-col gap-4">
      {head}
      {children}
    </div>
  );
}

export function SettingsView({
  onClose,
  onLogout,
  tokenPricesRequest = 0,
  focusAccount,
  focusModels = false,
  focusSdd,
}: Readonly<{
  onClose: () => void;
  onLogout?: () => void;
  tokenPricesRequest?: number;
  focusAccount?: string;
  /** Opened on Models (the model menu's Manage). */
  focusModels?: boolean;
  /** Opened on SDD with its extensions list on this Project (Manage in the Feature panel and Project settings). */
  focusSdd?: string;
}>) {
  const api = useApi();
  const { settings, dispatch, meta, metaError, loaded, refreshMeta } = useApp();
  const [projectDir, setProjectDir] = useState<string | null>(null);
  const [projectBrowsing, setProjectBrowsing] = useState(false);
  const projectPicker = usePresence(projectBrowsing);
  const projectInput = useRef<HTMLInputElement>(null);
  const projectBrowse = useRef<HTMLButtonElement>(null);
  // The catalogs are not here yet and have not failed: their sections are skeletons, never absent or empty.
  const catalogPending = !meta && !metaError;
  // Measure the available width inside the safe area before placing the Settings rail beside the cards.
  const mediaWide = useMedia(WIDE);
  const [paneWidth, setPaneWidth] = useState(0);
  const paneRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const measure = () => setPaneWidth(Math.floor(el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setPaneWidth(Math.floor(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const wide = paneWidth > 0 ? paneWidth >= WIDE_PX : mediaWide;
  // Opened for Token costs, or on a provider's account (`focusAccount`, the blocked app's Open Settings); none is the
  // phone's list, or Features beside the rail.
  const [chosen, setPage] = useState<SettingsPage | null>(() => {
    if (tokenPricesRequest || focusModels) return 'models';
    // A custom provider's key is in Custom providers (lib/failure recovery `providers`).
    if (focusAccount) return focusAccount === 'providers' ? 'providers' : 'copilot';
    if (focusSdd) return 'sdd';
    return null;
  });
  // A page its feature hides (SDD, Backups) leaves the rail; a link to it, or its open page, shows Features instead.
  const sddFound = settings.sdd_found;
  const canChooseWorkflows = settings.speckit_enabled !== undefined && settings.openspec_enabled !== undefined;
  const page = chosen && featureHidden(chosen, settings) ? 'features' : chosen;
  const shown = page ?? (wide ? 'features' : null);
  const [query, setQuery] = useState('');
  const searching = !!query.trim();
  // Pages shown once stay mounted (hidden), so their forms and lists survive moving between pages.
  const [visited, setVisited] = useState<ReadonlySet<SettingsPage>>(() => new Set(page ? [page] : []));
  const [handledPriceRequest, setHandledPriceRequest] = useState(tokenPricesRequest);
  if (handledPriceRequest !== tokenPricesRequest) {
    setHandledPriceRequest(tokenPricesRequest);
    if (tokenPricesRequest) {
      setPage('models');
      setQuery('');
    }
  }
  const scrollArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!tokenPricesRequest || !loaded) return;
    const title = scrollArea.current?.querySelector<HTMLElement>('#token-prices-title');
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: 'start' });
  }, [tokenPricesRequest, loaded]);
  // The account's card title takes focus once the catalogs list the provider.
  const accountTitle = focusAccount && meta ? `account-${focusAccount}-title` : null;
  useEffect(() => {
    if (!accountTitle) return;
    const title = document.getElementById(accountTitle);
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: 'start' });
  }, [accountTitle]);
  const saveSequence = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The refused save's line follows every page, often far below the control: it comes into view, and takes focus unless the owner types in a field to retry.
  const errorNote = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const note = errorNote.current;
    if (!error || !note) return;
    note.scrollIntoView({ block: 'nearest' });
    if (!document.activeElement?.matches('input, textarea')) note.focus({ preventScroll: true });
  }, [error]);
  // A refused Default project location stays in its field, marked until it changes.
  const [dirRefused, setDirRefused] = useState(false);
  const [motion, setMotion] = useState(loadMotion);
  // The one-time reduced-motion dot on This browser, due when Settings opens and gone once that page has been on screen.
  const [motionDue] = useState(motionNoticeDue);
  const [theme, setTheme] = useState(loadTheme);
  const [scrolled, sentinel] = useScrolled();
  const cliUpdate = meta?.providers.find((p) => p.cli_update)?.cli_update;
  const restart = restartOffered(meta?.service);
  const [utilityPaused, setUtilityPaused] = useState(false);
  // Background AI purposes paused after unusable answers, and when they resume.
  const [pausedPurposes, setPausedPurposes] = useState<{ purposes: string[]; resetsAt: string }>({
    purposes: [],
    resetsAt: '',
  });
  const onPausedPurposes = useCallback(
    (purposes: string[], resetsAt: string) => setPausedPurposes({ purposes, resetsAt }),
    [],
  );
  const repliesPaused = settings.suggest_replies !== false && pausedPurposes.purposes.includes('suggest-replies');
  // A phone opening a page moves focus to its back button; going back returns it to the page's row.
  const back = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<SettingsPage | null>(null);
  useEffect(() => {
    if (wide) return;
    if (page) back.current?.focus();
    else if (returnTo.current)
      document.querySelector<HTMLElement>(`[data-settings-page="${returnTo.current}"]`)?.focus();
    returnTo.current = null;
  }, [page, wide]);
  const [jump, setJump] = useState<string>();
  useEffect(() => {
    const area = scrollArea.current;
    if (!jump || !area || searching || !shown) return;
    // Some cards (notably Worktrees) read their data after the page opens.
    let target: HTMLElement | null = null;
    const key = CSS.escape(jump);
    const observer = new MutationObserver(locate);
    function locate() {
      const row = area?.querySelector<HTMLElement>(`[data-setting="${key}"]`);
      target =
        row?.querySelector<HTMLElement>('[role="switch"], [role="radio"][aria-checked="true"]') ??
        area?.querySelector<HTMLElement>(`#${key}`) ??
        null;
      if (!target) return;
      observer.disconnect();
      target.dataset.settingMatch = '';
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    }
    observer.observe(area, { childList: true, subtree: true });
    locate();
    return () => {
      observer.disconnect();
      if (target) delete target.dataset.settingMatch;
    };
  }, [jump, searching, shown]);
  function open(id: SettingsPage, target?: string) {
    setJump(target);
    setPage(id);
    setQuery('');
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }

  /** Saves patch and says whether the service took it. */
  async function save(patch: Partial<Settings>): Promise<boolean> {
    const sequence = ++saveSequence.current;
    const before = settings;
    dispatch({ type: 'settings', settings: { ...settings, ...patch } });
    setError(null);
    setSaving(true);
    try {
      const saved = await api.updateWebSettings(patch);
      if (sequence === saveSequence.current) {
        dispatch({ type: 'settings', settings: saved });
        if (patch.default_project_dir !== undefined) setProjectDir(null);
      }
      // Hiding a model or choosing the Utility model can change a provider's cheapest_model and utility_note, which only the service computes.
      if (patch.hidden_models || patch.title_model) refreshMeta();
      return true;
    } catch (e) {
      if (sequence === saveSequence.current) {
        dispatch({ type: 'settings', settings: before });
        setError(`Could not save the setting: ${describeError(e)}`);
      }
      return false;
    } finally {
      if (sequence === saveSequence.current) setSaving(false);
    }
  }

  /** Custom models and GitLab hosts are saved without the optimistic step: the page shows what the service stored (keys and tokens never come back). */
  async function saveList(patch: SettingsPatch, what: string) {
    const sequence = ++saveSequence.current;
    setError(null);
    setSaving(true);
    try {
      const saved = await api.updateWebSettings(patch);
      if (sequence === saveSequence.current) dispatch({ type: 'settings', settings: saved });
      return true;
    } catch (e) {
      if (sequence === saveSequence.current) setError(`Could not save ${what}: ${describeError(e)}`);
      return false;
    } finally {
      if (sequence === saveSequence.current) setSaving(false);
    }
  }

  /**
   * Trusted domains and SDD's org files save without the optimistic step, so a server validation error leaves the saved
   * value untouched; the refusal comes back for the field to show.
   */
  async function saveChecked(patch: SettingsPatch): Promise<string | null> {
    const sequence = ++saveSequence.current;
    setError(null);
    setSaving(true);
    try {
      const saved = await api.updateWebSettings(patch);
      if (sequence === saveSequence.current) dispatch({ type: 'settings', settings: saved });
      return null;
    } catch (e) {
      return describeError(e);
    } finally {
      if (sequence === saveSequence.current) setSaving(false);
    }
  }

  const other = settings.send_default === 'steer' ? 'After this turn' : 'Send now';
  const titled = (meta?.providers ?? []).filter((p) => p.capabilities.titles);
  // What New task uses today: the setting checked against the live catalog, or the provider's own defaults until it is set.
  const taskDefaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
  // The saved default model when the owner hid it in Settings: New threads shows the fallback and says why.
  const savedDefault = settings.task_defaults;
  const hiddenDefault =
    taskDefaults &&
    savedDefault?.provider === taskDefaults.provider &&
    savedDefault.model !== taskDefaults.model &&
    settings.hidden_models?.[savedDefault.provider]?.includes(savedDefault.model)
      ? modelCatalog(meta, savedDefault.provider).find((m) => m.id === savedDefault.model)
      : undefined;
  const configured = customProviders(settings.custom_models ?? []);
  const customIds = new Set(configured.flatMap((p) => p.models.map((m) => `${p.name}/${m.model_id}`)));
  const copilotModels = meta?.providers.find((p) => p.name === 'copilot')?.models ?? [];
  // Custom providers own their display groups, but Copilot still owns their selection IDs and visibility settings.
  const modelGroups: {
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

  const accounts = (meta?.providers ?? []).filter((p) => p.capabilities.account);
  const missingKeys = configured.filter((p) => !p.key_present);
  const attention = pageAttention({
    utilityPaused,
    pausedPurposes: pausedPurposes.purposes,
    repliesPaused,
    missingKeys,
    accounts,
    restart,
    meta,
    motionNotice: motionDue && !visited.has('browser'),
  });
  const defaultModel =
    taskDefaults &&
    meta?.providers.find((p) => p.name === taskDefaults.provider)?.models.find((m) => m.id === taskDefaults.model);
  const menuModels = modelGroups.flatMap((g) => g.models.map((m) => ({ owner: g.owner, id: m.id })));
  const summary = pageSummary({
    settings,
    meta,
    taskDefaults,
    defaultModel,
    menuModels,
    utility: titled[0],
    accounts,
    cliUpdate,
    configured,
    theme,
  });
  const pages = offeredPages(meta, accounts.length > 0, settings);
  const speckitShown = specToolAvailable(settings, 'speckit');
  const openspecShown = specToolAvailable(settings, 'openspec');
  // Use only public labels and options. Reading mounted fields would miss unvisited pages and index private drafts.
  const { results, add } = settingSearch(query, pages);
  if (searching) {
    if (taskDefaults) {
      const provider = meta?.providers.find((p) => p.name === taskDefaults.provider);
      const modes = modeItems(provider, taskDefaults.mode);
      add(
        'new-tasks',
        'new-tasks-mode',
        'Default approval mode',
        'permissions prompts ask yolo',
        modes.find((m) => m.value === taskDefaults.mode)?.label,
        modes.map((m) => m.label),
      );
      if (provider?.models.length) {
        add(
          'new-tasks',
          'new-tasks-model',
          'Default model',
          'provider',
          defaultModel?.name,
          modelChoices(provider.models, settings.hidden_models?.[provider.name], taskDefaults.model)
            .filter((m) => !m.note)
            .map((m) => m.model.name),
        );
      }
      add(
        'new-tasks',
        'new-tasks-effort',
        'Effort',
        'reasoning thinking',
        effortLabel(taskDefaults.effort) || 'Default',
        ['Default', ...(defaultModel?.efforts ?? []).map(effortLabel)],
      );
      const sizes = contextItems(defaultModel);
      add(
        'new-tasks',
        'new-tasks-context-size',
        'Context size',
        'window tokens',
        sizes.find((s) => s.value === taskDefaults.context_size)?.label,
        sizes.map((s) => s.label),
      );
      add(
        'new-tasks',
        'compact-threshold',
        'Compact the conversation',
        'compaction threshold context reaches',
        `${settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD}%`,
        COMPACT_THRESHOLDS.map((n) => `${n}%`),
      );
    }
    add(
      'composer',
      'send-default',
      'Enter while a thread is running',
      'keyboard steer queue composer',
      settings.send_default === 'steer' ? 'Send now' : 'After this turn',
      ['Send now', 'After this turn'],
    );
    add('composer', 'suggest-replies', 'Suggest replies', 'suggested reply', settings.suggest_replies !== false);
    add('composer', 'suggest-settle', 'Suggest settling', 'settle finished', settings.suggest_settle !== false);
    if (settings.suggest_settle !== false) {
      add(
        'composer',
        'settle-check-minutes',
        'Check finished threads every',
        'settle interval minutes',
        `${settings.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES} min`,
        SETTLE_CHECK_MINUTES.map((n) => `${n} min`),
      );
    }
    add(
      'composer',
      'provider-icons',
      'Show provider icons on Threads',
      'sidebar row model brand claude openai gemini',
      !!settings.provider_icons,
    );
    add('composer', 'failure-retry', 'Retry failed turns', 'rate limit context full', !!settings.failure_retry);
    add(
      'composer',
      'auto-mode-recovery',
      'Offer Fusion when a model is rate-limited',
      'rate limit auto mode recovery fallback',
      !!settings.auto_mode_recovery,
    );
    add(
      'composer',
      'resume-interrupted',
      'Resume interrupted turns',
      'restart reboot crash',
      !!settings.resume_interrupted,
    );
    add(
      'composer',
      'handoff-evidence',
      "Report child Threads' checks and merge conflicts",
      'handoff hand-off evidence children',
      !!settings.handoff_evidence,
    );
    add(
      'composer',
      'secret-input',
      "Type secrets for agents' commands",
      'password token key credential sudo ssh git npm hidden',
      !!settings.secret_input,
    );
    add(
      'composer',
      'allow-all-launch',
      'Skip confirmation for direct Thread requests in Allow all',
      'launch card create thread other projects high risk mode',
      !!settings.allow_all_launch,
    );
    add('worktrees', 'default-project-dir', 'Default project location', 'folder directory home path');
    add('worktrees', 'branch-prefix', 'Branch prefix', 'branch name');
    if (settings.check_gate) add('worktrees', 'check-commands', 'Check commands', 'check gate command tests');
    const sddField = (id: string, label: string, aliases: string, value?: string) =>
      add('sdd', id, label, aliases, value || 'None');
    if (settings.spec_tools !== false && pages.some((p) => p.id === 'sdd'))
      add(
        'sdd',
        'sdd-step-agents',
        'Send steps to agents',
        'step agents custom agent subagent reviewer implementer',
        !!settings.sdd_step_agents,
      );
    if ((speckitShown || openspecShown) && settings.spec_auto_run !== undefined)
      add(
        'sdd',
        'sdd-auto-run',
        'Start the next step by itself',
        'spec kit openspec auto run next step hold resume decision model',
        settings.spec_auto_run,
      );
    if (speckitShown) {
      sddField(
        'sdd-speckit-constitution',
        'Constitution',
        'spec kit speckit org file',
        settings.sdd_speckit_constitution,
      );
      sddField(
        'sdd-speckit-catalogs',
        'Extension catalogs',
        'spec kit speckit org file yml',
        settings.sdd_speckit_catalogs,
      );
      if (settings.sdd_speckit_first_existing !== undefined) {
        add('sdd', 'sdd-speckit-first-existing', 'Spec Kit first step for existing code', FIRST_STEP_WORDS);
        add('sdd', 'sdd-speckit-first-new', 'Spec Kit first step for a new project', FIRST_STEP_WORDS);
      }
      add(
        'sdd',
        'sdd-extension-steps',
        'Show extension hooks and commands',
        'spec kit speckit hooks more steps',
        !!settings.sdd_extension_steps,
      );
      add('sdd', 'sdd-extensions-title', 'Spec Kit extensions', 'install remove catalog marketplace');
    }
    if (openspecShown) {
      sddField(
        'sdd-openspec-config',
        'OpenSpec project config',
        'org file yaml context rules',
        settings.sdd_openspec_config,
      );
      if (settings.sdd_openspec_first_existing !== undefined) {
        add('sdd', 'sdd-openspec-first-existing', 'OpenSpec first step for existing code', FIRST_STEP_WORDS);
        add('sdd', 'sdd-openspec-first-new', 'OpenSpec first step for a new project', FIRST_STEP_WORDS);
      }
    }
    // Every feature's switch is found in Features, on or off.
    if (settings.spec_tools !== undefined) {
      add(
        'features',
        'spec-tools',
        'Spec-driven development',
        'sdd spec kit speckit openspec specification feature steps workflow',
        settings.spec_tools,
      );
      if (settings.spec_tools && canChooseWorkflows)
        add(
          'features',
          'sdd-workflows',
          'SDD workflows',
          'spec kit speckit openspec both',
          SDD_WORKFLOW_ITEMS.find((i) => i.value === sddWorkflows(settings))?.label,
          SDD_WORKFLOW_ITEMS.map((i) => i.label),
        );
    }
    add('features', 'check-gate', 'Check gate', 'check command tests', !!settings.check_gate);
    add(
      'features',
      'thread-messages',
      'Thread messaging',
      'threads can message each other messaging peer link uam_send',
      !!settings.thread_messages,
    );
    add('features', 'autopilot', 'Autopilot', 'unattended execution high risk mode', !!settings.autopilot);
    add(
      'features',
      'routine-events',
      'Event triggers for routines',
      'issue label pipeline pull merge request',
      !!settings.routine_events,
    );
    add('features', 'terminal', 'Terminal', 'shell access high risk', !!settings.terminal);
    add('features', 'backups', 'Backups', 'backup export import restore', !!settings.backups);
    add('models', 'token-prices-title', 'Token costs', 'prices pricing usd dollars cache input output');
    for (const p of titled) {
      const choice = settings.title_model?.[p.name] ?? '';
      add(
        'background-ai',
        `utility-model-${p.name}`,
        `${p.display_name} utility model`,
        'titles drafts',
        utilityModelName(p, choice),
        [
          cheapestLabel(p),
          'None (no utility AI)',
          ...modelChoices(p.models, settings.hidden_models?.[p.name], choice)
            .filter((m) => !m.note)
            .map((m) => m.model.name),
        ],
      );
    }
    add('background-ai', 'utility-limit-input', 'Daily limit (calls)', 'budget credits');
    add('background-ai', 'utility-unlimited', 'No daily limit', 'unlimited budget', !!settings.utility_unlimited);
    add(
      'background-ai',
      'retitle-threads',
      'Retitle Threads as they change',
      'title rename decision',
      !!settings.retitle_threads,
    );
    add(
      'copilot',
      'ci-fix-loop',
      'Send failed pipelines back to the Thread',
      'ci actions fix loop',
      !!settings.ci_fix_loop,
    );
    add(
      'copilot',
      'review-feedback',
      'Send review comments back to the Thread',
      'pr pull request feedback',
      !!settings.review_feedback,
    );
    add(
      'copilot',
      'merge-when-green',
      'Merge when green',
      'auto merge automerge squash pull request checks ci',
      !!settings.merge_when_green,
    );
    add('gitlab', 'gitlab-auto', 'Automatic investigation', 'failed pipelines', !!settings.gitlab_auto_investigate);
    add('git', 'git-commit-prompt', 'Commit messages', 'git conventional prompt');
    add('git', 'git-mr-prompt', 'Pull and merge requests', 'git pr mr description prompt');
    add(
      'git',
      'git-coauthor',
      'Co-author',
      'coauthor co-authored-by attribution trailer',
      !!settings.coauthor?.enabled,
    );
    add(
      'output-styles',
      'output-style-default',
      'Default style',
      'tone formatting',
      settings.output_style || "Copilot's own",
      ["Copilot's own", ...[...(meta?.output_styles ?? []), ...(settings.output_styles ?? [])].map((s) => s.name)],
    );
    add(
      'uam',
      'trusted-domains-title',
      'Trusted domains',
      'domain trusted allow list csp intranet',
      settings.trusted_domains?.length
        ? `${settings.trusted_domains.length} ${settings.trusted_domains.length === 1 ? 'domain' : 'domains'}`
        : 'None',
    );
    add('browser', 'notify', 'Notify me when a thread needs me or finishes', 'notifications push alerts');
    add('browser', 'theme', 'Theme', 'appearance', { light: 'Light', dark: 'Dark', system: 'Match system' }[theme], [
      'Light',
      'Dark',
      'Match system',
    ]);
    add('browser', 'motion', 'Motion', 'animation reduced', motionLabels[motion], Object.values(motionLabels));
  }
  const matches = searching
    ? pages.filter((p) => results.some((r) => r.page === p.id) || pageMatches(p, query, summary[p.id]))
    : pages;
  let onScreen: SettingsPage[] = [];
  if (searching && wide) onScreen = matches.map((p) => p.id);
  else if (shown) onScreen = [shown];
  const visible = new Set(onScreen);
  if ([...visible].some((id) => !visited.has(id))) setVisited(new Set([...visited, ...visible]));
  const motionSeen = motionDue && visited.has('browser');
  useEffect(() => {
    if (motionSeen) markMotionNoticed();
  }, [motionSeen]);
  const railCurrent = searching ? (matches[0]?.id ?? null) : shown;
  // A page's line: its blurb on a phone only (the rail says it on a wide screen), and where it is saved unless that is
  // the server, which the rail's group heading says once.
  const scopeLine = (scope: SettingsScope) => {
    if (scope === 'browser') return 'Saved in this browser only.';
    return '';
  };
  const pageLine = (p: (typeof pages)[number]) =>
    [!wide && p.blurb, scopeLine(p.group.scope)].filter(Boolean).join(' ');
  const current = pages.find((p) => p.id === shown);

  const savedPrefix = settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX;
  const branchPrefix = loaded && (
    <BranchPrefixField prefix={savedPrefix} saving={saving} onSave={(branch_prefix) => save({ branch_prefix })} />
  );

  // Where Add project starts browsing: the first field of Projects & worktrees' Folders card.
  const projectFolder = loaded && (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && !projectBrowsing)
          void save({ default_project_dir: (projectDir ?? settings.default_project_dir ?? '').trim() }).then((ok) =>
            setDirRefused(!ok),
          );
      }}
    >
      <Field
        id="default-project-dir"
        label="Default project location"
        hint={`Add project starts browsing here on this instance. Use this folder saves your choice; press Enter to save a typed path. Leave empty to use the home directory. Existing projects stay where they are.`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            ref={projectInput}
            id="default-project-dir"
            className="min-w-0 flex-1 basis-full text-ui sm:basis-48"
            spellCheck={false}
            autoComplete="off"
            placeholder="/path/to/projects"
            aria-describedby="default-project-dir-hint"
            aria-invalid={dirRefused || undefined}
            value={projectDir ?? settings.default_project_dir ?? ''}
            readOnly={saving}
            onChange={(e) => {
              setProjectDir(e.target.value);
              setDirRefused(false);
            }}
          />
          <Button
            ref={projectBrowse}
            variant="secondary"
            disabled={saving}
            aria-expanded={projectBrowsing}
            aria-controls={projectBrowsing ? 'default-project-dir-picker' : undefined}
            onClick={() => setProjectBrowsing(!projectBrowsing)}
          >
            <FolderOpen />
            Browse
          </Button>
        </div>
      </Field>
      {projectPicker.mounted && (
        <Collapse open={projectBrowsing} appear onClosed={projectPicker.onClosed}>
          <Suspense fallback={null}>
            <FolderPicker
              id="default-project-dir-picker"
              start={projectDir ?? settings.default_project_dir ?? ''}
              onUse={(path) => {
                setProjectDir(path);
                setDirRefused(false);
                void save({ default_project_dir: path }).then((ok) => setDirRefused(!ok));
                setProjectBrowsing(false);
                projectInput.current?.focus();
              }}
              onClose={() => {
                setProjectBrowsing(false);
                projectBrowse.current?.focus();
              }}
            />
          </Suspense>
        </Collapse>
      )}
    </form>
  );
  // Each page's cards. Archived, GitLab and Projects & worktrees mount only while on screen, as does
  // Token costs on Models; Background AI from the start (the rail's dot reads it); the rest from their first showing,
  // then stay mounted, hidden.
  const cards: Record<SettingsPage, ReactNode> = {
    features: loaded ? (
      <Section
        id="features"
        title="Features"
        subtitle="Turning a feature off hides its settings and keeps your choices."
      >
        <div className="flex flex-col gap-3">
          {settings.spec_tools !== undefined && (
            <FeatureRow
              icon={FileStack}
              more={
                settings.spec_tools && (
                  <>
                    {canChooseWorkflows && (
                      <div data-setting="sdd-workflows">
                        <Segmented
                          aria-label="SDD workflows"
                          className={SETTINGS_SEGMENTS}
                          value={sddWorkflows(settings)}
                          disabled={saving}
                          items={SDD_WORKFLOW_ITEMS}
                          onValueChange={(v) =>
                            void save({ speckit_enabled: v !== 'openspec', openspec_enabled: v !== 'speckit' })
                          }
                        />
                      </div>
                    )}
                    {pages.some((p) => p.id === 'sdd') ? (
                      <Button size="sm" variant="link" onClick={() => open('sdd')}>
                        SDD settings
                        <ChevronRight aria-hidden="true" />
                      </Button>
                    ) : (
                      sddFound && (
                        <span className="text-caption text-muted">
                          SDD settings appear when a selected workflow's CLI is installed.
                        </span>
                      )
                    )}
                  </>
                )
              }
            >
              <Row
                id="spec-tools"
                label="Spec-driven development"
                helpVisible
                help="Offer Spec Kit or OpenSpec in new Threads and show the steps above the composer. UAM reads local files and sends the tool's commands. On by default."
              >
                <Switch
                  aria-label="Spec-driven development"
                  aria-describedby="spec-tools-help"
                  checked={settings.spec_tools}
                  disabled={saving}
                  onCheckedChange={(spec_tools) =>
                    void save(
                      spec_tools && !sddWorkflows(settings)
                        ? { spec_tools, speckit_enabled: true, openspec_enabled: true }
                        : { spec_tools },
                    )
                  }
                />
              </Row>
            </FeatureRow>
          )}
          <FeatureRow
            icon={ListChecks}
            more={
              settings.check_gate && (
                <Button size="sm" variant="link" onClick={() => open('worktrees', 'check-commands')}>
                  Check commands
                  <ChevronRight aria-hidden="true" />
                </Button>
              )
            }
          >
            <Row
              id="check-gate"
              label="Check gate"
              helpVisible
              help="After a turn that edited files, UAM runs the Project's check command in the Thread's folder and sends the failures back to the agent, at most twice per message. It runs without asking, so only in Allow all Threads. Off by default."
            >
              <Switch
                aria-label="Check gate"
                aria-describedby="check-gate-help"
                checked={!!settings.check_gate}
                disabled={saving}
                onCheckedChange={(check_gate) => void save({ check_gate })}
              />
            </Row>
          </FeatureRow>
          <FeatureRow icon={MessagesSquare}>
            <Row
              id="thread-messages"
              label="Thread messaging"
              helpVisible
              help="Threads can message each other. Starting a new thread links it to its creator, even when unattended. Other pairs need your approval. Each pair gets 6 deliveries by default. You can deny messages in Linked threads. Reopen existing conversations to get the tool."
            >
              <Switch
                aria-label="Thread messaging"
                aria-describedby="thread-messages-help"
                checked={!!settings.thread_messages}
                disabled={saving}
                onCheckedChange={(thread_messages) => void save({ thread_messages })}
              />
            </Row>
          </FeatureRow>
          <FeatureRow icon={Repeat2}>
            <Row
              id="autopilot"
              label="Autopilot"
              helpVisible
              help="With Autopilot, the agent keeps working, turn after turn, without waiting for you. Your approval rules and spending limits still apply. Turning this off lets a current run finish. Routines have their own Autopilot setting."
            >
              <Switch
                aria-label="Autopilot"
                aria-describedby="autopilot-help"
                checked={!!settings.autopilot}
                disabled={saving}
                onCheckedChange={(autopilot) => void save({ autopilot })}
              />
            </Row>
          </FeatureRow>
          <FeatureRow icon={Zap}>
            <Row
              id="routine-events"
              label="Event triggers for routines"
              helpVisible
              help="Routines can also start when an issue gets a label, a pull request or merge request opens, or a pipeline fails on the default branch. Each such routine is checked every 5 minutes with gh or glab for its Project's repository, and runs once for each new event. Off, the choices are hidden and stored event routines do not run."
            >
              <Switch
                aria-label="Event triggers for routines"
                aria-describedby="routine-events-help"
                checked={!!settings.routine_events}
                disabled={saving}
                onCheckedChange={(routine_events) => void save({ routine_events })}
              />
            </Row>
          </FeatureRow>
          <FeatureRow icon={SquareTerminal}>
            <Row
              id="terminal"
              label="Terminal"
              helpVisible
              help="High risk. Run shell commands in the project folder from a Thread's header. Anyone signed in can then run them on this machine as the uam user, without the agent's permission prompts. Turning this off ends every open shell."
            >
              <Switch
                aria-label="Terminal"
                aria-describedby="terminal-help"
                checked={!!settings.terminal}
                disabled={saving}
                onCheckedChange={(terminal) => void save({ terminal })}
              />
            </Row>
          </FeatureRow>
          <FeatureRow
            icon={DatabaseBackup}
            more={
              settings.backups && (
                <Button size="sm" variant="link" onClick={() => open('backups')}>
                  Manage backups
                  <ChevronRight aria-hidden="true" />
                </Button>
              )
            }
          >
            <Row id="backups" label="Backups" helpVisible help={BACKUPS_SUBTITLE}>
              <Switch
                aria-label="Backups"
                aria-describedby="backups-help"
                checked={!!settings.backups}
                disabled={saving}
                onCheckedChange={(backups) => void save({ backups })}
              />
            </Row>
          </FeatureRow>
        </div>
      </Section>
    ) : (
      <PendingSection id="features" title="Features" label="Loading settings…" />
    ),
    gitlab: (
      <Section id="gitlab" title="GitLab">
        <GitLabSettings
          automatic={
            loaded
              ? {
                  on: !!settings.gitlab_auto_investigate,
                  saving,
                  onChange: (gitlab_auto_investigate) => void save({ gitlab_auto_investigate }),
                }
              : undefined
          }
          hosts={
            loaded
              ? {
                  list: settings.gitlab_hosts ?? [],
                  saving,
                  onSave: (gitlab_hosts) => saveList({ gitlab_hosts }, 'the GitLab hosts'),
                }
              : undefined
          }
        />
      </Section>
    ),
    'new-tasks':
      !loaded || catalogPending ? (
        <PendingSection id="new-tasks" title="New threads" label={loaded ? 'Loading the model catalog…' : ''} />
      ) : (
        <Section
          id="new-tasks"
          title="New threads"
          help="What a new thread starts with, in every project. The composer can still change each one before the first message."
        >
          {metaError && (
            <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">Could not load the model catalog: {metaError}</span>
              <Button size="sm" variant="secondary" onClick={refreshMeta}>
                Retry
              </Button>
            </Note>
          )}
          {/* One stacked column of fields, the compaction threshold with them rather than out at the card's edge. */}
          <div className="flex max-w-xl flex-col gap-3">
            {/* The model fields need the catalog; without it they are left out, never saved from a guess. */}
            {taskDefaults && (
              <TaskDefaultsFields
                prefix="new-tasks"
                value={taskDefaults}
                disabled={saving}
                hiddenDefault={
                  hiddenDefault && {
                    name: hiddenDefault.name,
                    onShow: () =>
                      void save({
                        hidden_models: {
                          ...settings.hidden_models,
                          [taskDefaults.provider]: (settings.hidden_models?.[taskDefaults.provider] ?? []).filter(
                            (id) => id !== hiddenDefault.id,
                          ),
                        },
                      }),
                  }
                }
                onChange={(change) => {
                  // The page shows a fallback in place of a default model hidden in Settings. A change to another
                  // field keeps the saved model, effort and context size. A saved model no longer offered gives way
                  // to the fallback, as the service refuses it.
                  const saved = settings.task_defaults;
                  const hidden =
                    saved?.provider === taskDefaults.provider &&
                    saved.model !== taskDefaults.model &&
                    modelCatalog(meta, saved.provider).some((m) => m.id === saved.model);
                  void save({ task_defaults: { ...(hidden ? saved : taskDefaults), ...change } });
                }}
              />
            )}
            <Field
              id="compact-threshold"
              label="Compact the conversation when its context reaches"
              hint="Compacting earlier keeps answers faster and cheaper but drops older detail sooner. A thread already open picks up a change the next time it reopens."
            >
              <Select
                id="compact-threshold"
                className="w-40 max-w-full"
                aria-describedby="compact-threshold-hint"
                value={String(settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD)}
                disabled={saving}
                items={COMPACT_THRESHOLDS.map((n) => ({
                  value: String(n),
                  label: n === DEFAULT_COMPACT_THRESHOLD ? `${n}% (default)` : `${n}%`,
                }))}
                onValueChange={(v) =>
                  void save({ compact_threshold: Number(v) === DEFAULT_COMPACT_THRESHOLD ? null : Number(v) })
                }
              />
            </Field>
          </div>
        </Section>
      ),
    composer: loaded ? (
      <>
        <Section id="composer" title="Conversation">
          <Row
            id="send-default"
            label="Enter while a thread is running"
            help={
              <>
                Send now adds the message to the running turn; After this turn holds it until the turn ends. {other}{' '}
                stays on Ctrl+Enter (⌘+Enter on a Mac) and in the menu beside the send button.
              </>
            }
          >
            <Segmented
              aria-labelledby="send-default-label"
              aria-describedby="send-default-help"
              className={SETTINGS_SEGMENTS}
              disabled={saving}
              value={settings.send_default}
              onValueChange={(v) => void save({ send_default: v as SendDefault })}
              items={[
                { value: 'steer', label: 'Send now' },
                { value: 'queue', label: 'After this turn' },
              ]}
            />
          </Row>
          <Row
            id="suggest-replies"
            label="Suggest replies"
            help="Suggests the reply you would likely send next, written by the Utility model; none when no reply is clearly likely."
          >
            <Switch
              aria-label="Suggest replies"
              aria-describedby="suggest-replies-help"
              checked={settings.suggest_replies !== false}
              disabled={saving}
              onCheckedChange={(suggest_replies) => void save({ suggest_replies })}
            />
          </Row>
          <Row
            id="suggest-settle"
            label="Suggest settling"
            help="Marks a thread as ready to settle when its last turn looks finished and nothing waits on you. The decision model checks each finished turn once, on the interval below; nothing is settled for you."
          >
            <Switch
              aria-label="Suggest settling"
              aria-describedby="suggest-settle-help"
              checked={settings.suggest_settle !== false}
              disabled={saving}
              onCheckedChange={(suggest_settle) => void save({ suggest_settle })}
            />
          </Row>
          {settings.suggest_settle !== false && (
            // Part of Suggest settling, so it sits under its switch rather than in a row of its own.
            <div
              id="settle-check-minutes"
              data-setting="settle-check-minutes"
              className={cn(ROW_GRID, '-mt-2 items-center')}
            >
              <div className="flex flex-col border-l-2 border-hairline pl-3">
                <span id="settle-check-label" className="text-ui text-body">
                  Check finished threads every
                </span>
                <span id="settle-check-default" className="text-caption text-muted">
                  {DEFAULT_SETTLE_CHECK_MINUTES} min by default
                </span>
              </div>
              <div>
                <Segmented
                  aria-labelledby="settle-check-label"
                  aria-describedby="settle-check-default"
                  className={SETTINGS_SEGMENTS}
                  value={String(settings.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES)}
                  disabled={saving}
                  items={SETTLE_CHECK_MINUTES.map((n) => ({ value: String(n), label: `${n} min` }))}
                  onValueChange={(v) =>
                    void save({ settle_check_minutes: Number(v) === DEFAULT_SETTLE_CHECK_MINUTES ? null : Number(v) })
                  }
                />
              </div>
            </div>
          )}
          <Row
            id="provider-icons"
            label="Show provider icons on Threads"
            help="Each thread in the sidebar ends its title with the marks of the 2 providers whose models used the most AI units, then +N for the rest. Every Claude model counts as Claude."
          >
            <Switch
              aria-label="Show provider icons on Threads"
              aria-describedby="provider-icons-help"
              checked={!!settings.provider_icons}
              disabled={saving}
              onCheckedChange={(provider_icons) => void save({ provider_icons })}
            />
          </Row>
          <Row
            id="failure-retry"
            label="Retry failed turns"
            help="When a turn fails on a rate limit, UAM tells the agent to continue after 30 seconds, then 2 and 5 minutes, at most 3 times in a row; when the context is full, it compacts and continues once. It never sends your message again. Your next message, Stop or settling cancels a retry that waits."
          >
            <Switch
              aria-label="Retry failed turns"
              aria-describedby="failure-retry-help"
              checked={!!settings.failure_retry}
              disabled={saving}
              onCheckedChange={(failure_retry) => void save({ failure_retry })}
            />
          </Row>
          <Row
            id="auto-mode-recovery"
            label="Offer Fusion when a model is rate-limited"
            help="When a model hits its rate limit during a turn, Copilot can finish that request on Fusion. UAM asks you first, every time; usage and cost on Fusion may differ. Uses a Copilot preview feature. Reopen existing conversations to use it."
          >
            <Switch
              aria-label="Offer Fusion when a model is rate-limited"
              aria-describedby="auto-mode-recovery-help"
              checked={!!settings.auto_mode_recovery}
              disabled={saving}
              onCheckedChange={(auto_mode_recovery) => void save({ auto_mode_recovery })}
            />
          </Row>
          <Row
            id="resume-interrupted"
            label="Resume interrupted turns"
            help="When UAM starts, ask agents to continue work interrupted by the last shutdown or crash. Agents use their saved permissions and may repeat actions or use more tokens. An unanswered question is asked again once; after later restarts it waits for your answer. Queued messages stay paused."
          >
            <Switch
              aria-label="Resume interrupted turns"
              aria-describedby="resume-interrupted-help"
              checked={!!settings.resume_interrupted}
              disabled={saving}
              onCheckedChange={(resume_interrupted) => void save({ resume_interrupted })}
            />
          </Row>
          <Row
            id="handoff-evidence"
            label="Report child Threads' checks and merge conflicts"
            help="Adds a finished child Thread's outcome, failed or unverified checks, commits ahead, and a read-only merge check against your branch (plus a merge order when several children finish) to the note its creator receives."
          >
            <Switch
              aria-label="Report child Threads' checks and merge conflicts"
              aria-describedby="handoff-evidence-help"
              checked={!!settings.handoff_evidence}
              disabled={saving}
              onCheckedChange={(handoff_evidence) => void save({ handoff_evidence })}
            />
          </Row>
          <Row
            id="secret-input"
            label="Type secrets for agents' commands"
            help="When a command needs a password or a token, the composer shows you the exact command and asks for the value. UAM gives the value to that command only, hides it in the output and does not save it. The command itself can still use or leak it, so read it first. Threads you start get this when their conversation next opens."
          >
            <Switch
              aria-label="Type secrets for agents' commands"
              aria-describedby="secret-input-help"
              checked={!!settings.secret_input}
              disabled={saving}
              onCheckedChange={(secret_input) => void save({ secret_input })}
            />
          </Row>
          {repliesPaused && (
            <Note tone="warn" role="status" className="max-w-3xl">
              {`Paused until tomorrow (${resumeText(pausedPurposes.resetsAt)}) after repeated unusable answers from the Utility model. Settings → Background AI lists them in its log.`}
            </Note>
          )}
        </Section>
        <Section id="high-risk" title="High risk">
          <Row
            id="allow-all-launch"
            label="Skip confirmation for direct Thread requests in Allow all"
            helpVisible
            help="A direct command like “Start thread” can start one Thread without a card. Delegation and agent messages never count as your request. Turn this off to review every launch. A thread with a budget always asks."
          >
            <Switch
              aria-label="Skip confirmation for direct Thread requests in Allow all"
              aria-describedby="allow-all-launch-help"
              checked={!!settings.allow_all_launch}
              disabled={saving}
              onCheckedChange={(allow_all_launch) => void save({ allow_all_launch })}
            />
          </Row>
        </Section>
      </>
    ) : (
      <PendingSection id="composer" title="Conversation" label="Loading settings…" />
    ),
    worktrees: (
      <WorktreesSettings
        projectFolder={projectFolder}
        branchPrefix={branchPrefix}
        checkGate={loaded && !!settings.check_gate}
      />
    ),
    sdd: (
      <Section
        id="sdd"
        title="SDD"
        subtitle="Spec-driven development with the Spec Kit and OpenSpec CLIs installed on this machine."
      >
        <SddSettings settings={settings} onSave={saveChecked} project={focusSdd} />
      </Section>
    ),
    archived: loaded ? (
      <Section
        id="archived"
        title="Archived"
        help="Open an archived thread to read its conversation. Choose Unarchive from its menu to return it to Finished. Search in the sidebar finds archived threads too."
      >
        <ArchivedTasks />
      </Section>
    ) : (
      <PendingSection id="archived" title="Archived" label="Loading threads…" />
    ),
    // UAM's own rules for commits and pull requests, saved on the server for every project.
    git: loaded ? (
      <Section
        id="git"
        title="Commits & pull requests"
        help="UAM's own rules for every project. Agents and their subagents follow them when they commit and open pull or merge requests. A thread already open picks up a change the next time it reopens."
      >
        <GitSettings settings={settings} saving={saving} onSave={save} />
      </Section>
    ) : (
      <PendingSection id="git" title="Commits & pull requests" label="Loading settings…" />
    ),
    models: (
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
            {modelGroups.map((p) => {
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
                              variant="danger"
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
        {loaded && visible.has('models') && (
          <Section
            id="token-prices"
            title="Token costs"
            help="Usage estimates use these current base rates for every period, not provider bills or Copilot credits."
          >
            <TokenPricing />
          </Section>
        )}
      </>
    ),
    'background-ai': loaded && (
      <>
        {/* One provider (the usual case): the card's title labels its select and the provider is the secondary line; several get a row each, named by provider. */}
        {catalogPending ? (
          <PendingSection id="utility" title="Utility model" label="" />
        ) : (
          titled.length > 0 && (
            <Section
              id="utility"
              title="Utility model"
              help={titled.length === 1 ? UTILITY_HELP : undefined}
              subtitle={titled.length === 1 ? titled[0].display_name : undefined}
              control={
                titled.length === 1 ? (
                  <UtilitySelect
                    provider={titled[0]}
                    settings={settings}
                    saving={saving}
                    describedBy="utility-help"
                    onSave={(patch) => void save(patch)}
                  />
                ) : undefined
              }
            >
              {titled.length === 1 && titled[0].utility_note && (
                <Note tone="warn" role="status">
                  {titled[0].utility_note}
                </Note>
              )}
              {titled.length > 1 &&
                titled.map((p) => (
                  <Fragment key={p.name}>
                    <Row id={`utility-${p.name}`} label={p.display_name} help={UTILITY_HELP}>
                      <UtilitySelect
                        provider={p}
                        settings={settings}
                        saving={saving}
                        describedBy={`utility-${p.name}-help`}
                        onSave={(patch) => void save(patch)}
                      />
                    </Row>
                    {p.utility_note && (
                      <Note tone="warn" role="status">
                        {p.utility_note}
                      </Note>
                    )}
                  </Fragment>
                ))}
            </Section>
          )
        )}
        <Section
          id="background-ai"
          title="Background AI"
          help="UAM's own AI calls on the Utility model: thread titles, suggested replies, and agent, skill and hook drafts. Each one costs AI credits. Every call is kept here for 30 days."
        >
          <Row
            id="retitle-threads"
            label="Retitle Threads as they change"
            help="Every third reply, the Decision model checks the title and the Utility model rewrites it when it no longer fits."
          >
            <Switch
              aria-label="Retitle Threads as they change"
              aria-describedby="retitle-threads-help"
              checked={!!settings.retitle_threads}
              disabled={saving}
              onCheckedChange={(retitle_threads) => void save({ retitle_threads })}
            />
          </Row>
          <BackgroundAI
            limitSetting={settings.utility_daily_limit}
            unlimited={!!settings.utility_unlimited}
            saving={saving}
            onSaveLimit={(utility_daily_limit) => save({ utility_daily_limit })}
            onSaveUnlimited={(utility_unlimited) => save({ utility_unlimited })}
            onPaused={setUtilityPaused}
            onPausedPurposes={onPausedPurposes}
          />
        </Section>
      </>
    ),
    copilot: (
      <>
        {accounts.map((p) => (
          <Section key={p.name} id={`account-${p.name}`} title={p.display_name}>
            <CopilotAccount provider={p} />
            {p.capabilities.cli_update && <CopilotCli provider={p} />}
          </Section>
        ))}
        {loaded && (
          <Section id="pipelines" title="Pipelines and reviews">
            <Row
              id="ci-fix-loop"
              label="Send failed pipelines back to the Thread"
              help="When the pipeline of a branch a Thread pushed fails, UAM sends the failed jobs and the end of their logs to that Thread as a new turn. GitHub Actions is checked with gh every minute, GitLab by the pipeline monitor. At most 2 rounds before your next message; none while the Thread is working, stopped, settled, over its budget or has your messages queued."
            >
              <Switch
                aria-label="Send failed pipelines back to the Thread"
                aria-describedby="ci-fix-loop-help"
                checked={!!settings.ci_fix_loop}
                disabled={saving}
                onCheckedChange={(ci_fix_loop) => void save({ ci_fix_loop })}
              />
            </Row>
            <Row
              id="review-feedback"
              label="Send review comments back to the Thread"
              help="When a Thread's branch has an open pull request or merge request, UAM sends new comments of its unresolved review threads, from people with write access to the repository, to that Thread as a new turn, each comment once; your own comments and pull requests from forks are left out. Checked every 2 minutes with gh or glab; none while the Thread is working, stopped, settled, over its budget or has your messages queued."
            >
              <Switch
                aria-label="Send review comments back to the Thread"
                aria-describedby="review-feedback-help"
                checked={!!settings.review_feedback}
                disabled={saving}
                onCheckedChange={(review_feedback) => void save({ review_feedback })}
              />
            </Row>
            <Row
              id="merge-when-green"
              label="Merge when green"
              help="UAM squash-merges a Thread's pull request or merge request into the default branch once it is mergeable with its required checks passed, no review thread is unresolved, no collaborator requested changes, and the Thread is idle with the request's head checked out. It merges as you would, pinned to that head: never forced, never as an admin, never past a rule. The conversation notes the merge."
            >
              <Switch
                aria-label="Merge when green"
                aria-describedby="merge-when-green-help"
                checked={!!settings.merge_when_green}
                disabled={saving}
                onCheckedChange={(merge_when_green) => void save({ merge_when_green })}
              />
            </Row>
          </Section>
        )}
      </>
    ),
    providers: loaded ? (
      <Section
        id="providers"
        title="Custom providers"
        help="Configure chat and decision endpoints, API keys and available models."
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
    ),
    'output-styles': loaded ? (
      <Section
        id="output-style"
        title="Output styles"
        help="How agents write their replies: tone, length, formatting. A style replaces Copilot's own style instructions rather than adding to them, so it costs only its own length in the context. New Threads use a change; a started Thread keeps the style it began with."
      >
        <OutputStyleSettings settings={settings} builtin={meta?.output_styles} saving={saving} onSave={save} />
      </Section>
    ) : (
      <PendingSection id="output-style" title="Output styles" label="Loading settings…" />
    ),
    uam: (
      <>
        {/* A service too old to report its binary has no card: nothing to show or restart. */}
        {meta?.service && (
          <Section id="uam" title="UAM">
            <UamService shown={visible.has('uam')} />
          </Section>
        )}
        {loaded && (
          <>
            <Section id="access" title="Access">
              {onLogout && (
                <Row id="logout" label="This browser" help="Log out ends this browser's sign-in to UAM.">
                  <Button variant="secondary" onClick={onLogout}>
                    <LogOut aria-hidden="true" />
                    Log out
                  </Button>
                </Row>
              )}
            </Section>
            <Section
              id="trusted-domains"
              title="Trusted domains"
              subtitle="Pages that agents make (published pages, opened HTML files and diagrams) can load images, fonts, scripts and data from these domains, and can send data to them. With no domains, those pages load only their own files."
            >
              <TrustedDomains
                domains={settings.trusted_domains ?? []}
                disabled={saving}
                onSave={(trusted_domains) => saveChecked({ trusted_domains })}
              />
            </Section>
          </>
        )}
      </>
    ),
    backups: loaded ? (
      <BackupsSettings
        enabled={!!settings.backups}
        onOpenPage={(id) => open(id)}
        page={(body) => (
          <Section id="backups" title="Backups" subtitle={BACKUPS_SUBTITLE}>
            {body}
          </Section>
        )}
      />
    ) : (
      <PendingSection id="backups" title="Backups" label="Loading settings…" />
    ),
    'session-stats': (
      <Section
        id="session-stats"
        title="Session stats"
        help="Counts from every Copilot session on this server: prompts, turns, tools, stops, failures and permission prompts. No prompt or reply text is read into it. Take a screenshot to share it."
      >
        <SessionStatsSettings />
      </Section>
    ),
    browser: (
      <Section id="browser" title="Appearance & alerts">
        <NotifyRow />
        <Row id="theme" label="Theme" help="Match system follows your OS's light or dark setting as it changes.">
          <Segmented
            aria-labelledby="theme-label"
            aria-describedby="theme-help"
            className={SETTINGS_SEGMENTS}
            value={theme}
            onValueChange={(v) => {
              setTheme(v as Theme);
              saveTheme(v as Theme);
            }}
            items={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'system', label: 'Match system' },
            ]}
          />
        </Row>
        <Row
          id="motion"
          label="Motion"
          help="Minimal animates only the live status, even with system motion reduced. It pauses under load. Match system follows your device. Always on enables all effects. Off disables animation."
        >
          <Segmented
            aria-labelledby="motion-label"
            aria-describedby="motion-help"
            className={SETTINGS_SEGMENTS}
            value={motion}
            onValueChange={(v) => {
              setMotion(v as Motion);
              saveMotion(v as Motion);
            }}
            items={motionItems}
          />
        </Row>
      </Section>
    ),
  };
  return (
    <FieldHelpProvider>
      <div ref={paneRef} className={cn('flex min-h-0 flex-1 flex-col', 'animate-rise')}>
        <header className={VIEW_BAR} data-scrolled={((wide || shown) && scrolled) || undefined}>
          <div className={BAR_BOX}>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {!wide && current ? (
                <>
                  <Tip label="All settings">
                    <Button
                      ref={back}
                      size="icon-md"
                      aria-label="All settings"
                      className="-ml-1 text-muted"
                      onClick={() => {
                        returnTo.current = current.id;
                        setPage(null);
                      }}
                    >
                      <ChevronLeft />
                    </Button>
                  </Tip>
                  <h1 className="min-w-0 truncate text-title text-ink">
                    {uamText(current.label)}
                    <span className="sr-only"> · Settings</span>
                  </h1>
                </>
              ) : (
                <h1 className="shrink-0 text-title text-ink">Settings</h1>
              )}
            </div>
            {saving && <Spinner className="shrink-0" />}
            <Tip label="Close settings">
              <Button size="icon-md" aria-label="Close settings" className="text-muted" onClick={onClose}>
                <X />
              </Button>
            </Tip>
          </div>
        </header>
        <div className="flex min-h-0 flex-1">
          {(wide || !shown) && (
            <SettingsRail
              pages={matches}
              results={results}
              current={railCurrent}
              query={query}
              onQuery={(value) => {
                setJump(undefined);
                setQuery(value);
              }}
              onOpen={open}
              attention={attention}
              summary={summary}
              list={!wide}
            />
          )}
          {/* Mounted under the phone's list too: hidden cards keep their forms, and Background AI keeps reading today's state for the rail. */}
          <div
            ref={scrollArea}
            onBlur={(e) => {
              if (e.target.hasAttribute('data-setting-match')) setJump(undefined);
            }}
            hidden={!shown && !wide}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-gutter:stable] [&_[data-setting-match]]:outline-2 [&_[data-setting-match]]:outline-offset-4 [&_[data-setting-match]]:outline-focus"
          >
            <ScrollSentinel sentinelRef={sentinel} />
            <div
              className={cn(
                'flex w-full min-w-0 flex-col py-4',
                wide ? 'px-4 md:pr-6 md:pl-2' : 'px-4 md:px-6',
                searching ? 'gap-6' : 'gap-4',
                !wide && !searching && '[&_[data-page-title]]:hidden',
              )}
            >
              {searching && visible.size === 0 && <Note role="status">No setting matches “{query.trim()}”.</Note>}
              {pages.map((p) => {
                const on = visible.has(p.id);
                if (!pageMounted(p.id, on, visited)) return null;
                return (
                  <PageSlot key={p.id} page={p} on={on} searching={searching} line={pageLine(p)} onOpen={open}>
                    {cards[p.id]}
                  </PageSlot>
                );
              })}
              {error && (
                <div ref={errorNote} tabIndex={-1} className="outline-hidden">
                  <Note tone="error" role="alert">
                    {error}
                  </Note>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </FieldHelpProvider>
  );
}
