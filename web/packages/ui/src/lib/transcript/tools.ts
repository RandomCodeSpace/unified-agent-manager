import { isSurfaceCall } from '../surface.ts';
import type { Item, Subagent, ToolCall } from '../../api';

export const CHART_TOOL = 'uam_chart';

/** A completed `uam_chart` call has a chart card; a refused one is an ordinary failed call. */
export function isChartCall(item: Item): boolean {
  return item.kind === 'tool' && item.tool?.name === CHART_TOOL && item.tool.status === 'completed';
}

/** Argument keys per tool name, most telling first; `GENERIC` serves every other tool. */
const KEYS: Record<string, string[]> = {
  bash: ['command', 'cmd'],
  shell: ['command', 'cmd'],
  powershell: ['command', 'cmd'],
  sql: ['query', 'sql'],
  web_fetch: ['url'],
  webfetch: ['url'],
  fetch: ['url'],
  view: ['path', 'file_path', 'filePath'],
  read: ['path', 'file_path', 'filePath'],
  create: ['path', 'file_path', 'filePath'],
  edit: ['path', 'file_path', 'filePath'],
  write: ['path', 'file_path', 'filePath'],
  list: ['path'],
  grep: ['pattern', 'query'],
  glob: ['pattern'],
  task: ['description', 'name', 'agent_type'],
  skill: ['skill', 'name'],
  store_memory: ['fact'],
  ask_user: ['question', 'message'],
  read_agent: ['agent_id'],
  write_agent: ['agent_id'],
  uam_send: ['id'],
  uam_create_task: ['name', 'path', 'project'],
};
const GENERIC = [
  'command',
  'cmd',
  'url',
  'path',
  'file_path',
  'filePath',
  'pattern',
  'query',
  'skill',
  'name',
  'description',
  'question',
  'prompt',
  'fact',
  'intent',
];

/** Most characters a row's argument keeps; CSS ellipsises what still does not fit. */
const MAX_ARG = 300;

export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, MAX_ARG);

