import { CornerDownRight } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { describeError, type ConfigurationDefinition, type Settings, type SpecTool } from '../../api';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { SPEC_TOOL_LABEL, STEP_AGENT_ROWS } from '../../lib/spec';
import { Select, type SelectOption } from '../ui/select';

/** Where Copilot found an agent, as its chip says. */
const SOURCE: Record<string, string> = {
  user: 'User',
  plugin: 'Plugin',
  remote: 'Remote',
  project: 'Project',
  inherited: 'Inherited',
};

const COPILOT_DECIDES = 'Copilot decides';

/** The sources of a Project's own agents, which only its own rows may name. */
const OWN_SOURCES = new Set(['project', 'inherited']);

/** The provider whose agents a step can go to: the one new Threads start with. */
export function stepAgentProvider(settings: Settings): string {
  return settings.task_defaults?.provider || 'copilot';
}

/** The agents a step can be mapped to, for a Project or, with null, outside one; null while loading. */
export function useStepAgentChoices(on: boolean, project: string | null, provider: string) {
  const api = useApi();
  const [agents, setAgents] = useState<ConfigurationDefinition[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    api.stepAgents(project, provider).then(
      (r) => live && (setAgents(r.agents), setError(null)),
      (e) => live && setError(`Could not list agents: ${describeError(e)}`),
    );
    return () => {
      live = false;
    };
  }, [api, on, project, provider]);
  return { agents, error };
}

/**
 * A step's new agent in a mapping: Settings (no `base`) keeps an agent and drops Copilot decides; a Project's rows
 * keep only what differs from Settings, so picking the Settings value makes the row follow Settings again.
 */
export function pickStepAgent(
  value: Record<string, string>,
  key: string,
  id: string,
  base?: Record<string, string>,
): Record<string, string> {
  const next = { ...value };
  if (base ? id === (base[key] ?? '') : !id) delete next[key];
  else next[key] = id;
  return next;
}

/** How many of a Project's rows differ from Settings. */
export function stepAgentsDiffer(value: Record<string, string>, base: Record<string, string>): number {
  return Object.keys(value).filter((k) => value[k] !== (base[k] ?? '')).length;
}

function AgentName({ id, agents }: Readonly<{ id: string; agents: ConfigurationDefinition[] }>) {
  const agent = agents.find((a) => a.id === id);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <code className="truncate rounded-xs bg-tint-well px-1 font-mono text-code-sm text-ink">{agent?.name ?? id}</code>
      {agent && SOURCE[agent.source] && (
        <span className="shrink-0 rounded-xs bg-fill-strong px-1 text-caption text-muted">{SOURCE[agent.source]}</span>
      )}
    </span>
  );
}

/**
 * The step agents table (rsa D): one row per guided step of each of `tools`, picking an agent or Copilot decides.
 * Without `base` it is Settings → SDD's. With `base` (the Settings mapping) it is a Project's: a row that follows
 * Settings shows the Settings value in grey, a changed row is plain with a dot. An agent Copilot no longer lists
 * shows as missing, which the service treats as Copilot decides.
 */
export function StepAgentsTable({
  id,
  tools,
  agents,
  value,
  base,
  disabled,
  onChange,
}: Readonly<{
  id: string;
  tools: SpecTool[];
  /** The agents Copilot lists; null while loading, when no agent reads as missing. */
  agents: ConfigurationDefinition[] | null;
  value: Record<string, string>;
  base?: Record<string, string>;
  disabled?: boolean;
  onChange: (next: Record<string, string>) => void;
}>) {
  const listed = agents ?? [];
  return (
    // The agent selects fill one fixed column, over Settings' rule that fits each select to its text.
    <div
      role="table"
      aria-label="Step agents"
      data-step-agents-table=""
      className="grid min-w-0 grid-cols-[minmax(6rem,9rem)_minmax(0,20rem)] [&_[role=row]_button[role=combobox]]:w-full [&_[role=row]_button[role=combobox]]:max-w-none"
    >
      <div role="row" className="contents">
        <span role="columnheader" className="pb-1 text-caption font-medium text-muted">
          Step
        </span>
        <span role="columnheader" className="pb-1 text-caption font-medium text-muted">
          Agent
        </span>
      </div>
      {tools.map((tool) => (
        <Fragment key={tool}>
          <div role="row" className="col-span-2 pt-2 pb-1">
            <span role="rowheader" className="text-caption font-semibold text-body">
              {SPEC_TOOL_LABEL[tool]}
            </span>
          </div>
          {STEP_AGENT_ROWS.filter((r) => r.tool === tool).map((row) => {
            const own = Object.hasOwn(value, row.key);
            const picked = (own ? value[row.key] : base?.[row.key]) ?? '';
            // As stepAgentsDiffer: a Project row that picks what Settings picks follows Settings.
            const changed = !!base && own && value[row.key] !== (base[row.key] ?? '');
            const follows = !!base && !changed;
            // A Settings value names no Project agent: the service resolves it outside the Project only.
            const missing =
              !!picked && !!agents && !listed.some((a) => a.id === picked && (changed || !OWN_SOURCES.has(a.source)));
            const items: SelectOption[] = [
              { value: '', label: COPILOT_DECIDES },
              ...listed.map((a) => ({ value: a.id, label: a.name, description: SOURCE[a.source] ?? a.source })),
              ...(picked && !listed.some((a) => a.id === picked)
                ? [{ value: picked, label: picked, hidden: true }]
                : []),
            ];
            const selectId = `${id}-${row.key.replaceAll('.', '-')}`;
            return (
              <div
                key={row.key}
                role="row"
                data-step-agent={row.key}
                className="col-span-2 grid grid-cols-subgrid items-center border-b border-hairline py-1"
              >
                <div role="rowheader" className="min-w-0">
                  <label
                    htmlFor={selectId}
                    className={cn(
                      'flex min-w-0 items-center gap-1.5 text-ui',
                      row.kind && 'pl-3 text-body',
                      changed ? 'font-semibold text-ink' : 'text-ink',
                    )}
                  >
                    {row.kind && <CornerDownRight aria-hidden="true" className="size-3.5 shrink-0 text-muted" />}
                    <span className="truncate">{row.label}</span>
                    {changed && (
                      <span className="size-1.5 shrink-0 rounded-full bg-activity">
                        <span className="sr-only">, differs from Settings</span>
                      </span>
                    )}
                  </label>
                </div>
                <div role="cell" className="min-w-0">
                  <Select
                    id={selectId}
                    value={picked}
                    items={items}
                    disabled={disabled}
                    className={cn(missing && 'bg-warning-wash shadow-[inset_0_0_0_1px_var(--color-warning)]')}
                    onValueChange={(v) => onChange(pickStepAgent(value, row.key, v, base))}
                    renderValue={(v) => (
                      <span className={cn('inline-flex min-w-0 items-center gap-1', follows && 'text-muted')}>
                        {follows && <span className="shrink-0">Settings ·</span>}
                        {!v ? (
                          COPILOT_DECIDES
                        ) : missing ? (
                          <>
                            <code className="truncate rounded-xs bg-tint-well px-1 font-mono text-code-sm text-ink">
                              {v}
                            </code>
                            <span className="shrink-0 text-warning">missing, {COPILOT_DECIDES}</span>
                          </>
                        ) : (
                          <AgentName id={v} agents={listed} />
                        )}
                      </span>
                    )}
                  />
                </div>
              </div>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}
