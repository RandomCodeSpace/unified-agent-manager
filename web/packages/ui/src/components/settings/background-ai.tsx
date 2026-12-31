// Background AI: UAM's own calls on the Utility and the Decision model, how many a day may have, and their log.
import { Heading, Row, SettingGroup, Tag } from '@nodaic/ui';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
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
import { Note, Skeleton, useApp } from '../common';
import { choiceLabel } from '../TaskDefaults';
import { TaskList } from '../taskActions';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import {
  CatalogError,
  Fault,
  NumberRow,
  Page,
  Refusal,
  SettingRow,
  SwitchRow,
  type AddSetting,
  type Catalog,
  type SearchSources,
  ClosedLine,
} from './parts';
import { useRows } from './save';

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
    <li>
      <Row
        mark={<span className="text-caption text-muted tabular-nums">{clockText(call.at)}</span>}
        wrap="all"
        detail={meta && <span className="tabular-nums">{meta}</span>}
        end={
          outcome && (
            <Tag variant="plain" tone={call.outcome === 'error' ? 'danger' : 'warning'}>
              {outcome}
            </Tag>
          )
        }
        below={
          call.outcome === 'error' &&
          call.reason && <span className="text-caption text-error [overflow-wrap:anywhere]">{call.reason}</span>
        }
        onClick={task && (() => openTask(task.id))}
      >
        <span className="font-medium">{purposeLabel(call.purpose)}</span>{' '}
        <span className={task ? 'ml-1.5' : 'ml-1.5 text-muted'}>
          {task ? taskName(task) : (project?.name ?? (call.task_id ? 'A removed thread' : ''))}
        </span>
      </Row>
    </li>
  );
}

/**
 * Today's count and the log. The log is read only while it is open: closed, one call keeps today's count current. Older
 * calls load page by page. `limit` is the saved one: a change of it reads today again.
 */
function useCalls(limit: Settings['utility_daily_limit'], onToday: (today: UtilityLog['today']) => void) {
  const api = useApi();
  const [log, setLog] = useState<UtilityLog | null>(null);
  const [calls, setCalls] = useState<UtilityCall[]>([]);
  const [next, setNext] = useState<number | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const [open, setOpen] = useState(false);
  const [logRead, setLogRead] = useState(false);
  const shown = useRef<{ calls: UtilityCall[]; next: number | undefined }>({ calls: [], next: undefined });
  const [reads, setReads] = useState(0);
  const apply = useCallback(
    (page: UtilityLog, withCalls: boolean) => {
      if (withCalls) {
        shown.current = mergeCalls(shown.current.calls, shown.current.next, page.calls, page.next);
        setCalls(shown.current.calls);
        setNext(shown.current.next);
        setLogRead(true);
      }
      setLog(page);
      onToday(page.today);
      setError(null);
    },
    [onToday],
  );
  useEffect(() => {
    let current = true;
    const read = () =>
      (open ? api.utility() : api.utility(undefined, 1)).then(
        (page) => current && apply(page, open),
        (e: unknown) => current && setError(describeError(e)),
      );
    void read();
    const reread = () => document.visibilityState === 'visible' && void read();
    const timer = window.setInterval(reread, REFRESH_MS);
    document.addEventListener('visibilitychange', reread);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reread);
    };
  }, [apply, limit, reads, open, api]);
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
  const refresh = () => setReads((n) => n + 1);
  return { log, calls, more: next !== undefined, error, older, loadOlder, open, setOpen, logRead, refresh };
}

/** Why no call goes out, or which ones wait, with the one step that helps. */
function Paused({ today }: Readonly<{ today: UtilityLog['today'] }>) {
  if (today.paused)
    return (
      <Fault
        tone="warning"
        role="status"
        title={
          today.limit === 0
            ? 'Background AI is off: the daily limit is 0'
            : `Paused until ${resumeText(today.resets_at)}: ${today.calls} of ${today.limit} calls are used`
        }
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => document.querySelector<HTMLElement>('[data-setting="utility-limit"] input')?.focus()}
          >
            Raise the limit
          </Button>
        }
      >
        New threads keep their first message as the title. Suggested replies, settle checks and all other calls wait.
      </Fault>
    );
  if (today.paused_purposes?.length)
    return (
      <Fault
        tone="warning"
        role="status"
        title={`Paused until ${resumeText(today.resets_at)}: ${today.paused_purposes.map(purposeLabel).join(', ')}`}
      >
        The Utility model gave answers that UAM could not use. The log below lists them.
      </Fault>
    );
  return null;
}