function parseObject(input: string | undefined): Record<string, unknown> | null {
  if (!input?.startsWith('{')) return null;
  try {
    const v: unknown = JSON.parse(input);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The text an input that is one JSON string holds (apply_patch's patch), escapes decoded; null for any other input. */
function parseText(input: string): string | null {
  if (!input.startsWith('"')) return null;
  try {
    const v: unknown = JSON.parse(input);
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** A tool's input object, parsed once per tool call: streaming re-renders the turn many times a second. */
const parsed = new WeakMap<ToolCall, Record<string, unknown> | null>();
export function inputOf(tool: ToolCall): Record<string, unknown> | null {
  let v = parsed.get(tool);
  if (v === undefined) {
    v = parseObject(tool.input);
    parsed.set(tool, v);
  }
  return v;
}

/**
 * The tool row's name and main argument. The argument is the shell command, URL, path,
 * pattern, query, skill or subagent name from the input JSON, per tool; failing a known
 * key, the input's first string value; for a patch, the files it names; an input that is
 * one JSON string, decoded; a non-JSON input as is; else the provider's title.
 * Without a name the title's first word stands in, as the ledger showed it. A title that
 * repeats the name as its verb ("Edit cmd/doctor.go" for `edit`) contributes the rest.
 */
export function toolLabel(tool: ToolCall | undefined): { name: string; arg: string } {
  const name = tool?.name?.trim() ?? '';
  const title = tool?.title?.trim() ?? '';
  const arg = tool?.display_arg ?? mainArgument(name, tool?.input);
  if (name) {
    const rest = title.toLowerCase().startsWith(`${name.toLowerCase()} `) ? title.slice(name.length + 1) : title;
    return { name, arg: arg || (rest && rest !== name ? oneLine(rest) : '') };
  }
  if (title) {
    const space = title.indexOf(' ');
    return space > 0
      ? { name: title.slice(0, space), arg: arg || oneLine(title.slice(space + 1)) }
      : { name: title, arg };
  }
  return { name: 'Tool', arg };
}

/** UAM's own tools and the plain word their call rows show after the Direction mark; every other tool keeps its name. */
export const UAM_TOOL_WORDS: Readonly<Record<string, string>> = {
  uam: 'UAM',
  uam_publish: 'Publish',
  uam_chart: 'Chart',
  uam_form: 'Form',
  uam_surface: 'Card',
  uam_show_file: 'Show file',
  uam_repo: 'Repo check',
  uam_send: 'Message thread',
  uam_create_task: 'New thread',
  uam_add_project: 'Add project',
  uam_request_approval: 'Request approval',
  uam_run_with_secret: 'Run with a secret',
};

/** The word a call of UAM's own tool shows after the Direction mark ("Publish" for `uam_publish`, "UAM guide" for a load of the `uam` skill), else ''. `arg`: the row's argument (`toolLabel`). */
export function uamToolWord(name: string, arg = ''): string {
  if (name === 'skill') return arg.trim() === 'uam' ? 'UAM guide' : '';
  return Object.hasOwn(UAM_TOOL_WORDS, name) ? UAM_TOOL_WORDS[name] : '';
}

/** Only a call's recorded tool identity can claim the brand, never its title or output. */
export function isUamCall(tool: ToolCall | undefined): boolean {
  const name = tool?.name?.trim();
  return !!name && Object.hasOwn(UAM_TOOL_WORDS, name);
}

/** A line that names a UAM tool's call after its lead ("Running: uam_publish x", "Needs permission: uam_send", "Run tool uam_form"), split for drawing it with the mark; null for any other line. */
const UAM_CALL = /^(Running:? |Needs permission: |Run tool )(skill uam|uam_[a-z_]+|uam)(?![\w-])(.*)$/s;
export function uamCallParts(text: string): { lead: string; name: string; word: string; rest: string } | null {
  const m = UAM_CALL.exec(text);
  if (!m) return null;
  const name = m[2] === 'skill uam' ? 'skill' : m[2];
  const word = uamToolWord(name, name === 'skill' ? 'uam' : '');
  return word ? { lead: m[1], name, word, rest: m[3] } : null;
}

/** The line as a screen reader hears it: a UAM tool after its lead as "UAM Publish" (`uamCallParts`), any other line as it is. */
export function uamCallText(text: string): string {
  const p = uamCallParts(text);
  return p ? `${p.lead}${p.word.startsWith('UAM') ? '' : 'UAM '}${p.word}${p.rest}` : text;
}

/** The main argument from a tool's input, or '' when the input says nothing. */
export function mainArgument(name: string, input: string | undefined): string {
  if (!input?.trim()) return '';
  if (name.toLowerCase() === 'apply_patch') {
    const paths = patchPaths(input);
    if (paths.length) return oneLine(paths.join(', '));
  }
  const obj = parseObject(input);
  if (!obj) return oneLine(parseText(input) ?? input);
  for (const key of [...(KEYS[name.toLowerCase()] ?? []), ...GENERIC]) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return oneLine(v);
  }
  for (const v of Object.values(obj)) if (typeof v === 'string' && v.trim()) return oneLine(v);
  return oneLine(input);
}

/**
 * A tool's input as a person reads it, for its details and its copy action: a command tool's
 * command, an input that is one JSON string decoded, else the input as it came. `kind` says
 * which: "command" only for a command.
 */
export function readableInput(name: string, input: string): { kind: 'command' | 'input'; text: string } {
  const text = parseText(input);
  if (toolKind(name) !== 'command') return { kind: 'input', text: text ?? input };
  const obj = parseObject(input);
  if (!obj) return { kind: 'command', text: text ?? input };
  const command = KEYS.bash.map((key) => obj[key]).find((v): v is string => typeof v === 'string' && !!v.trim());
  return command ? { kind: 'command', text: command } : { kind: 'input', text: input };
}

/** The shell a call started or names: the service's `shell_id`, else its input's `shellId`, else its result's. */
function shellOf(tool: ToolCall): string {
  const named = tool.shell_id ?? inputOf(tool)?.shellId;
  if (typeof named === 'string' && named) return named;
  return toolKind(tool.name) === 'command' ? (/shellId: ([^\s>]+)/.exec(tool.output ?? '')?.[1] ?? '') : '';
}

/** A tool call a restart cut, as the interrupted card shows it: `text` is for display only and may be shortened. */
export interface InterruptedCall {
  /** The item (tool call) ID of the call to run again. */
  id: string;
  name: string;
  text: string;
  /** A command tool's call (for a cut shell follow-up, the command that started its shell). */
  command: boolean;
  /** Still waiting on permission: it never ran. */
  waiting: boolean;
}

/** A call's display text: a command tool's command (its row argument in a compact row), else name and argument. */
function callText(tool: ToolCall): { text: string; command: boolean } {
  const read = tool.input ? readableInput(tool.name, tool.input) : null;
  if (read?.kind === 'command') return { text: read.text.trim(), command: true };
  const label = toolLabel(tool);
  if (toolKind(tool.name) === 'command' && label.arg) return { text: label.arg, command: true };
  return { text: `${label.name} ${label.arg}`.trim(), command: false };
}

/**
 * The last turn's main-agent tool call that never ended, as a restart left it. A cut shell
 * follow-up (read_bash, stop_bash, ...) stands for the command that started its shell, when that
 * call is loaded. Null when none.
 */
export function interruptedCall(items: readonly Item[], stoppedAt?: string): InterruptedCall | null {
  const stop = stoppedAt ? Date.parse(stoppedAt) : NaN;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.agent_id) continue;
    if (it.kind === 'user') return null;
    const tool = it.tool;
    // uam's stop closed the client mid-prompt, so the CLI denied it unasked: it never ran. Only when it ended after that
    // stop began; any other unasked denial was a real one. The CLI can also die between recording that denial and the
    // call's failure: the record then keeps it running, and it never ran either.
    const unasked =
      !!tool?.unasked &&
      (tool.status === 'running' || (tool.status === 'failed' && !!it.ended_at && Date.parse(it.ended_at) >= stop));
    if (it.kind !== 'tool' || !tool || (tool.status !== 'running' && tool.status !== 'pending' && !unasked)) continue;
    const shell = toolKind(tool.name) === 'command' ? '' : shellOf(tool);
    let starter: Item | undefined;
    for (let j = i - 1; shell && j >= 0 && !starter; j--) {
      const x = items[j];
      if (x.tool && !x.agent_id && toolKind(x.tool.name) === 'command' && shellOf(x.tool) === shell) starter = x;
    }
    const named = starter ?? it;
    return {
      id: named.id,
      name: named.tool!.name,
      ...callText(named.tool!),
      waiting: tool.status === 'pending' || unasked,
    };
  }
  return null;
}

/**
 * The message that asks to run `call` again. It quotes a command only from the call's whole
 * recorded input (`body`, the item route's copy): a shortened command could run something else.
 * Without it, it names the call so the agent uses its own record.
 */
export function rerunText(call: InterruptedCall, body: Item | null): string {
  const tool = body && body.id === call.id && !body.clipped ? body.tool : undefined;
  const read = call.command && tool?.input ? readableInput(tool.name, tool.input) : null;
  const text = read?.kind === 'command' ? read.text.trim() : '';
  // A non-command call's display text goes along only as a label for the transcript: the agent runs its own record.
  const shown = !call.command && call.text && !/[\n”]/.test(call.text) ? `, shown as “${call.text}”` : '';
  if (!text)
    return `Re-run the ${call.command ? 'shell command' : `\`${call.name}\` tool call`} that was interrupted by the restart (call ${call.id}${shown}).`;
  // A multi-line command or one with a backtick does not fit inline code: a fence longer than its longest backtick run holds it.
  if (!/[`\n]/.test(text)) return `Re-run the interrupted command: \`${text}\``;
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
  return `Re-run the interrupted command:\n\n${fence}\n${text}\n${fence}`;
}

