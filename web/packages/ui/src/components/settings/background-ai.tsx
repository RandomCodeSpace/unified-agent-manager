import { Fragment, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  taskName,
  type Model,
  type ProviderInfo,
  type Settings,
  type UtilityCall,
  type UtilityLog,
} from '../../api';
import { modelCostLine, formatCredits } from '../../lib/cost';
import { UTILITY_NONE, cheapestLabel, modelChoices } from '../../lib/models';
import {
  byDay,
  clockText,
  dayLabel,
  dayText,
  durationText,
  mergeCalls,
  modelText,
  outcomeLabel,
  purposeLabel,
  resumeText,
  sizeText,
  tokenText,
} from '../../lib/utility';
import { cn } from '../../lib/cn';
import { useApp, Note, Num, Skeleton } from '../common';
import { choiceLabel, Row } from '../TaskDefaults';
import { TaskList } from '../taskActions';
import { Select } from '../ui/select';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { Collapse } from '../ui/collapse';
import { HelpTip } from '../ui/tooltip';
import {
  CatalogError,
  PendingSection,
  Section,
  SwitchRow,
  NumberRow,
  type AddSetting,
  type Catalog,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** How often the open section reads today's count and the newest calls again. */
const REFRESH_MS = 15000;

function CallRow({ call }: Readonly<{ call: UtilityCall }>) {
  const { sessions, projects, openTask } = useContext(TaskList);
  const task = call.task_id ? sessions.find((s) => s.id === call.task_id) : undefined;
  const project = call.project_id ? projects.find((p) => p.id === call.project_id) : undefined;
  const outcome = outcomeLabel(call);
  const ran = call.outcome !== 'skipped';
  const meta = [
    modelText(call),
    ran && sizeText(call),
    ran && tokenText(call),
    ran && durationText(call.duration_ms),
    call.credits ? `${formatCredits(call.credits)} credits` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="flex min-w-0 flex-col gap-0.5 py-2">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-caption text-muted tabular-nums">{clockText(call.at)}</span>
        <span className="shrink-0 text-ui font-medium text-ink">{purposeLabel(call.purpose)}</span>
        <span className="flex min-w-0 flex-1">
          {task ? (
            <Button
              size="sm"
              variant="subtle"
              className="h-auto max-w-full min-w-0 px-1 py-0 text-ui text-body pointer-coarse:after:-inset-y-3.5"
              title="Open the thread"
              onClick={() => openTask(task.id)}
            >
              <span className="truncate">{taskName(task)}</span>
            </Button>
          ) : (
            <span className="min-w-0 truncate text-ui text-muted">
              {project?.name ?? (call.task_id ? 'A removed thread' : '')}
            </span>
          )}
        </span>
        {outcome && <Chip tone={call.outcome === 'error' ? 'error' : 'warning'}>{outcome}</Chip>}
      </div>
      {meta && <span className="min-w-0 text-caption text-muted tabular-nums [overflow-wrap:anywhere]">{meta}</span>}
      {call.outcome === 'error' && call.reason && (
        <span className="min-w-0 text-caption text-error [overflow-wrap:anywhere]">{call.reason}</span>
      )}
    </li>
  );
}

/**
 * Settings → Background AI: UAM's own calls on the Utility model (titles, suggested replies), today's
 * count against the daily limit, the limit, and the log grouped by server-local day with each day's totals. The log
 * starts collapsed and is read only while open (closed, a one-call page keeps today's count current). Older calls
 * load page by page, so every call kept stays reachable.
 */
export function BackgroundAI({
  onScreen,
  limitSetting,
  saving,
  onSaveLimit,
  onPaused,
  onPausedPurposes,
}: Readonly<{
  /** Its page is the one Settings shows: only then is it read again and again. */ onScreen: boolean;
  /** The saved limit; a change of it reads today's count again. */ limitSetting?: number | null;
  saving: boolean;
  onSaveLimit: (limit: number | null) => Promise<unknown>;
  /** Today's calls are paused at the limit, as last read (Settings marks the page). */ onPaused?: (
    paused: boolean,
  ) => void;
  /** The purposes paused after unusable answers and when they resume, as last read. */ onPausedPurposes?: (
    purposes: string[],
    resetsAt: string,
  ) => void;
}>) {
  const api = useApi();
  const [log, setLog] = useState<UtilityLog | null>(null);
  const paused = !!log?.today.paused;
  useEffect(() => onPaused?.(paused), [paused, onPaused]);
  const pausedPurposes = log?.today.paused_purposes?.join(',') ?? '';
  const resetsAt = log?.today.resets_at ?? '';
  useEffect(
    () => onPausedPurposes?.(pausedPurposes ? pausedPurposes.split(',') : [], resetsAt),
    [pausedPurposes, resetsAt, onPausedPurposes],
  );
  const [calls, setCalls] = useState<UtilityCall[]>([]);
  const [next, setNext] = useState<number | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const [open, setOpen] = useState(false);
  const [logRead, setLogRead] = useState(false);
  const shown = useRef<{ calls: UtilityCall[]; next: number | undefined }>({ calls: [], next: undefined });

  // Bumped to read again at once: Retry, a saved limit.
  const [reads, setReads] = useState(0);
  const refresh = () => setReads((n) => n + 1);
  const apply = useCallback((page: UtilityLog, withCalls: boolean) => {
    if (withCalls) {
      shown.current = mergeCalls(shown.current.calls, shown.current.next, page.calls, page.next);
      setCalls(shown.current.calls);
      setNext(shown.current.next);
      setLogRead(true);
    }
    setLog(page);
    setError(null);
  }, []);

  useEffect(() => {
    let current = true;
    const read = () =>
      (open ? api.utility() : api.utility(undefined, 1))
        .then((page) => {
          if (current) apply(page, open);
        })
        .catch((e: unknown) => {
          if (current) setError(describeError(e));
        });
    void read();
    // Off screen (another page of Settings, a hidden tab) one read is enough, until it shows again.
    if (!onScreen) return () => void (current = false);
    const reread = () => document.visibilityState === 'visible' && void read();
    const timer = window.setInterval(reread, REFRESH_MS);
    document.addEventListener('visibilitychange', reread);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reread);
    };
  }, [apply, limitSetting, reads, open, onScreen, api]);

  async function loadOlder() {
    if (next === undefined) return;
    setOlder(true);
    try {
      const page = await api.utility(next);
      shown.current = { calls: [...shown.current.calls, ...page.calls.filter((c) => c.id < next)], next: page.next };
      setCalls(shown.current.calls);
      setNext(page.next);
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setOlder(false);
    }
  }

  if (!log) {
    return error ? (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not load Background AI: {error}</span>
        <Button size="sm" variant="secondary" onClick={refresh}>
          Retry
        </Button>
      </Note>
    ) : (
      <Skeleton label="Loading Background AI…" rows={3} />
    );
  }

  const today = log.today;
  const days = new Map(log.days.map((d) => [d.day, d]));
  const fraction = today.limit > 0 ? Math.min(1, today.calls / today.limit) : 1;
  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-title text-ink tabular-nums">
            <Num value={today.calls} />
            {!today.unlimited && (
              <>
                {' '}
                of <Num value={today.limit} />
              </>
            )}
          </span>
          <span className="text-caption text-muted">
            {today.unlimited ? 'calls today · no daily limit' : 'calls today'}
          </span>
        </div>
        {!today.unlimited && (
          <div
            role="meter"
            aria-label="Background AI calls today"
            aria-valuemin={0}
            aria-valuemax={today.limit}
            aria-valuenow={Math.min(today.calls, today.limit)}
            className="h-1.5 w-full max-w-md overflow-hidden rounded-xs bg-sunken shadow-well"
          >
            <div
              className={today.paused ? 'h-full origin-left bg-warning' : 'h-full origin-left bg-success'}
              style={{ transform: `scaleX(${fraction})` }}
            />
          </div>
        )}
        {today.paused && (
          <Note tone="warn" role="status" className="max-w-3xl">
            {today.limit === 0
              ? 'Background AI is off. New threads keep their first message as the title, and other background AI calls are skipped. Set a daily limit above 0 to turn it on.'
              : `Background AI is paused until tomorrow (${resumeText(today.resets_at)}). Until then new threads keep their first message as the title, and other background AI calls are skipped. Raise the limit to resume now.`}
          </Note>
        )}
        {!!today.paused_purposes?.length && (
          <Note tone="warn" role="status" className="max-w-3xl">
            {`Paused until tomorrow (${resumeText(today.resets_at)}) after repeated unusable answers: ${today.paused_purposes.map(purposeLabel).join(', ')}.`}
          </Note>
        )}
      </div>
      <NumberRow
        id="utility-limit"
        name="Daily limit"
        label="Daily limit (calls)"
        help="0 turns Background AI off. Leave it empty for no limit. The count starts again at midnight on the server."
        empty="No limit"
        value={today.unlimited ? null : today.limit}
        disabled={saving}
        onSave={(limit) => onSaveLimit(limit).then(refresh)}
      />
      <div className="flex flex-col gap-1">
        {error && (
          <Note tone="error" role="alert">
            Could not refresh Background AI: {error}
          </Note>
        )}
        <div className="flex items-center gap-1">
          <Button
            variant="subtle"
            className="-ml-3 self-start text-muted"
            aria-expanded={open}
            aria-controls="utility-log"
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronRight className={cn('transition-transform duration-120 ease-app', open && 'rotate-z-90')} />
            {open ? 'Hide log' : 'Show log'}
          </Button>
          <HelpTip label="Background AI log">
            Newest first. Tokens marked ≈ are estimated from the characters; the others are what the provider reported.
          </HelpTip>
        </div>
        <Collapse open={open}>
          <div id="utility-log" className="flex flex-col gap-1">
            {!logRead && <Skeleton label="Loading the log…" rows={3} className="pt-2" />}
            {logRead && calls.length === 0 && <Note>No Background AI calls in the last 30 days.</Note>}
            {byDay(calls).map((group) => {
              const totals = days.get(group.day);
              const label = dayLabel(group.day, today.day);
              return (
                <section key={group.day} aria-label={label} className="flex flex-col pt-2">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <h3 className="text-ui font-medium text-ink">{label}</h3>
                    {totals && <span className="text-caption text-muted tabular-nums">{dayText(totals)}</span>}
                  </div>
                  <ul className="flex flex-col pl-3">
                    {group.calls.map((c) => (
                      <CallRow key={c.id} call={c} />
                    ))}
                  </ul>
                </section>
              );
            })}
            {next !== undefined && (
              <Button
                size="lg"
                variant="secondary"
                className="self-start"
                loading={older}
                onClick={() => void loadOlder()}
              >
                Show older calls
              </Button>
            )}
          </div>
        </Collapse>
      </div>
    </>
  );
}

