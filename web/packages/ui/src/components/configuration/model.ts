import {
  type Configuration,
  type ConfigurationDraft,
  type ConfigurationFile,
  type ConfigurationKind,
  type Meta,
  type Model,
  type Settings,
} from '../../api';
import { visibleModels } from '../../lib/models';

export const REFERENCES: Record<ConfigurationKind, string> = {
  agents:
    'https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference#custom-agent-frontmatter-fields',
  skills:
    'https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference#skill-frontmatter-fields',
  hooks: 'https://docs.github.com/en/copilot/reference/hooks-reference',
  instructions: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions',
};

export const LABELS: Record<ConfigurationKind, string> = {
  agents: 'agent',
  skills: 'skill',
  hooks: 'hook file',
  instructions: 'instructions',
};

export const HOOK_EVENTS = [
  'sessionStart',
  'sessionEnd',
  'userPromptSubmitted',
  'userPromptTransformed',
  'preToolUse',
  'postToolUse',
  'postToolUseFailure',
  'agentStop',
  'subagentStart',
  'subagentStop',
  'permissionRequest',
  'preCompact',
  'errorOccurred',
  'notification',
];

export const HOOK_MATCHERS: Record<string, string> = {
  notification: 'notification_type',
  permissionRequest: 'toolName',
  preToolUse: 'toolName',
  postToolUse: 'toolName',
  preCompact: 'trigger',
  subagentStart: 'agentName',
};

export interface Draft {
  name: string;
  path: string;
  revision: string;
  raw: string | null;
  description: string;
  prompt: string;
  model: string;
  modelOrder: string[];
  modelPolicy: string;
  reasoningEffort: string;
  includeInstructions: boolean;
  tools: string;
  event: string;
  bash: string;
  powershell: string;
  hookType: string;
  execution: string;
  command: string;
  executable: string;
  args: string;
  url: string;
  headers: string;
  allowedEnv: string;
  matcher: string;
  disableHooks: boolean;
  cwd: string;
  timeout: string;
  env: string;
  metadata: string;
  mcp: string;
  target: string;
  automatic: boolean;
  invocable: boolean;
  noTools: boolean;
  license: string;
  compatibility: string;
  argumentHint: string;
}

export interface DraftFieldProps {
  prefix: string;
  draft: Draft;
  busy: boolean;
  locked: boolean;
  change: (patch: Partial<Draft>) => void;
}

export function createDraft(file?: ConfigurationFile): Draft {
  return {
    name: file?.name ?? '',
    path: file?.path ?? '',
    revision: file?.revision ?? '',
    raw: file?.content ?? null,
    description: '',
    prompt: '',
    model: '',
    modelOrder: [],
    modelPolicy: '',
    reasoningEffort: '',
    includeInstructions: false,
    tools: '',
    event: HOOK_EVENTS[0],
    bash: '',
    powershell: '',
    hookType: 'command',
    execution: 'shell',
    command: '',
    executable: '',
    args: '',
    url: '',
    headers: '',
    allowedEnv: '',
    matcher: '',
    disableHooks: false,
    cwd: '',
    timeout: '',
    env: '',
    metadata: '',
    mcp: '',
    target: '',
    automatic: true,
    invocable: true,
    noTools: false,
    license: '',
    compatibility: '',
    argumentHint: '',
  };
}

export function authoredModels(draft: Draft): string[] {
  return draft.modelOrder.length ? draft.modelOrder : draft.model ? [draft.model] : [];
}

export function agentEfforts(draft: Draft, models: Model[]): string[] {
  const selected = authoredModels(draft).map((id) => models.find((model) => model.id === id));
  return (selected[0]?.efforts ?? []).filter((effort) => selected.every((model) => model?.efforts?.includes(effort)));
}

export function fileName(file: Pick<ConfigurationFile, 'name' | 'path'>): string {
  return file.path.split(/[\\/]/).pop() || file.name;
}

export const NATIVE_SOURCES: Record<string, string> = {
  project: 'Project',
  inherited: 'Inherited',
  'personal-copilot': 'Global · Copilot',
  'personal-agents': 'Global · Agents',
  user: 'Global',
  plugin: 'Plugin',
  builtin: 'Built in',
  custom: 'Custom',
  sdk: 'SDK',
  remote: 'Remote',
  repository: 'Repository',
  'working-directory': 'Working directory',
  policy: 'Policy',
};