/**
 * The call a message rerunText wrote runs again, as the transcript shows it in place of the message: the command, the
 * call's display text, or what the message names (`shell command`, the tool). Null for any other message.
 */
export function rerunShown(message: string): string | null {
  const named =
    /^Re-run the (shell command|`([^`\n]+)` tool call) that was interrupted by the restart \(call [^)\s,]+(?:, shown as “([^”\n]*)”)?\)\.$/.exec(
      message,
    );
  if (named) return named[3] ?? named[2] ?? named[1];
  const inline = /^Re-run the interrupted command: `([^`\n]+)`$/.exec(message);
  if (inline) return inline[1];
  const fenced = /^Re-run the interrupted command:\n\n(`{3,})\n([\s\S]*)\n\1$/.exec(message);
  return fenced ? fenced[2] : null;
}

/** rerunText with the body `load` reads; a failed read names the call instead. */
export async function rerunRequest(call: InterruptedCall, load: (id: string) => Promise<Item>): Promise<string> {
  return rerunText(call, await load(call.id).catch(() => null));
}

/** Copilot's question tool; its input and output stand in for the interaction when history has no interactions. */
export const ASK_TOOL = 'ask_user';
/** uam's former form tool: one question with fields and actions. Removed; Threads from before keep its rows. */
export const FORM_TOOL = 'uam_form';

/** The question text an `ask_user` call asked, from its input: legacy `question`, or the form's `message`. */
export function askedText(tool: ToolCall | undefined): string {
  const obj = (tool && inputOf(tool)) ?? {};
  const text = typeof obj.question === 'string' ? obj.question : typeof obj.message === 'string' ? obj.message : '';
  return text.trim();
}

/** One field of an `ask_user` form: its name, label, whether it takes several choices, and the choices it lists (value and label). */
export interface AskField {
  name: string;
  title: string;
  multiple: boolean;
  choices: { value: string; label: string }[];
}

/**
 * The fields of an `ask_user` form call (the elicitation variant's `requestedSchema`), sorted by
 * name as UAM shows them; none for a legacy call.
 */
export function askFields(tool: ToolCall | undefined): AskField[] {
  const obj = (tool && inputOf(tool)) ?? {};
  const schema = obj.requestedSchema as { properties?: unknown } | undefined;
  const props = schema?.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return [];
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const options = (p: Record<string, unknown>): { value: string; label: string }[] => {
    const list = (Array.isArray(p.oneOf) ? p.oneOf : Array.isArray(p.anyOf) ? p.anyOf : null) as unknown[] | null;
    if (list)
      return list.flatMap((o) => {
        const v = o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
        const value = text(v.const);
        return value ? [{ value, label: text(v.title) || value }] : [];
      });
    if (Array.isArray(p.enum)) {
      const names = Array.isArray(p.enumNames) ? p.enumNames : [];
      return p.enum.flatMap((v, i) => (text(v) ? [{ value: text(v), label: text(names[i]) || text(v) }] : []));
    }
    return [];
  };
  return Object.entries(props as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, raw]) => {
      const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const items = p.items && typeof p.items === 'object' ? (p.items as Record<string, unknown>) : null;
      // A yes/no field lists Yes and No, as UAM shows it.
      const choices =
        p.type === 'boolean'
          ? [
              { value: 'true', label: 'Yes' },
              { value: 'false', label: 'No' },
            ]
          : options(items ?? p);
      return { name, title: text(p.title) || text(p.description) || name, multiple: p.type === 'array', choices };
    });
}

export const noun = (n: number, word: string, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`;

/** The tools that write to the tree, by the names providers report; the Changes count follows their completions. */
export const CHANGE_TOOLS: readonly string[] = ['edit', 'write', 'create', 'apply_patch'];

/** The files a patch's Add, Update, Delete and Move to headers name; the input may be the patch as a JSON string or inside a JSON object. */
export function patchPaths(input: string | undefined): string[] {
  let patch = input?.trim() ?? '';
  if (patch.startsWith('"') || patch.startsWith('{')) {
    try {
      const v: unknown = JSON.parse(patch);
      if (typeof v === 'string') patch = v;
      else if (v && typeof v === 'object')
        patch = Object.values(v).find((x): x is string => typeof x === 'string' && x.includes('*** ')) ?? '';
    } catch {
      // Clipped JSON: split its escaped line breaks and drop the cut last line.
      patch = patch.replaceAll('\\n', '\n');
      patch = patch.slice(0, patch.lastIndexOf('\n') + 1);
    }
  }
  const out: string[] = [];
  for (const m of patch.matchAll(/^\s*\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm))
    if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** The files one change call names: a patch's (the service's `file_paths`, else its headers), else its path argument. */
export function changePaths(t: ToolCall): string[] {
  if (t.name.toLowerCase() === 'apply_patch') return t.file_paths?.length ? [...t.file_paths] : patchPaths(t.input);
  const path = t.path ?? mainArgument(t.name, t.input);
  return path ? [path] : [];
}

/** Completed calls of a tool that changes files, so far in the Task; a rise means the Changes count may be stale. */
export function completedChanges(items: readonly Item[]): number {
  let n = 0;
  for (const it of items)
    if (it.kind === 'tool' && it.tool?.status === 'completed' && CHANGE_TOOLS.includes(it.tool.name.toLowerCase())) n++;
  return n;
}

/** A command that runs tests: its step says "Running tests". */
const TESTS =
  /(?:^|[\s/])(?:test|tests|pytest|jest|vitest|mocha|rspec|phpunit|ctest)(?:\s|$)|\b(?:go|cargo|npm|pnpm|yarn|bun|dotnet|mvn|gradle) (?:run )?test\b/i;

/** What a local tool does now and to what, the same wherever a step is named: "Reading" app.go, "Editing", "Searching", "Running" npm ci, "Running tests" npm test, else "Running" <tool> <argument>. */
export function stepWords(name: string, arg = ''): { verb: string; what: string } {
  const what = arg || name;
  if (READ_TOOLS.has(name.toLowerCase())) return { verb: 'Reading', what };
  switch (toolKind(name)) {
    case 'file':
      return { verb: 'Editing', what };
    case 'search':
      return { verb: 'Searching', what };
    case 'command':
      return { verb: TESTS.test(arg) ? 'Running tests' : 'Running', what };
  }
  return { verb: 'Running', what: [name, arg].filter(Boolean).join(' ') };
}

/** `stepWords` as one line. */
export function doing(name: string, arg = ''): string {
  const { verb, what } = stepWords(name, arg);
  return `${verb} ${what}`;
}

/** The service's line for a running subagent ("Running: view app.go") in a step's words ("Reading app.go"); any other line as it is. */
export function doingLine(line: string): string {
  const m = /^Running: (\S+)(?: (.+))?$/s.exec(line);
  return m ? doing(m[1], m[2]) : line;
}

/**
 * The line under a subagent's name in its row. Running: its current step from its own latest
 * item, which the browser holds only once its transcript was opened ("Running tests npm test",
 * "Thinking…"), else nothing. Failed or stopped: its error, when it has one. Otherwise the first
 * plain-text line of its own result: the provider report, never a generated summary; with no
 * report, the completion receipt the service previews for it.
 */
export function subagentSummary(
  subagent: Subagent,
  items: readonly Item[] | undefined,
  parent: ToolCall | undefined,
): string {
  if (subagent.status === 'running') {
    if (subagent.preview) return doingLine(subagent.preview);
    const last = items?.at(-1);
    if (last?.kind === 'reasoning') return 'Thinking…';
    if (last?.kind === 'tool') {
      const { name, arg } = toolLabel(last.tool);
      return doing(name, arg);
    }
    return '';
  }
  // A background launch's call output only acknowledges the launch.
  const report = subagent.background ? undefined : parent?.output;
  // The service's preview of a stopped subagent may also be its last step ("Running: …"): only a receipt's line reports.
  const receipt = subagent.preview?.startsWith('Completion ') ? subagent.preview : '';
  if (subagent.status === 'failed' || subagent.status === 'cancelled')
    return firstLine(subagent.error) || firstLine(subagent.result_summary) || firstLine(report) || receipt;
  return firstLine(subagent.result_summary) || firstLine(report) || receipt;
}

/** One leading heading, quote, bullet or ordered-list mark. */
const LEADING_MARK = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;

/** The line without its leading marks, however many ("> - # x" is "x"). */
function stripMarks(line: string): string {
  let rest = line;
  for (let m = LEADING_MARK.exec(rest); m; m = LEADING_MARK.exec(rest)) rest = rest.slice(m[0].length);
  return rest;
}

/**
 * The first line of a markdown report that says something, as plain text: fences skipped,
 * heading marks, bullets, quotes, emphasis, code ticks and link syntax dropped, so it reads
 * in a caption. A heading ("## Summary") only stands in when nothing follows it. Underscores
 * inside words stay, so identifiers survive.
 */
export function firstLine(text: string | undefined): string {
  if (!text) return '';
  let fenced = false;
  let heading = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^[-*_=]{3,}$/.test(line)) continue;
    // A `[` right after another `[` cannot start a link the earlier one did not, so the scan stays linear.
    const plain = stripMarks(line)
      .replace(/(?<!\[)!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[^\w])[*_](.+?)[*_](?=[^\w]|$)/g, '$1$2')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1');
    if (!plain.trim()) continue;
    if (/^#{1,6}\s/.test(line)) {
      heading ||= oneLine(plain);
      continue;
    }
    return oneLine(plain);
  }
  return heading;
}

export type ActivityKind = 'command' | 'file' | 'search' | 'question' | 'subagent' | 'tool';

export const COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'shell', 'powershell']);
export const READ_TOOLS: ReadonlySet<string> = new Set(['view', 'read', 'list']);
export const SEARCH_TOOLS: ReadonlySet<string> = new Set([
  'grep',
  'glob',
  'web_fetch',
  'webfetch',
  'fetch',
  'web_search',
  'websearch',
]);

