import { Card, IconButton, Link, List, ListItem } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { ExternalLink, RotateCw } from 'lucide-react';
import { useEffect, useState, type ReactNode, type SubmitEvent } from 'react';
import {
  describeError,
  type McpSignIn,
  type McpServerStatus,
  type McpStatusSnapshot,
  type McpTaskStatus,
  type McpTool,
} from '../api';
import { Dot, Note, Skeleton, type Tone } from './common';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Switch } from './ui/switch';
import { serversText } from '../lib/mcp';
import { plural } from '../lib/plural';
import { PageSection } from './workColumn/ColumnPage';
import { Quiet } from './workColumn/facts';

const STATE: Record<string, { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'success' },
  failed: { label: 'Failed', tone: 'error' },
  'needs-auth': { label: 'Needs sign-in', tone: 'attention' },
  pending: { label: 'Starting…', tone: 'muted' },
  disabled: { label: 'Off for this thread', tone: 'faint' },
  stopped: { label: 'Stopped', tone: 'faint' },
  not_configured: { label: 'Not configured', tone: 'faint' },
};
const SOURCE: Record<string, string> = {
  plugin: 'from a plugin',
  builtin: 'built in',
  workspace: 'from the project',
  managed: 'managed',
};

/** A sign-in in progress for one server: the page to open and whether the address the browser ends on can be pasted here. */
interface SigningIn extends McpSignIn {
  name: string;
  pasted: string;
  busy: boolean;
  error?: string;
  /** The service passed the pasted address on; the list shows the outcome. */
  sent?: boolean;
  /** The server's state when the sign-in started: a sign-in on the server's own desktop finishes without a paste. */
  from: string;
}

function SignInPanel({
  s,
  onPaste,
  onFinish,
  onCancel,
}: Readonly<{ s: SigningIn; onPaste: (v: string) => void; onFinish: (e: SubmitEvent) => void; onCancel: () => void }>) {
  return (
    <Card>
      <form aria-label={`Sign in to ${s.name}`} className="flex flex-col gap-2" onSubmit={onFinish}>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-ui text-body">
          <li>
            <Link href={s.url!} target="_blank">
              Open the sign-in page
              <ExternalLink aria-hidden="true" className="ml-1 inline size-3.5" />
            </Link>{' '}
            and approve access.
          </li>
          {s.callback ? (
            <li>
              Finish in that tab, then return to this thread. Its server status updates when sign-in completes; use
              Refresh if needed.
            </li>
          ) : s.relay ? (
            <li>
              The browser then goes to an address on 127.0.0.1 or localhost. From another computer that page does not
              load; that is expected. Copy the whole address from the address bar and paste it here. (On the server's
              own desktop it finishes by itself.)
            </li>
          ) : (
            <li>
              Finish in that tab. If it ends on a page that does not load, sign in on the server machine instead: run
              copilot there and use /mcp.
            </li>
          )}
        </ol>
        {s.relay && !s.sent && (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Address the browser ended on"
              code
              className="min-w-0 flex-1"
              spellCheck={false}
              autoComplete="off"
              placeholder="http://127.0.0.1:…/?code=…&state=…"
              disabled={s.busy}
              value={s.pasted}
              onChange={(e) => onPaste(e.target.value)}
            />
            <Button type="submit" size="md" variant="primary" loading={s.busy} disabled={!s.pasted.trim()}>
              Finish sign-in
            </Button>
          </div>
        )}
        {s.sent && <Note role="status">Sent. The server connects in a moment.</Note>}
        {s.error && (
          <Note tone="error" role="alert">
            {s.error}
          </Note>
        )}
        <Button size="sm" className="self-start" disabled={s.busy} onClick={onCancel}>
          {s.sent ? 'Close' : 'Cancel'}
        </Button>
      </form>
    </Card>
  );
}

/** "Built in, off for this thread": where it is from, and its state. */
const words = (source: string | undefined, state: string) => {
  const from = source && SOURCE[source];
  return from ? `${from[0].toUpperCase()}${from.slice(1)}, ${state[0].toLowerCase()}${state.slice(1)}` : state;
};