/** Runtime source when available, otherwise a skill's file-directory group, otherwise the scope (Project or Global). */
export function sourceOf(file: ConfigurationFile, kind: ConfigurationKind, scope: string): string {
  if (file.native) return NATIVE_SOURCES[file.native.source] ?? (file.native.source || 'Other');
  if (file.read_only_reason === 'Built-in skills are managed by UAM.') return 'Built in';
  if (kind !== 'skills') return scope;
  return /[\\/](\.[^\\/]+)[\\/]skills[\\/]/.exec(file.path)?.[1] ?? 'Other';
}

// Separate only the Markdown frontmatter delimiters. Metadata remains literal and Source stays exact.
export const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
export const VIEWS = [
  { value: 'preview', label: 'Preview' },
  { value: 'source', label: 'Source' },
];

/** An instructions file need not exist yet (no revision): its views say so rather than "empty". */
export function missingFile(file: ConfigurationFile): boolean {
  return !file.revision && !file.error && !file.content;
}

export function hasViews(file: ConfigurationFile, kind: ConfigurationKind): boolean {
  return kind !== 'hooks' && !missingFile(file);
}

/** A card's one or two lines: an agent's or skill's description, a hook file's events, an instructions file's first line; a metadata-only definition's description. */
export function summaryOf(file: ConfigurationFile, kind: ConfigurationKind): string {
  if (file.metadata_only) return file.native?.description ?? '';
  if (kind === 'hooks') {
    try {
      const hooks = (JSON.parse(file.content ?? '') as { hooks?: unknown }).hooks;
      if (hooks && typeof hooks === 'object' && Object.keys(hooks).length) return Object.keys(hooks).join(' · ');
    } catch {
      /* An unreadable hook file shows its description, if any, and its error in the reader. */
    }
    return file.native?.description ?? '';
  }
  if (kind === 'instructions') {
    if (missingFile(file)) return 'No saved file at this path.';
    return (
      (file.content ?? '')
        .split('\n')
        .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
        .find(Boolean) ?? ''
    );
  }
  if (file.native?.description) return file.native.description;
  // The service reads the frontmatter description of a listed agent or skill; a saved file's is read here.
  if (file.description) return file.description;
  // The frontmatter's description line: a JSON-quoted value as UAM writes it, or a plain one; a block scalar shows nothing here.
  const line = /^description:[ \t]*(.+)$/m.exec(FRONTMATTER.exec(file.content ?? '')?.[1] ?? '')?.[1].trim();
  if (!line || /^[>|]/.test(line)) return '';
  if (line.startsWith('"')) {
    try {
      return String(JSON.parse(line));
    } catch {
      return line.slice(1, -1);
    }
  }
  return line.startsWith("'") ? line.slice(1, -1).replaceAll("''", "'") : line;
}

export function suggestedDraft(kind: ConfigurationKind, suggestion: ConfigurationDraft): Draft {
  return {
    ...createDraft(),
    name: suggestion.name,
    description: suggestion.description ?? '',
    prompt: suggestion.prompt ?? '',
    model: suggestion.model ?? '',
    tools: suggestion.tools?.join('\n') ?? '',
    noTools: kind === 'agents' && suggestion.tools?.length === 0,
    automatic: !suggestion.disable_model_invocation,
    invocable: suggestion.user_invocable !== false,
    event: suggestion.event ?? HOOK_EVENTS[0],
    bash: suggestion.bash ?? '',
    powershell: suggestion.powershell ?? '',
    cwd: suggestion.cwd ?? '',
    timeout: String(suggestion.timeout_sec ?? ''),
    env: suggestion.env ? JSON.stringify(suggestion.env, null, 2) : '',
  };
}

function jsonObject(value: string, name: string, strings = false): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  if (
    !parsed ||
    Array.isArray(parsed) ||
    typeof parsed !== 'object' ||
    (strings && Object.values(parsed).some((item) => typeof item !== 'string'))
  )
    throw new Error(`${name} must be a JSON object${strings ? ' of string values' : ''}.`);
  return parsed as Record<string, unknown>;
}