/** What kind of work a tool call is, by the names providers report; anything else is a tool. */
export function toolKind(name: string): ActivityKind {
  const n = name.toLowerCase();
  if (COMMAND_TOOLS.has(n)) return 'command';
  if (READ_TOOLS.has(n) || CHANGE_TOOLS.includes(n)) return 'file';
  if (SEARCH_TOOLS.has(n)) return 'search';
  if (n === 'task') return 'subagent';
  if (n === 'ask_user' || n === FORM_TOOL) return 'question';
  return 'tool';
}

/** A call the Thread's budget denied: it never ran. */
export const BUDGET_STOPPED = 'stopped by budget';

/** A single pipe: the shell reports the last command's exit, not the test runner's. */
export const PIPED = /[^|]\|[^|]/;

/** What a finished step produced, as its row's result: test counts, line counts of its edits, its exit code, or that it failed. `piped`: exit 0 from a pipe's last command, which says nothing of the commands before it. */
export type StepResult =
  | { kind: 'tests'; passed: number; failed: number }
  | { kind: 'diff'; additions: number; deletions: number }
  | { kind: 'exit'; code: number }
  | { kind: 'piped' }
  | { kind: 'failed' }
  | { kind: 'budget' };

/** A step's result from what the call recorded, never inferred from its output text; null when it recorded nothing to show. */
export function stepResult(tool: ToolCall | undefined): StepResult | null {
  if (!tool || (tool.status !== 'completed' && tool.status !== 'failed')) return null;
  // Passing counts alone cannot override a failed command or a budget stop.
  if (
    tool.tests &&
    (tool.tests.failed > 0 ||
      (tool.tests.passed > 0 && tool.status === 'completed' && !tool.exit_code && !tool.budget_stopped))
  )
    return { kind: 'tests', passed: tool.tests.passed, failed: tool.tests.failed };
  const known =
    tool.status === 'completed' ? (tool.file_edits ?? []).filter((edit) => edit.diff_status === 'available') : [];
  if (known.length)
    return {
      kind: 'diff',
      additions: known.reduce((n, e) => n + (e.additions ?? 0), 0),
      deletions: known.reduce((n, e) => n + (e.deletions ?? 0), 0),
    };
  if (tool.budget_stopped) return { kind: 'budget' };
  if (tool.status === 'failed') return tool.exit_code ? { kind: 'exit', code: tool.exit_code } : { kind: 'failed' };
  if (tool.exit_code !== 0) return null;
  return COMMAND_TOOLS.has(tool.name.toLowerCase()) && PIPED.test(toolLabel(tool).arg)
    ? { kind: 'piped' }
    : { kind: 'exit', code: 0 };
}