const UTILITY_NOTE =
  'Writes titles, suggested replies, notes and, for messages in another alphabet, branch names. Also investigates failed GitLab pipelines.';
const UTILITY_HELP =
  "Calls use the lowest supported reasoning effort. Left as Cheapest, or when the chosen model can no longer be used, the cheapest model is asked; a thread's own model is asked only when no model is priced. None makes no such calls: a new thread then keeps its first message as the title.";
const DECISION_NOTE =
  'Checks titles and finished threads, names what failed in a GitLab pipeline and picks Project icons. In Assisted, it also checks whether a spec step left a question for you.';
const DECISION_HELP =
  "What it gets: a summary of the thread for a title, the last messages of a finished thread, the agent's last reply after a spec step, the end of the log of a failed job, or the Project name for an icon when no local one is found.";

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

/** The Decision model's choices: the account's own, each provider's, and the custom models with that role. */
function decisionItems(providers: ProviderInfo[], settings: Settings) {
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
  return items;
}

/** Why no Decision model answers while the account's default is chosen; undefined while one does. */
function decisionProblem(providers: ProviderInfo[], settings: Settings): string | undefined {
  if (settings.decision_model || providers.some((p) => p.available && p.capabilities.decision_model)) return undefined;
  return providers.find((p) => p.capabilities.decision_unavailable)?.capabilities.decision_unavailable;
}