function Log({
  calls: { log, calls, more, older, loadOlder, open, setOpen, logRead },
}: Readonly<{ calls: ReturnType<typeof useCalls> }>) {
  const today = log?.today;
  const days = new Map(log?.days.map((d) => [d.day, d]));
  return (
    <ClosedLine
      title="Log of the last 30 days"
      holds={
        today && (
          <span className="tabular-nums">
            {today.unlimited ? `${today.calls} calls today, no limit` : `${today.calls} of ${today.limit} calls today`}
          </span>
        )
      }
      open={open}
      onOpenChange={setOpen}
    >
      {open && (
        <div className="flex flex-col gap-1">
          <Note>
            Newest first. Tokens marked ≈ are estimated from the characters; the others are what the provider reported.
          </Note>
          {!logRead && <Skeleton label="Loading the log…" rows={3} className="gap-3 pt-2" />}
          {logRead && calls.length === 0 && <Note>No Background AI calls in the last 30 days.</Note>}
          {byDay(calls).map((group) => {
            const totals = days.get(group.day);
            const label = dayLabel(group.day, today?.day ?? '');
            return (
              <section key={group.day} aria-label={label} className="flex flex-col pt-2">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <Heading level={3} size="s">
                    {label}
                  </Heading>
                  {totals && <span className="text-caption text-muted tabular-nums">{dayText(totals)}</span>}
                </div>
                <ul className="flex flex-col">
                  {group.calls.map((c) => (
                    <CallRow key={c.id} call={c} />
                  ))}
                </ul>
              </section>
            );
          })}
          {more && (
            <Button variant="secondary" className="self-start" loading={older} onClick={() => void loadOlder()}>
              Show older calls
            </Button>
          )}
        </div>
      )}
    </ClosedLine>
  );
}

/** The Utility model of one provider: Cheapest (the default), None, then its visible models with their prices. */
function UtilityRow({ provider: p, only }: Readonly<{ provider: ProviderInfo; only: boolean }>) {
  const { settings } = useApp();
  const { save } = useRows();
  const id = `utility-model-${p.name}`;
  const current = settings.title_model?.[p.name] ?? '';
  const choices = modelChoices(p.models, settings.hidden_models?.[p.name], current === UTILITY_NONE ? '' : current);
  const cost = (m: Model) => (p.capabilities.usage ? modelCostLine(m) : '');
  const cheapest = p.models.find((m) => m.id === p.cheapest_model);
  return (
    <SettingRow
      id={id}
      title={only ? 'Utility model' : `Utility model of ${p.display_name}`}
      help={
        <>
          Writes titles, suggested replies and notes. Also investigates failed GitLab pipelines.
          {p.utility_note && <Note tone="warn">{p.utility_note}</Note>}
        </>
      }
      more="It also writes branch names for messages in another alphabet. Calls use the lowest supported reasoning effort. Left as Cheapest, or when the chosen model can no longer be used, the cheapest model is asked; a thread's own model is asked only when no model is priced. None makes no such calls: a new thread then keeps its first message as the title."
    >
      <Select
        className="sm:w-60"
        value={current}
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
        // The service changes only the providers that are named.
        onValueChange={(choice) => void save(id, { title_model: { ...settings.title_model, [p.name]: choice } })}
      />
    </SettingRow>
  );
}