/** A `task` call, which spawned a subagent: the live subagent card and the reply's chip show it, never the turn line or the foot. */
export function isSubagentCall(item: Item | undefined): boolean {
  return item?.kind === 'tool' && toolKind(item.tool?.name ?? '') === 'subagent';
}

/** Only a completed local declaration can hint an inline file reference. */
export function isFileDeclaration(item: Item): boolean {
  const tool = item.tool;
  const declaration = tool?.declaration;
  return (
    item.kind === 'tool' &&
    tool?.name === 'uam_show_file' &&
    tool.status === 'completed' &&
    typeof declaration?.artifact_id === 'string' &&
    !!declaration.artifact_id &&
    typeof declaration.path === 'string' &&
    declaration.path.startsWith('/')
  );
}

/** A completed `uam_publish` call has a card for the page it published; a refused one is an ordinary failed call. */
export function isPublishCall(item: Item): boolean {
  return item.kind === 'tool' && item.tool?.name === 'uam_publish' && item.tool.status === 'completed';
}

/** Charts, published pages and returned images stand in the answer; file declarations stay in activity. */
export function callProduct(item: Item): 'chart' | 'surface' | 'artifact' | 'images' | null {
  if (item.kind !== 'tool') return null;
  if (isChartCall(item)) return 'chart';
  if (isSurfaceCall(item)) return 'surface';
  if (isPublishCall(item)) return 'artifact';
  return (item.images?.length ?? 0) > 0 || !!item.images_note ? 'images' : null;
}

/** The line of a failed call's output that says what broke: the first naming an error, a failure or a `file:line:`, else the first non-empty one. */
export function firstErrorLine(output: string | undefined): string {
  const lines = (output ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^exit status \d+$/i.test(l));
  return oneLine(lines.find((l) => /error|fail|panic|denied|not found|:\d+(?::\d+)?:/i.test(l)) ?? lines[0] ?? '');
}

/** A peer message (`uam_send`) without uam's lead paragraph, which its caption says for the owner, and unquoted: uam quotes each line after "> ". */
export function peerText(text: string): string {
  const end = text.indexOf('\n\n');
  if (!text.startsWith('[uam] ') || end < 0) return text;
  return text
    .slice(end + 2)
    .split('\n')
    .map((line) => (line.startsWith('> ') ? line.slice(2) : line === '>' ? '' : line))
    .join('\n');
}