/** The Utility model's name for a provider's choice: None, a model by ID (its name when the catalog lists it), or Cheapest. */
function utilityModelName(utility: ProviderInfo, choice: string): string {
  if (choice === UTILITY_NONE) return 'None';
  if (choice) return utility.models.find((m) => m.id === choice)?.name ?? choice;
  return cheapestLabel(utility);
}

/** The Utility model that answers now: the chosen one, else the cheapest by name. */
export function utilityModelInUse(utility: ProviderInfo, settings: Settings): string {
  const choice = settings.title_model?.[utility.name] || utility.cheapest_model;
  return choice ? utilityModelName(utility, choice) : 'none priced';
}

/** The providers whose models can be the Utility model. */
export const titledProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.titles);

export function searchBackgroundAI(add: AddSetting, { settings, meta }: SearchSources) {
  for (const p of titledProviders(meta)) {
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
  const decisions = decisionItems(meta?.providers ?? [], settings);
  add(
    'background-ai',
    'decision-model',
    'Decision model',
    'settle checks title ci failure classification project icon spec step',
    decisions.find((d) => d.value === (settings.decision_model ?? ''))?.label,
    decisions.map((d) => d.label),
  );
  add('background-ai', 'utility-limit-input', 'Daily limit (calls)', 'budget credits no unlimited');
  add(
    'background-ai',
    'retitle-threads',
    'Retitle threads as they change',
    'title rename decision',
    !!settings.retitle_threads,
  );
}

export function BackgroundAIPage({
  onScreen,
  saving,
  save,
  onPaused,
  onPausedPurposes,
}: Readonly<
  Pick<SettingsSave, 'saving' | 'save'> & {
    onScreen: boolean;
    onPaused: (paused: boolean) => void;
    onPausedPurposes: (purposes: string[], resetsAt: string) => void;
  }
>) {
  const { settings, meta, metaError, loaded } = useApp();
  if (!loaded) return <PendingSection id="background-ai" title="Background AI" label="Loading settings…" />;
  const providers = meta?.providers ?? [];
  const titled = titledProviders(meta);
  const problem = decisionProblem(providers, settings);
  return (
    <Section
      id="background-ai"
      title="Background AI"
      help="UAM's own AI calls. Each one costs AI credits. The log keeps every call for 30 days."
    >
      <CatalogError />
      {!meta && !metaError ? (
        <Skeleton label="Loading the model catalog…" rows={2} />
      ) : (
        <>
          {titled.map((p) => (
            <Fragment key={p.name}>
              <Row
                id={`utility-${p.name}`}
                label={titled.length === 1 ? 'Utility model' : `Utility model · ${p.display_name}`}
                note={UTILITY_NOTE}
                help={UTILITY_HELP}
              >
                <UtilitySelect
                  provider={p}
                  settings={settings}
                  saving={saving}
                  describedBy={`utility-${p.name}-note utility-${p.name}-help`}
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
          <Row id="decision" label="Decision model" note={DECISION_NOTE} help={DECISION_HELP}>
            <Select
              id="decision-model"
              aria-label="Decision model"
              aria-describedby="decision-note decision-help"
              items={decisionItems(providers, settings)}
              value={settings.decision_model ?? ''}
              disabled={saving}
              onValueChange={(decision_model) => void save({ decision_model })}
            />
          </Row>
          {problem && (
            <Note tone="warn">
              Decision API unavailable: {problem}. CI failure classification and settle checks need a decision model.
              Project icons use a local choice.
            </Note>
          )}
        </>
      )}
      <SwitchRow
        id="retitle-threads"
        label="Retitle threads as they change"
        help="Every third reply, the Decision model checks the title and the Utility model rewrites it when it no longer fits."
        checked={!!settings.retitle_threads}
        disabled={saving}
        onChange={(retitle_threads) => void save({ retitle_threads })}
      />
      <BackgroundAI
        onScreen={onScreen}
        limitSetting={settings.utility_daily_limit}
        saving={saving}
        onSaveLimit={(utility_daily_limit) => save({ utility_daily_limit })}
        onPaused={onPaused}
        onPausedPurposes={onPausedPurposes}
      />
    </Section>
  );
}