/** The Decision model's choices: the account's own, each provider's, and the custom models with that role. */
function decisionItems(providers: ProviderInfo[], settings: Settings) {
  const active = settings.decision_model ?? '';
  const first = providers.find((p) => p.available && p.capabilities.decision_model);
  const items = [
    { value: '', label: first ? `Account default, ${first.capabilities.decision_model}` : 'Account default' },
    ...providers.flatMap((p) =>
      (p.capabilities.decision_models ?? []).map((m) => ({
        value: `${p.name}/${m.id}`,
        label: `${p.display_name}, ${m.name}`,
        disabled: !p.available,
      })),
    ),
    ...(settings.custom_models ?? [])
      .filter((m) => m.role)
      .map((m) => ({
        value: `custom:${m.name}/${m.model_id}`,
        label: `${m.name}, ${m.display_name || m.model_id}`,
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

/** The providers whose models can be the Utility model. */
const titledProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.titles);

export function searchBackgroundAI(add: AddSetting, { settings, meta }: SearchSources) {
  const titled = titledProviders(meta);
  for (const p of titled) {
    const choice = settings.title_model?.[p.name] ?? '';
    add(
      'background',
      `utility-model-${p.name}`,
      titled.length === 1 ? 'Utility model' : `Utility model of ${p.display_name}`,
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
    'background',
    'decision-model',
    'Decision model',
    'settle checks title ci failure classification project icon',
    decisions.find((d) => d.value === (settings.decision_model ?? ''))?.label,
    decisions.map((d) => d.label),
  );
  add('background', 'utility-limit', 'Daily limit', 'calls budget credits no unlimited');
  const retitle = 'title rename decision';
  add('background', 'retitle-threads', 'Retitle threads as they change', retitle, !!settings.retitle_threads);
}

export function BackgroundAIPage({ onToday }: Readonly<{ onToday: (today: UtilityLog['today']) => void }>) {
  const { settings, meta, metaError } = useApp();
  const { save } = useRows();
  const calls = useCalls(settings.utility_daily_limit, onToday);
  const { log, error, refresh } = calls;
  const providers = meta?.providers ?? [];
  const titled = titledProviders(meta);
  const problem = decisionProblem(providers, settings);
  return (
    <Page>
      {log && <Paused today={log.today} />}
      <CatalogError />
      <SettingGroup title="Calls" detail="UAM's own AI calls. Each one costs AI credits.">
        {log && (
          <NumberRow
            id="utility-limit"
            title="Daily limit"
            help="0 turns Background AI off. Empty means no limit."
            more="The count starts again at midnight on the server."
            empty="No limit"
            value={log.today.unlimited ? null : log.today.limit}
            onSave={async (utility_daily_limit) => {
              const saved = await save('utility-limit', { utility_daily_limit });
              refresh();
              return saved;
            }}
          />
        )}
        {!log && !error && <Skeleton label="Loading Background AI…" rows={1} />}
        {titled.map((p) => (
          <UtilityRow key={p.name} provider={p} only={titled.length === 1} />
        ))}
        {!meta && !metaError ? (
          <Skeleton label="Loading the model catalog…" rows={2} />
        ) : (
          <SettingRow
            id="decision-model"
            title="Decision model"
            help={
              <>
                Checks titles and finished threads, names what failed in a pipeline and picks project icons.
                {problem && (
                  <Note tone="warn">
                    It does not answer: {problem}. The names of failures and the settle checks wait. Project icons use a
                    local choice.
                  </Note>
                )}
              </>
            }
            more="What it gets: a summary of the thread for a title, the last messages of a finished thread, the end of the log of a failed job, or the project name for an icon when no local one is found."
          >
            <Select
              className="sm:w-60"
              items={decisionItems(providers, settings)}
              value={settings.decision_model ?? ''}
              onValueChange={(decision_model) => void save('decision-model', { decision_model })}
            />
          </SettingRow>
        )}
        <SwitchRow
          id="retitle-threads"
          title="Retitle threads as they change"
          help="Checks the title at every third reply and writes it again when it no longer fits."
          on={!!settings.retitle_threads}
          patch={(retitle_threads) => ({ retitle_threads })}
        />
      </SettingGroup>
      {error && <Refusal text={`Could not read Background AI: ${error}`} again={refresh} />}
      <Log calls={calls} />
    </Page>
  );
}