function ServerRow({
  sessionId,
  legacyService,
  s,
  busy,
  signingIn,
  onToggle,
  onRestart,
  onSignIn,
  children,
}: Readonly<{
  sessionId: string;
  legacyService: boolean;
  s: McpServerStatus;
  busy: boolean;
  signingIn: boolean;
  onToggle: (on: boolean) => void;
  onRestart: () => void;
  onSignIn: (again: boolean) => void;
  children?: ReactNode;
}>) {
  const api = useApi();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [tools, setTools] = useState<McpTool[] | null>(null);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const state = s.needs_reconnect
    ? { label: 'Reconnect needed', tone: 'attention' as Tone }
    : (STATE[s.status] ?? { label: s.status, tone: 'muted' as Tone });
  const connected = s.status === 'connected';
  // A server switched off (or lost) folds its tools away and forgets them: connected again, Show tools reads them afresh.
  const [wasConnected, setWasConnected] = useState(connected);
  if (wasConnected !== connected) {
    setWasConnected(connected);
    if (!connected) {
      setToolsOpen(false);
      setTools(null);
      setToolsError(null);
    }
  }
  const toolsShown = toolsOpen && connected;
  useEffect(() => {
    if (!toolsOpen || s.status !== 'connected') return;
    let current = true;
    const read = legacyService
      ? api.taskMcp(sessionId).then((r) => {
          const row = r.servers.find((server) => server.name === s.name);
          if (!row) throw new Error('This MCP server is no longer listed.');
          return { tools: row.tools ?? [] };
        })
      : api.taskMcpTools(sessionId, s.name);
    read
      .then((r) => {
        if (current) {
          setTools(r.tools);
          setToolsError(null);
        }
      })
      .catch((e: unknown) => {
        if (current) setToolsError(describeError(e));
      });
    return () => {
      current = false;
    };
  }, [api, sessionId, legacyService, s.name, s.status, s.needs_reconnect, toolsOpen]);
  const down = s.status === 'failed' || s.status === 'stopped' || s.needs_reconnect;
  return (
    <>
      <ListItem
        className="flex-nowrap"
        mark={<Dot tone={state.tone} />}
        title={<span className="break-all">{s.name}</span>}
        actions={
          <>
            {s.status === 'needs-auth' && (
              <Button size="sm" variant="secondary" disabled={busy || signingIn} onClick={() => onSignIn(false)}>
                Sign in
              </Button>
            )}
            {down && (
              <Button size="sm" variant="secondary" loading={busy} onClick={onRestart}>
                Restart
              </Button>
            )}
            <Switch
              aria-label={`Use ${s.name} in this thread`}
              checked={s.status !== 'disabled'}
              disabled={busy}
              onCheckedChange={onToggle}
            />
          </>
        }
      >
        {/* What went wrong says that it failed. */}
        {!(s.error && !s.source && s.status === 'failed') && (
          <span className="text-caption">
            {words(s.source, state.label)}
            {connected && (
              <>
                ,{' '}
                <Button
                  size="xs"
                  variant="link"
                  tone="neutral"
                  quiet
                  aria-expanded={toolsOpen}
                  onClick={() => {
                    if (!toolsOpen) {
                      setTools(null);
                      setToolsError(null);
                    }
                    setToolsOpen(!toolsOpen);
                  }}
                >
                  {/* The count is known once listed: reading a server's tools is left to this button. */}
                  {tools === null ? 'show tools' : plural(tools.length, 'tool')}
                </Button>
                {s.sign_in && (
                  <>
                    ,{' '}
                    <Button
                      size="xs"
                      variant="link"
                      tone="neutral"
                      quiet
                      disabled={busy || signingIn}
                      onClick={() => onSignIn(true)}
                    >
                      sign in again
                    </Button>
                  </>
                )}
              </>
            )}
          </span>
        )}
        {s.error && (
          <span className="block text-caption break-words text-error">
            {!s.source && s.status === 'failed' && <span className="sr-only">Failed: </span>}
            {s.error}
          </span>
        )}
      </ListItem>
      {children && <li>{children}</li>}
      {toolsShown && (
        <li className="pl-6">
          {!tools && !toolsError && <Skeleton label={`Reading ${s.name} tools…`} rows={2} />}
          {toolsError && (
            <Note tone="error" role="alert">
              {toolsError}
            </Note>
          )}
          {tools?.length === 0 && <Note>This server offers no tools.</Note>}
          {!!tools?.length && (
            <ul aria-label={`${s.name} tools`} className="flex flex-col gap-1">
              {tools.map((t) => (
                <li key={t.name} className="flex min-w-0 flex-col">
                  <code className="font-mono text-caption break-all text-ink">{t.name}</code>
                  {t.description && <span className="line-clamp-2 text-caption text-muted">{t.description}</span>}
                </li>
              ))}
            </ul>
          )}
        </li>
      )}
    </>
  );
}

/** What needs a look is first. */
const RANK = ['failed', 'needs-auth', 'stopped', 'pending', 'connected'];
const rank = (s: McpServerStatus) => {
  if (s.needs_reconnect) return 1;
  const at = RANK.indexOf(s.status);
  return at < 0 ? RANK.length : at;
};

/** The servers in the order that they had when first seen, so that a row does not move from below a press. */
function useSteady(servers: readonly McpServerStatus[] | null) {
  const [order, setOrder] = useState<readonly string[]>([]);
  const added = servers?.filter((s) => !order.includes(s.name)) ?? [];
  if (added.length) setOrder([...order, ...added.sort((a, b) => rank(a) - rank(b)).map((s) => s.name)]);
  return servers && [...servers].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
}

function snapshotOf(result: McpTaskStatus): McpStatusSnapshot {
  return (
    result.mcp_status ?? {
      supported: false,
      ready: true,
      servers: result.servers.map(({ name, status, error, source, remote, sign_in, needs_reconnect }) => ({
        name,
        status,
        error,
        source,
        remote,
        sign_in,
        needs_reconnect,
      })),
    }
  );
}

