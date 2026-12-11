import { useApi } from '../ApiContext';
import { Plus, X } from 'lucide-react';
import { useEffect, useState, type SubmitEvent } from 'react';
import {
  describeError,
  type McpDeferTools,
  type McpSecret,
  type McpServer,
  type McpServerInput,
  type McpServers,
  type McpType,
} from '../api';
import { Note, Skeleton } from './common';
import { CardGroup, ItemCard, ItemReader, useCardReader } from './ConfigCards';
import { Field, SectionAction, useInlineForm } from './TaskDefaults';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Button } from './ui/button';
import { Chip } from './ui/chip';
import { Input } from './ui/input';
import { PanelSection } from './ui/panel';
import { Segmented } from './ui/segmented';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';
import { Tip } from './ui/tooltip';

/** An env variable or header row of the form: `stored` marks one whose value the service keeps, left as is while `value` is empty. */
interface SecretRow {
  key: string;
  value: string;
  stored: boolean;
}

interface Draft {
  /** The saved name of the server being edited; none for a new one. */
  original?: string;
  name: string;
  type: McpType;
  command: string;
  /** One argument per line, so no shell parsing is involved. */
  args: string;
  cwd: string;
  url: string;
  env: SecretRow[];
  headers: SecretRow[];
  deferTools: McpDeferTools;
}

const TOOL_LOADING = [
  { value: '', label: 'Default' },
  { value: 'auto', label: 'On demand' },
  { value: 'never', label: 'Always loaded' },
];
export const TYPE_LABEL: Record<string, string> = { stdio: 'Command', http: 'HTTP', sse: 'SSE' };
const SOURCE_LABEL: Record<string, string> = { plugin: 'From a plugin', builtin: 'Built in', managed: 'Managed' };
/** The card groups: the servers configured here first, then each read-only source. */
const GROUP_LABEL: Record<string, string> = { user: 'Global', ...SOURCE_LABEL };
export const STDIO_OFF =
  'A server that runs a command runs it on this machine for anyone signed in, so adding or editing one needs Settings → UAM and access → Terminal on.';
/** Copilot's built-in GitHub MCP server: UAM's own setting (`Settings.github_mcp`) turns it on or off for tasks. */
const GITHUB_MCP = 'github-mcp-server';
const GITHUB_MCP_HELP =
  "UAM's own switch, not shared with the copilot command. Off by default: starting it takes about a second each time a thread opens, and a message sent meanwhile waits. A change reaches open threads too.";

/** Settings → GitHub MCP server as saved now, and how to change it. */
export interface GithubMcpSetting {
  on: boolean;
  saving: boolean;
  onChange: (on: boolean) => void;
}

const stored = (s: McpSecret[]): SecretRow[] => s.map((e) => ({ key: e.key, value: '', stored: e.set }));

function draftOf(s?: McpServer): Draft {
  if (!s)
    return { name: '', type: 'http', command: '', args: '', cwd: '', url: '', env: [], headers: [], deferTools: '' };
  return {
    original: s.name,
    name: s.name,
    type: (s.type || 'http') as McpType,
    command: s.command ?? '',
    args: (s.args ?? []).join('\n'),
    cwd: s.cwd ?? '',
    url: s.url ?? '',
    env: stored(s.env),
    headers: stored(s.headers),
    deferTools: s.defer_tools ?? '',
  };
}

/** The body to save: secret rows without a typed value keep the stored one (no `value`). */
export function inputOf(d: Draft): McpServerInput {
  const deferTools = d.deferTools || undefined;
  const rows = (r: SecretRow[]) =>
    r
      .filter((e) => e.key.trim())
      .map((e) => (e.stored && !e.value ? { key: e.key.trim() } : { key: e.key.trim(), value: e.value }));
  if (d.type === 'stdio') {
    return {
      name: d.name.trim(),
      type: 'stdio',
      command: d.command.trim(),
      args: d.args
        .split('\n')
        .map((a) => a.trim())
        .filter(Boolean),
      cwd: d.cwd.trim() || undefined,
      env: rows(d.env),
      defer_tools: deferTools,
    };
  }
  return { name: d.name.trim(), type: d.type, url: d.url.trim(), headers: rows(d.headers), defer_tools: deferTools };
}