/** JSON scalar and list values are valid YAML; no handwritten escaping or YAML parsing. */
export function documentOf(kind: ConfigurationKind, draft: Draft): string {
  if (draft.raw !== null) return draft.raw;
  if (kind === 'hooks') {
    const action: Record<string, unknown> = { type: draft.hookType };
    if (draft.hookType === 'http') {
      action.url = draft.url.trim();
      if (draft.headers.trim()) action.headers = jsonObject(draft.headers, 'Headers', true);
      if (draft.allowedEnv.trim())
        action.allowedEnvVars = draft.allowedEnv
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
    } else {
      if (draft.execution === 'exec') {
        action.exec = draft.executable.trim();
        if (draft.args.trim()) {
          const args = JSON.parse(draft.args) as unknown;
          if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string'))
            throw new Error('Arguments must be a JSON array of strings.');
          action.args = args;
        }
      } else {
        if (draft.bash.trim()) action.bash = draft.bash;
        if (draft.powershell.trim()) action.powershell = draft.powershell;
        if (draft.command.trim()) action.command = draft.command;
      }
      if (draft.cwd.trim()) action.cwd = draft.cwd;
      if (draft.env.trim()) action.env = jsonObject(draft.env, 'Environment', true);
    }
    if (draft.timeout) action.timeoutSec = Number(draft.timeout);
    if (HOOK_MATCHERS[draft.event] && draft.matcher.trim()) {
      try {
        new RegExp(draft.matcher);
      } catch {
        throw new Error('Matcher must be a valid regular expression.');
      }
      action.matcher = draft.matcher;
    }
    return (
      JSON.stringify(
        { version: 1, ...(draft.disableHooks ? { disableAllHooks: true } : {}), hooks: { [draft.event]: [action] } },
        null,
        2,
      ) + '\n'
    );
  }
  const fields: Record<string, unknown> = { name: draft.name.trim(), description: draft.description.trim() };
  if (kind === 'agents' && authoredModels(draft).length) {
    fields.model = draft.modelOrder.length ? draft.modelOrder : draft.model.trim();
    if (draft.modelPolicy) fields['model-policy'] = draft.modelPolicy;
    if (draft.reasoningEffort) fields['reasoning-effort'] = draft.reasoningEffort;
  }
  if (draft.tools.trim())
    fields[kind === 'agents' ? 'tools' : 'allowed-tools'] = draft.tools
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  if (draft.metadata.trim()) fields.metadata = jsonObject(draft.metadata, 'Metadata', true);
  if (!draft.automatic) fields['disable-model-invocation'] = true;
  if (!draft.invocable) fields['user-invocable'] = false;
  if (kind === 'agents') {
    if (draft.noTools) fields.tools = [];
    if (draft.target) fields.target = draft.target;
    if (draft.mcp.trim()) fields['mcp-servers'] = jsonObject(draft.mcp, 'MCP servers');
    if (draft.includeInstructions) fields['include-custom-instructions'] = true;
  } else {
    if (draft.argumentHint.trim()) fields['argument-hint'] = draft.argumentHint;
    if (draft.license.trim()) fields.license = draft.license;
    if (draft.compatibility.trim()) fields.compatibility = draft.compatibility;
  }
  return `---\n${Object.entries(fields)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join('\n')}\n---\n\n${draft.prompt}\n`;
}

/** The listing with `file` in place of its entry at the same path. */
export function withFile(current: Configuration, kind: ConfigurationKind, file: ConfigurationFile): Configuration {
  if (kind === 'instructions')
    return {
      ...current,
      instructions: current.instructions.path === file.path ? file : current.instructions,
      instruction_files: current.instruction_files?.map((entry) => (entry.path === file.path ? file : entry)),
    };
  return { ...current, [kind]: current[kind].map((entry) => (entry.path === file.path ? file : entry)) };
}

export function resolveAgentModels(
  kind: ConfigurationKind,
  draft: Draft | null,
  meta: Meta | null,
  metaError: string | null,
  loaded: boolean,
  settings: Settings,
) {
  const copilot = meta?.providers.find((provider) => provider.name === 'copilot');
  const unavailableCustomModels = new Set(
    settings.custom_models
      ?.filter((model) => model.key_present === false)
      .map((model) => `${model.name}/${model.model_id}`),
  );
  const models =
    loaded && !metaError && copilot?.available
      ? visibleModels(copilot.models, settings.hidden_models?.copilot).filter(
          (model) => model.id !== 'auto' && !unavailableCustomModels.has(model.id),
        )
      : [];
  const invalidModel =
    kind === 'agents' &&
    draft?.raw === null &&
    authoredModels(draft).some((id) => !models.some((model) => model.id === id));
  const invalidEffort =
    kind === 'agents' &&
    draft?.raw === null &&
    authoredModels(draft).length > 0 &&
    !!draft.reasoningEffort &&
    !agentEfforts(draft, models).includes(draft.reasoningEffort);
  let modelStatus = '';
  if (!loaded || (!meta && !metaError))
    modelStatus = 'Loading available models. You can still inherit the thread model.';
  else if (metaError) modelStatus = 'The model catalog could not be loaded. Retry below, or inherit the thread model.';
  else if (!copilot?.available) modelStatus = 'Copilot is unavailable. You can still inherit the thread model.';
  else if (models.length === 0)
    modelStatus = 'No visible Copilot models are available. You can still inherit the thread model.';
  return { unavailableCustomModels, models, invalidModel, invalidEffort, modelStatus };
}