/**
 * The MCP servers of a Thread, each with its state as this Thread's conversation sees it, its tools, a switch for this
 * Thread alone, Restart for one that failed, and the sign-in of a remote server that needs one, finished from a remote
 * browser at the configured HTTPS origin or by pasting its callback. Applying settings reloads the conversation's
 * configuration for its next turn.
 */
export function McpServers({ sessionId, snapshot }: Readonly<{ sessionId: string; snapshot?: McpStatusSnapshot }>) {
  const api = useApi();
  const [initialStatus, setInitialStatus] = useState<McpStatusSnapshot | null>(null);
  const [legacyService, setLegacyService] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<SigningIn | null>(null);
  const status = snapshot ?? initialStatus;
  const servers = useSteady(status?.servers ?? null);
  const activeSignIn =
    signIn &&
    !servers?.some(
      (s) => s.name === signIn.name && s.status === 'connected' && (signIn.sent || signIn.from !== 'connected'),
    )
      ? signIn
      : null;
  // A reauthorization starts while still connected; observe its new
  // connection attempt before treating the next connected state as completion.
  const attempting =
    signIn?.from === 'connected' && servers?.find((s) => s.name === signIn.name && s.status !== 'connected');
  if (signIn && attempting) setSignIn({ ...signIn, from: attempting.status });
  // Release the completed URL permanently; a later pending state must not revive it.
  if (signIn && !activeSignIn) setSignIn(null);

  async function run(key: string, action: () => Promise<McpTaskStatus>) {
    setBusy(key);
    setError(null);
    try {
      const result = await action();
      setLegacyService(!result.mcp_status);
      setInitialStatus(snapshotOf(result));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  async function refresh() {
    await run('refresh', () => api.taskMcp(sessionId, true));
  }
  useEffect(() => {
    let current = true;
    api
      .taskMcp(sessionId, true)
      .then((r) => {
        if (current) {
          setLegacyService(!r.mcp_status);
          setInitialStatus(snapshotOf(r));
        }
      })
      .catch((e: unknown) => {
        if (current) setError(describeError(e));
      });
    return () => {
      current = false;
    };
  }, [api, sessionId]);

  async function startSignIn(name: string, from: string, again: boolean) {
    setBusy(name);
    setError(null);
    try {
      const started = await api.startMcpSignIn(sessionId, name, again);
      if (started.url) setSignIn({ ...started, name, from, pasted: '', busy: false });
      else setInitialStatus(snapshotOf(await api.taskMcp(sessionId, true)));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  async function finishSignIn(e: SubmitEvent) {
    e.preventDefault();
    if (!signIn) return;
    const current = signIn;
    setSignIn({ ...current, busy: true, error: undefined });
    try {
      await api.finishMcpSignIn(sessionId, current.name, current.pasted.trim());
      setSignIn({ ...current, busy: false, sent: true, pasted: '' });
      if (!status?.supported) void refresh();
    } catch (err) {
      setSignIn({ ...current, busy: false, error: describeError(err) });
    }
  }

  return (
    <PageSection label="MCP servers" end={serversText(servers)}>
      {!status?.ready && !error && <Skeleton label="Reading this thread's MCP servers…" rows={3} />}
      {status?.truncated && (
        <Note tone="warn">Some server states could not fit in this view. Refresh to read current status.</Note>
      )}
      {status && !status.supported && (
        <Note>Live status is unavailable from this provider. Use Refresh to read it again.</Note>
      )}
      {status?.ready && servers?.length === 0 && (
        <Note>This thread has no MCP servers. Add one with Copilot on the server, then apply current settings.</Note>
      )}
      {servers && servers.length > 0 && (
        <List compact aria-label="This thread's MCP servers">
          {servers.map((s) => (
            <ServerRow
              key={s.name}
              sessionId={sessionId}
              legacyService={!snapshot && legacyService}
              s={s}
              busy={busy === s.name}
              signingIn={!!activeSignIn}
              onToggle={(on) => void run(s.name, () => api.taskMcpAction(sessionId, s.name, on ? 'enable' : 'disable'))}
              onRestart={() => void run(s.name, () => api.taskMcpAction(sessionId, s.name, 'restart'))}
              onSignIn={(again) => void startSignIn(s.name, s.status, again)}
            >
              {activeSignIn?.name === s.name && (
                <SignInPanel
                  s={activeSignIn}
                  onPaste={(pasted) => setSignIn({ ...activeSignIn, pasted })}
                  onFinish={(e) => void finishSignIn(e)}
                  onCancel={() => setSignIn(null)}
                />
              )}
            </ServerRow>
          ))}
        </List>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <Quiet>A switch holds until the conversation closes or its settings are applied again.</Quiet>
      <div className="flex items-center gap-1 pointer-coarse:gap-4">
        <Button
          size="sm"
          variant="secondary"
          loading={busy === 'reconnect'}
          disabled={!!busy || !!activeSignIn}
          title="Reads the configuration again, for the next turn"
          onClick={() => void run('reconnect', () => api.reconnectTaskMcp(sessionId))}
        >
          Apply current settings
        </Button>
        <IconButton label="Refresh" size="small" tone="neutral" disabled={!!busy} onClick={() => void refresh()}>
          <RotateCw />
        </IconButton>
      </div>
    </PageSection>
  );
}