/** The env variables or headers of the form: a name and a write-only value per row; a stored value shows as dots until replaced. */
function SecretRows({
  label,
  rows,
  keyHint,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  rows: SecretRow[];
  keyHint: string;
  disabled: boolean;
  onChange: (rows: SecretRow[]) => void;
}>) {
  const set = (i: number, patch: Partial<SecretRow>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-caption text-muted">{label}</legend>
      {rows.some((r) => r.stored) && (
        <Note>Stored values are never shown. Leave one empty to keep it, or type a new one.</Note>
      )}
      {rows.map((r, i) => (
        <div key={i} className="flex min-w-0 items-center gap-2">
          <Input
            aria-label={`${label} ${i + 1} name`}
            size="md"
            className="w-28 shrink-0 font-mono text-code-sm sm:w-48"
            spellCheck={false}
            autoComplete="off"
            placeholder={keyHint}
            disabled={disabled || r.stored}
            value={r.key}
            onChange={(e) => set(i, { key: e.target.value })}
          />
          <Input
            aria-label={`${label} ${i + 1} value`}
            size="md"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            placeholder={r.stored ? '•••• set' : 'Value'}
            title={r.stored ? 'A value is stored. Type a new one to replace it; leave it empty to keep it.' : undefined}
            disabled={disabled}
            value={r.value}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <Button
            size="icon-md"
            aria-label={`Remove ${r.key || `${label} ${i + 1}`}`}
            className="text-muted"
            disabled={disabled}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <X />
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        className="self-start"
        disabled={disabled}
        onClick={() => onChange([...rows, { key: '', value: '', stored: false }])}
      >
        <Plus />
        Add
      </Button>
    </fieldset>
  );
}

function ServerForm({
  draft,
  stdioAllowed,
  busy,
  error,
  onChange,
  onSave,
  onCancel,
}: Readonly<{
  draft: Draft;
  stdioAllowed: boolean;
  busy: boolean;
  error: string | null;
  onChange: (d: Draft) => void;
  onSave: (e: SubmitEvent) => void;
  onCancel: () => void;
}>) {
  const editing = !!draft.original;
  const formRef = useInlineForm<HTMLFormElement>(() => {
    if (!busy) onCancel();
  });
  // An existing command server stays editable only while Terminal is on; the service refuses it too.
  const locked = editing && draft.type === 'stdio' && !stdioAllowed;
  const types = [
    { value: 'http', label: 'HTTP' },
    { value: 'sse', label: 'SSE' },
    ...(stdioAllowed || draft.type === 'stdio' ? [{ value: 'stdio', label: 'Command' }] : []),
  ];
  return (
    <form
      ref={formRef}
      aria-label={editing ? `Edit MCP server ${draft.original}` : 'Add an MCP server'}
      className="flex flex-col gap-3 rounded-md bg-tint-well p-3"
      onSubmit={onSave}
    >
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,16rem)_minmax(0,22rem)]">
        <Field id="mcp-name" label="Name">
          <Input
            id="mcp-name"
            spellCheck={false}
            autoComplete="off"
            placeholder="docs"
            disabled={busy || editing}
            value={draft.name}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
          />
        </Field>
        <Segmented
          aria-label="Server type"
          disabled={busy || locked}
          value={draft.type}
          onValueChange={(type) => onChange({ ...draft, type: type as McpType })}
          items={types}
        />
      </div>
      {!stdioAllowed && (
        <Note>{locked ? STDIO_OFF : `${STDIO_OFF} Remote servers (HTTP or SSE) need no Terminal.`}</Note>
      )}
      {draft.type === 'stdio' ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="mcp-command" label="Command">
              <Input
                id="mcp-command"
                className="font-mono text-code-sm"
                spellCheck={false}
                autoComplete="off"
                placeholder="npx"
                disabled={busy || locked}
                value={draft.command}
                onChange={(e) => onChange({ ...draft, command: e.target.value })}
              />
            </Field>
            <Field id="mcp-cwd" label="Working folder (optional, absolute)">
              <Input
                id="mcp-cwd"
                className="font-mono text-code-sm"
                spellCheck={false}
                autoComplete="off"
                placeholder="/home/me/tools"
                disabled={busy || locked}
                value={draft.cwd}
                onChange={(e) => onChange({ ...draft, cwd: e.target.value })}
              />
            </Field>
          </div>
          <Field id="mcp-args" label="Arguments, one per line (no shell: quotes and spaces are kept as typed)">
            <Textarea
              id="mcp-args"
              rows={3}
              spellCheck={false}
              className="font-mono text-code-sm"
              placeholder={'-y\n@scope/server'}
              disabled={busy || locked}
              value={draft.args}
              onChange={(e) => onChange({ ...draft, args: e.target.value })}
            />
          </Field>
          <SecretRows
            label="Environment variables"
            keyHint="API_KEY"
            rows={draft.env}
            disabled={busy || locked}
            onChange={(env) => onChange({ ...draft, env })}
          />
        </>
      ) : (
        <>
          <Field
            id="mcp-url"
            label="Address"
            hint="Shown to anyone signed in: put keys in a header, not in the address."
          >
            <Input
              id="mcp-url"
              className="font-mono text-code-sm"
              type="url"
              spellCheck={false}
              autoComplete="off"
              placeholder="https://example.com/mcp"
              disabled={busy}
              value={draft.url}
              onChange={(e) => onChange({ ...draft, url: e.target.value })}
            />
          </Field>
          <SecretRows
            label="Headers"
            keyHint="Authorization"
            rows={draft.headers}
            disabled={busy}
            onChange={(headers) => onChange({ ...draft, headers })}
          />
        </>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <span id="mcp-tool-loading" className="text-caption text-muted">
          Tool loading
        </span>
        <Segmented
          aria-labelledby="mcp-tool-loading"
          className="self-start"
          disabled={busy || locked}
          value={draft.deferTools}
          onValueChange={(v) => onChange({ ...draft, deferTools: v as McpDeferTools })}
          items={TOOL_LOADING}
        />
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="positive" size="lg" loading={busy} disabled={locked}>
          {editing ? 'Save server' : 'Add server'}
        </Button>
        <Button size="lg" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A server's command line or address. */
const lineOf = (s: McpServer) => (s.type === 'stdio' ? [s.command, ...(s.args ?? [])].join(' ') : s.url);

/** What a configured server is: the command line or the address, then its env variable or header names with dots for the values. */
function ServerDetail({ s }: Readonly<{ s: McpServer }>) {
  const line = lineOf(s);
  const secrets = s.type === 'stdio' ? s.env : s.headers;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-meta text-muted">
      {line && <code className="min-w-0 font-mono text-code-sm break-all text-body">{line}</code>}
      {s.cwd && <span className="min-w-0 break-all">in {s.cwd}</span>}
      {secrets.length > 0 && (
        <span className="flex min-w-0 flex-wrap gap-x-3">
          {secrets.map((e) => (
            <span key={e.key} className="font-mono text-code-sm">
              {e.key}=<span aria-label={e.set ? 'value set' : 'no value'}>{e.set ? '••••' : ''}</span>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

/**
 * Settings → MCP servers: the provider's user-wide MCP configuration (shared with its own
 * command line on this machine), edited through the provider's API. Env and header values
 * are write-only. Changes configure new Tasks; an open Task can apply current settings.
 * Adding or editing a server that runs a command needs Terminal on (the service checks too).
 * The built-in GitHub server's switch is UAM's own setting instead, offered when the instance has it.
 */
export function McpServersSettings({
  terminal,
  githubMcp,
}: Readonly<{
  /** Settings → UAM and access → Terminal as saved now; the list's own copy is from its last read. */ terminal: boolean;
  githubMcp?: GithubMcpSetting;
}>) {
  const api = useApi();
  const [data, setData] = useState<McpServers | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const removal = useConfirm<string>();
  const cards = useCardReader<McpServer>();

  const [reads, setReads] = useState(0);
  useEffect(() => {
    let current = true;
    api
      .mcpServers()
      .then((d) => {
        if (current) setData(d);
      })
      .catch((e: unknown) => {
        if (current) setLoadError(describeError(e));
      });
    return () => {
      current = false;
    };
  }, [api, reads]);

  async function run(key: string, action: () => Promise<McpServers>) {
    setBusy(key);
    setError(null);
    try {
      setData(await action());
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function save(e: SubmitEvent, d: Draft) {
    e.preventDefault();
    const body = inputOf(d);
    if (await run('form', () => (d.original ? api.updateMcpServer(d.original, body) : api.addMcpServer(body))))
      setDraft(null);
  }

  if (loadError) {
    return (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not load the MCP servers: {loadError}</span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setLoadError(null);
            setReads(reads + 1);
          }}
        >
          Retry
        </Button>
      </Note>
    );
  }
  if (!data) return <Skeleton label="Loading MCP servers…" rows={2} />;
  if (!data.available) return <Note>No provider here manages MCP servers.</Note>;
  const pending = removal.target;
  const opened = cards.reader?.item;
  const openedGithub = opened?.source === 'builtin' && opened.name === GITHUB_MCP ? githubMcp : undefined;
  const openedLocked = opened?.type === 'stdio' && !terminal;
  // Copilot CLI 1.0.93 leaves its built-in GitHub server out of discovery, though every task has it, so the
  // setting's row shows either way.
  const servers: McpServer[] =
    githubMcp && !data.servers.some((s) => s.source === 'builtin' && s.name === GITHUB_MCP)
      ? [
          ...data.servers,
          { name: GITHUB_MCP, type: '', env: [], headers: [], enabled: githubMcp.on, source: 'builtin' },
        ]
      : data.servers;
  // The confirmation nests in the open reader, so it closes alone and the reader stays.
  const confirm = (
    <AlertDialog
      {...removal.props}
      title={pending ? `Remove MCP server ${pending}?` : 'Remove?'}
      description="It leaves GitHub Copilot's MCP configuration, also for the copilot command on this machine. Apply current settings in an open thread to refresh its configuration for the next turn."
      confirmLabel="Remove server"
      busy={!!busy && busy === pending}
      onConfirm={() => {
        if (!pending) return;
        void run(pending, () => api.removeMcpServer(pending)).then((done) => {
          removal.close();
          if (done) cards.close();
        });
      }}
    />
  );
  // One group per source, the servers configured here first, then the read-only sources in the order listed.
  const groups = [...new Set(['user', ...servers.map((s) => s.source)])]
    .map((source) => [source, servers.filter((s) => s.source === source)] as const)
    .filter(([, list]) => list.length > 0);
  return (
    <div className="flex flex-col gap-3">
      <Note className="max-w-3xl">
        Shared with the copilot command. Open threads pick up changes via ⋯ → MCP servers → Apply current settings.
      </Note>
      {!draft && (
        <SectionAction>
          <Button
            size="sm"
            variant="secondary"
            data-section-add=""
            disabled={!!busy}
            onClick={() => {
              setError(null);
              setDraft(draftOf());
            }}
          >
            Add server
          </Button>
        </SectionAction>
      )}
      {servers.length === 0 && !draft && <Note>No MCP servers yet.</Note>}
      {servers.length > 0 && (
        <div role="group" aria-label="MCP servers" className="flex min-w-0 flex-col gap-4">
          {groups.map(([source, list]) => (
            <CardGroup key={source} label={GROUP_LABEL[source] ?? source} count={list.length}>
              {list.map((s) => {
                const github = s.source === 'builtin' && s.name === GITHUB_MCP ? githubMcp : undefined;
                const enabled = github ? github.on : s.enabled;
                return (
                  <ItemCard
                    key={s.name}
                    name={s.name}
                    label={`View MCP server ${s.name}`}
                    detail={
                      github
                        ? GITHUB_MCP_HELP
                        : lineOf(s) && <span className="font-mono text-code-sm">{lineOf(s)}</span>
                    }
                    detailId={github ? 'github-mcp-help' : undefined}
                    chips={
                      <>
                        {(s.type || !github) && <Chip fill="outline">{TYPE_LABEL[s.type] ?? 'Other'}</Chip>}
                        {/* A switch says it on its own; a read-only server has only this chip. */}
                        {!enabled && s.source !== 'user' && !github && <Chip fill="outline">Off</Chip>}
                      </>
                    }
                    aside={
                      s.source === 'user' ? (
                        <Switch
                          aria-label={`Use ${s.name} in new threads`}
                          checked={s.enabled}
                          disabled={!!busy}
                          onCheckedChange={(on) => void run(s.name, () => api.enableMcpServer(s.name, on))}
                        />
                      ) : (
                        github && (
                          <Switch
                            aria-label={`Use ${s.name} in threads`}
                            aria-describedby="github-mcp-help"
                            checked={github.on}
                            disabled={github.saving}
                            onCheckedChange={github.onChange}
                          />
                        )
                      )
                    }
                    expanded={cards.reader?.item === s && cards.reader.open}
                    controls={cards.id}
                    onOpen={(button) => {
                      if (!draft) setError(null);
                      cards.show(s, button);
                    }}
                  />
                );
              })}
            </CardGroup>
          ))}
        </div>
      )}
      {error && !draft && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {draft && (
        <ServerForm
          draft={draft}
          stdioAllowed={terminal}
          busy={busy === 'form'}
          error={error}
          onChange={setDraft}
          onSave={(e) => void save(e, draft)}
          onCancel={() => {
            setDraft(null);
            setError(null);
          }}
        />
      )}
      {cards.reader && opened ? (
        <ItemReader
          reader={cards.reader}
          id={cards.id}
          label={`MCP server ${opened.name}`}
          title={opened.name}
          facts={[
            opened.type || !openedGithub ? (TYPE_LABEL[opened.type] ?? 'Other') : '',
            GROUP_LABEL[opened.source] ?? opened.source,
            (openedGithub ? openedGithub.on : opened.enabled) ? '' : 'Off',
          ]
            .filter(Boolean)
            .join(' · ')}
          actions={
            opened.source === 'user' && (
              <>
                <Tip label={openedLocked ? STDIO_OFF : `Edit ${opened.name}`}>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-disabled={openedLocked || undefined}
                    disabled={!!busy || !!draft}
                    onClick={() => {
                      if (!openedLocked)
                        cards.close(() => {
                          setError(null);
                          setDraft(draftOf(opened));
                        });
                    }}
                  >
                    Edit
                  </Button>
                </Tip>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!!busy}
                  aria-label={`Remove ${opened.name}`}
                  onClick={() => removal.ask(opened.name)}
                >
                  Remove
                </Button>
              </>
            )
          }
          onClose={() => cards.close()}
          onClosed={cards.closed}
        >
          {opened.source !== 'user' && !openedGithub && (
            <Note>{SOURCE_LABEL[opened.source] ?? opened.source}: read only here.</Note>
          )}
          {opened.source === 'user' && draft && <Note>Finish or cancel the open form to change this server.</Note>}
          {(lineOf(opened) || opened.cwd || opened.env.length > 0 || opened.headers.length > 0) && (
            <PanelSection label={opened.type === 'stdio' ? 'Command' : 'Address'}>
              <ServerDetail s={opened} />
            </PanelSection>
          )}
          {error && (
            <Note tone="error" role="alert">
              {error}
            </Note>
          )}
          {confirm}
        </ItemReader>
      ) : (
        confirm
      )}
    </div>
  );
}
