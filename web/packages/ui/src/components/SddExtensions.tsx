import { ChevronDown, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  routeMissing,
  type SpecExtension,
  type SpecExtensionProject,
  type SpecExtensions,
  type SpecState,
} from '../api';
import { cn } from '../lib/cn';
import { Note, useApp } from './common';
import { OrgChip } from './spec/OrgFiles';
import { Button, buttonVariants } from './ui/button';
import { Dialog } from './ui/dialog';
import { Input } from './ui/input';
import { Menu } from './ui/menu';
import { Spinner } from './ui/spinner';

const CHIP =
  'rounded-full bg-fill px-2 font-normal tabular-nums aria-pressed:bg-primary aria-pressed:text-on-primary pointer-coarse:min-h-11';
const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm break-all">{s}</code>;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** read-write in amber, read-only in green, as the catalogs name an extension's effect. */
function EffectChip({ effect }: Readonly<{ effect: string }>) {
  if (!effect) return null;
  return (
    <OrgChip tone={effect === 'read-only' ? 'green' : effect === 'read-write' ? 'amber' : 'plain'}>{effect}</OrgChip>
  );
}

const sourceWord = (e: SpecExtension) => (e.builtin ? 'Built-in' : e.source);

/** Spec Kit's own command for the change, as UAM runs it (the catalog's address goes in its environment, not here). */
function command(action: 'install' | 'remove', e: SpecExtension) {
  if (action === 'remove') return `specify extension remove ${e.id} --force --keep-config`;
  return e.builtin ? `specify extension add ${e.id}` : `specify extension add ${e.id} --version ${e.version}`;
}

/** What Install or Remove is about to change: one extension in one Project, through the instance that listed it. */
interface Change {
  action: 'install' | 'remove';
  ext: SpecExtension;
  project: SpecExtensionProject;
  client: ReturnType<typeof useApi>;
}

/** A row's key, as its `data-extension` names it. */
const rowKey = (e: SpecExtension) => `${e.source}:${e.id}`;

/** The list with `ids` as what Project `projectId` has installed. */
function withInstalled(data: SpecExtensions, projectId: string, ids: string[]): SpecExtensions {
  return {
    ...data,
    extensions: data.extensions.map((e) => {
      const others = e.installed_in.filter((id) => id !== projectId);
      return { ...e, installed_in: ids.includes(e.id) ? [...others, projectId] : others };
    }),
    projects: data.projects.map((p) => (p.id === projectId ? { ...p, installed: ids.length } : p)),
  };
}

/** Filters: `all`, `builtin`, `source:<catalog>`, `category:<name>` or `read-only`. */
function matchesFacet(e: SpecExtension, facet: string) {
  if (facet === 'all') return true;
  if (facet === 'builtin') return e.builtin;
  if (facet === 'read-only') return e.effect === 'read-only';
  const [kind, value] = [facet.slice(0, facet.indexOf(':')), facet.slice(facet.indexOf(':') + 1)];
  return kind === 'source' ? !e.builtin && e.source === value : e.category === value;
}

/**
 * Settings → SDD → Spec Kit extensions (r7 A): the extensions built into `specify` and those in the org catalogs, never
 * the public ones. With Project: All each row says where it is installed and offers Install in…; with one Project
 * picked, Install or Remove for that Project. Both ask first. `initialProject`: Manage's Project.
 */
export function SddExtensions({ initialProject }: Readonly<{ initialProject?: string }>) {
  const api = useApi();
  const { settings, specChanged } = useApp();
  const [project, setProject] = useState(initialProject ?? '');
  const [reload, setReload] = useState({ n: 0, refresh: false });
  // The list is read again on Refresh and when the switch or the catalogs file changes (this page stays mounted).
  const key = `${reload.n}\n${settings.spec_tools !== false}\n${settings.sdd_speckit_catalogs ?? ''}`;
  const [answered, setAnswered] = useState<string | null>(null);
  const [data, setData] = useState<SpecExtensions | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [facet, setFacet] = useState('all');
  const [shown, setShown] = useState<'all' | 'installed' | 'not'>('all');
  const [change, setChange] = useState<Change | null>(null);
  const [changeOpen, setChangeOpenState] = useState(false);
  // Each opening is a new dialog, with no failure left from the last one.
  const [opened, setOpened] = useState(0);
  const [announce, setAnnounce] = useState('');
  // The instance the list came from: another one's list, and its dialog, no longer apply.
  const [client, setClient] = useState(api);
  if (client !== api) {
    setClient(api);
    setData(null);
    setMissing(false);
    setError('');
    setChange(null);
    setChangeOpenState(false);
    setAnnounce('');
  }
  const current = useRef(api);
  useEffect(() => {
    current.current = api;
  }, [api]);
  /** Each read and each change takes the next number: a read's answer lands only when nothing started after it. */
  const seq = useRef(0);
  /** Whether the dialog is open now, for its closing to tell a newer opening apart. */
  const openNow = useRef(false);
  const setChangeOpen = (open: boolean) => {
    openNow.current = open;
    setChangeOpenState(open);
  };

  useEffect(() => {
    const controller = new AbortController();
    const n = ++seq.current;
    api.specExtensions(reload.refresh, controller.signal).then(
      (d) => {
        if (n === seq.current) {
          setData(d);
          setError('');
        }
        setAnswered(key);
      },
      (e: unknown) => {
        if (controller.signal.aborted) return;
        // An older service has no extensions route: the part stays away.
        if (routeMissing(e)) setMissing(true);
        else if (n === seq.current) setError(describeError(e));
        setAnswered(key);
      },
    );
    return () => controller.abort();
  }, [api, reload, key]);

  // Without `specify` there is nothing to list; with the spec tools switched off, the service's note says so.
  if (missing || (data && !data.found && !data.note && !error)) return null;
  const loading = answered !== key;
  const projects = data?.projects ?? [];
  const picked = projects.find((p) => p.id === project && p.speckit);
  const pick = (id: string) => {
    setProject(id);
    setFacet('all');
    setShown('all');
  };
  const ask = (action: Change['action'], ext: SpecExtension, p: SpecExtensionProject) => {
    setChange({ action, ext, project: p, client: api });
    setOpened((n) => n + 1);
    setChangeOpen(true);
  };
  /** Install or Remove went through: the answer's spec state is the Project's extensions now. */
  const done = (c: Change, state: SpecState) => {
    if (c.client !== current.current) return;
    seq.current++;
    const ids = state.extensions?.map((x) => x.id) ?? [];
    setData((cur) => cur && withInstalled(cur, c.project.id, ids));
    setChangeOpen(false);
    setAnnounce(
      c.action === 'install'
        ? `Installed ${c.ext.name} in ${c.project.name}.`
        : `Removed ${c.ext.name} from ${c.project.name}.`,
    );
    // Open Feature panels read their Project's extensions again.
    specChanged?.();
  };
  /** Focus after the dialog: the row's control, else the list's title when the row moved out of view. */
  const focusAfter = (c: Change) => () =>
    document.querySelector<HTMLElement>(`[data-extension="${CSS.escape(rowKey(c.ext))}"] button:not(:disabled)`) ??
    document.getElementById('sdd-extensions-title');

  const all = data?.extensions ?? [];
  const words = query.trim().toLowerCase();
  const found = all.filter(
    (e) =>
      matchesFacet(e, facet) &&
      (!words || [e.name, e.id, e.description, e.author, e.category].join(' ').toLowerCase().includes(words)),
  );
  const isIn = (e: SpecExtension) => !!picked && e.installed_in.includes(picked.id);
  const installedCount = found.filter(isIn).length;
  let list = found;
  if (picked) {
    // Installed ones first, then what the Project can still install.
    list = [...found.filter(isIn), ...found.filter((e) => !isIn(e))];
    if (shown === 'installed') list = list.filter(isIn);
    else if (shown === 'not') list = list.filter((e) => !isIn(e));
  }
  const sources = [
    ...(all.some((e) => e.builtin) ? [{ facet: 'builtin', label: 'Built-in' }] : []),
    ...[...new Set(all.filter((e) => !e.builtin).map((e) => e.source))].map((s) => ({
      facet: `source:${s}`,
      label: s,
    })),
  ];
  const categories = [...new Set(all.map((e) => e.category).filter(Boolean))];
  const readOnly = all.some((e) => e.effect === 'read-only');
  // A filter whose catalog or category left the list shows all again.
  const facets = [
    'all',
    ...sources.map((x) => x.facet),
    ...categories.map((c) => `category:${c}`),
    ...(readOnly ? ['read-only'] : []),
  ];
  if (data && !facets.includes(facet)) setFacet('all');
  const facetChip = (f: string, label: string) => (
    <Button
      key={f}
      variant="ghost"
      size="xs"
      aria-pressed={facet === f}
      className={CHIP}
      onClick={() => setFacet(facet === f ? 'all' : f)}
    >
      {label}
    </Button>
  );
  const dot = (
    <span aria-hidden="true" className="px-0.5 text-muted">
      ·
    </span>
  );

  return (
    <section aria-labelledby="sdd-extensions-title" className="flex flex-col gap-3 border-t border-hairline pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="sdd-extensions-title" tabIndex={-1} className="min-w-0 flex-1 text-ui outline-hidden">
          <span className="font-semibold text-ink">Spec Kit extensions</span>{' '}
          <span className="text-muted">Built-in and from your org catalogs</span>
        </h3>
        <Button
          size="sm"
          variant="ghost"
          className="text-muted"
          disabled={loading}
          onClick={() => setReload((r) => ({ n: r.n + 1, refresh: true }))}
        >
          {loading && data ? <Spinner /> : <RefreshCw />}
          Refresh
        </Button>
      </div>
      <p role="status" className="sr-only">
        {announce}
      </p>
      {data && !data.found ? (
        <>
          {data.note && <p className="text-ui text-muted">{data.note}</p>}
          {error && (
            <Note tone="error" role="alert">
              Could not read the extensions again: {error}
            </Note>
          )}
        </>
      ) : !data ? (
        error ? (
          <Note tone="error" role="alert">
            Could not read the extensions: {error}
          </Note>
        ) : (
          <p role="status" className="flex items-center gap-2 text-ui text-muted">
            <Spinner />
            Reading the extensions…
          </p>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              aria-label="Search extensions"
              placeholder="Search extensions"
              className="min-w-0 flex-1 basis-56"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Menu.Root>
              <Menu.Trigger
                render={
                  <Button variant="secondary" className={cn('max-w-full', picked && 'ring-1 ring-ink ring-inset')} />
                }
              >
                <span className="truncate">Project: {picked?.name ?? 'All'}</span>
                <ChevronDown />
              </Menu.Trigger>
              <Menu.Content className="min-w-60">
                <Menu.RadioGroup value={picked?.id ?? ''} onValueChange={(v) => pick(v as string)}>
                  <Menu.RadioItem value="" closeOnClick>
                    All Projects
                  </Menu.RadioItem>
                  <Menu.Separator />
                  <Menu.Label>Spec Kit Projects</Menu.Label>
                  {projects.map((p) => (
                    <Menu.RadioItem key={p.id} value={p.id} disabled={!p.speckit} closeOnClick>
                      <span className="flex w-full items-baseline gap-3">
                        <span className="min-w-0 truncate">{p.name}</span>
                        <span className="ml-auto shrink-0 text-caption text-muted">
                          {p.speckit ? `${p.installed} installed` : 'no Spec Kit'}
                        </span>
                      </span>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Content>
            </Menu.Root>
          </div>
          {error && (
            <Note tone="error" role="alert">
              Could not read the extensions again: {error}
            </Note>
          )}
          {data.catalogs
            .filter((c) => c.error)
            .map((c) => (
              <p key={c.name} className="rounded-md bg-warning-wash px-2.5 py-2 text-caption text-warning">
                Couldn't load the {c.name} catalog: {c.error}. Showing the other catalogs.
              </p>
            ))}
          {data.note && <p className="text-caption text-muted">{data.note}</p>}
          <div role="group" aria-label="Filter extensions" className="flex flex-wrap items-center gap-1">
            {picked ? (
              <>
                {(
                  [
                    ['all', 'All'],
                    ['installed', `Installed (${installedCount})`],
                    ['not', `Not installed (${found.length - installedCount})`],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    variant="ghost"
                    size="xs"
                    aria-pressed={shown === value}
                    className={CHIP}
                    onClick={() => setShown(value)}
                  >
                    {label}
                  </Button>
                ))}
                {sources.length > 0 && dot}
                {sources.map((s) => facetChip(s.facet, s.label))}
              </>
            ) : (
              <>
                {facetChip('all', 'All')}
                {sources.map((s) => facetChip(s.facet, s.label))}
                {(categories.length > 0 || readOnly) && dot}
                {categories.map((c) => facetChip(`category:${c}`, c))}
                {readOnly && facetChip('read-only', 'read-only')}
              </>
            )}
          </div>
          <ul aria-label="Spec Kit extensions" className="flex flex-col divide-y divide-hairline">
            {list.map((e) => (
              <ExtensionRow
                key={rowKey(e)}
                ext={e}
                picked={picked}
                installed={isIn(e)}
                projects={projects}
                busy={loading}
                onAsk={ask}
              />
            ))}
          </ul>
          {list.length === 0 && <p className="text-ui text-muted">No extensions match.</p>}
        </>
      )}
      {change && (
        <ChangeDialog
          key={opened}
          change={change}
          catalogUrl={data?.catalogs.find((c) => c.name === change.ext.source)?.url ?? ''}
          open={changeOpen}
          onOpenChange={setChangeOpen}
          onClosed={() => !openNow.current && setChange(null)}
          // The answer has the Project's extensions after the command: the list is not read again.
          onDone={(state) => done(change, state)}
          finalFocus={focusAfter(change)}
        />
      )}
    </section>
  );
}

function ExtensionRow({
  ext: e,
  picked,
  installed,
  projects,
  busy,
  onAsk,
}: Readonly<{
  ext: SpecExtension;
  picked?: SpecExtensionProject;
  installed: boolean;
  projects: SpecExtensionProject[];
  /** The list is being read again: no change starts until it is in. */
  busy: boolean;
  onAsk: (action: Change['action'], ext: SpecExtension, p: SpecExtensionProject) => void;
}>) {
  const where = projects.filter((p) => e.installed_in.includes(p.id)).map((p) => p.name);
  let action;
  if (picked && installed)
    action = (
      <>
        <OrgChip tone="green">Installed</OrgChip>
        <Button size="sm" aria-label={`Remove ${e.name}`} disabled={busy} onClick={() => onAsk('remove', e, picked)}>
          Remove
        </Button>
      </>
    );
  else if (!e.installable)
    action = (
      <>
        <OrgChip tone="plain">Search only</OrgChip>
        {e.repository.startsWith('https://') && (
          <a
            href={e.repository}
            target="_blank"
            rel="noreferrer"
            aria-label={`Repository of ${e.name}`}
            className={buttonVariants({ size: 'sm' })}
          >
            Repository
          </a>
        )}
      </>
    );
  else if (picked)
    action = (
      <Button
        size="sm"
        variant="ink"
        aria-label={`Install ${e.name}`}
        disabled={busy}
        onClick={() => onAsk('install', e, picked)}
      >
        Install
      </Button>
    );
  else
    action = (
      <Menu.Root>
        <Menu.Trigger
          disabled={busy}
          render={<Button size="sm" variant="secondary" aria-label={`Install ${e.name} in…`} />}
        >
          Install in…
          <ChevronDown />
        </Menu.Trigger>
        <Menu.Content>
          <Menu.Group>
            <Menu.Label>Install {e.name} in</Menu.Label>
            <Menu.Actions
              items={projects.map((p) => {
                const has = e.installed_in.includes(p.id);
                return {
                  key: p.id,
                  label: p.name,
                  disabled: !p.speckit || has,
                  end:
                    !p.speckit || has ? (
                      <span className="text-caption text-muted">{has ? 'Installed' : 'no Spec Kit'}</span>
                    ) : undefined,
                  onSelect: () => onAsk('install', e, p),
                };
              })}
            />
          </Menu.Group>
        </Menu.Content>
      </Menu.Root>
    );
  return (
    <li
      aria-label={e.name}
      data-extension={rowKey(e)}
      className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 first:pt-0"
    >
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-md bg-fill text-ui font-semibold text-body"
      >
        {e.name.charAt(0).toUpperCase()}
      </span>
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
        <p className="flex flex-wrap items-baseline gap-x-1.5 text-ui font-semibold text-ink">
          {e.name}
          <span className="text-caption font-normal text-muted">
            {[e.version, e.author].filter(Boolean).join(' · ')}
          </span>
        </p>
        {e.description && <p className="text-ui text-body">{e.description}</p>}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
          <OrgChip tone="plain">{sourceWord(e)}</OrgChip>
          <EffectChip effect={e.effect} />
          {e.category && <span>{e.category}</span>}
          {!picked && where.length > 0 && <span className="text-success">Installed in {where.join(', ')}</span>}
        </p>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">{action}</div>
    </li>
  );
}

/** Install or Remove's confirmation (r7 A): what UAM runs, where from and what it adds, then Spec Kit's answer. */
function ChangeDialog({
  change: { action, ext: e, project },
  catalogUrl,
  open,
  onOpenChange,
  onClosed,
  onDone,
  finalFocus,
}: Readonly<{
  change: Change;
  catalogUrl: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
  finalFocus: () => HTMLElement | null;
  /** The command went through: the Project's spec state after it. */
  onDone: (state: SpecState) => void;
}>) {
  const api = useApi();
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<{ reason: string; tail?: string } | null>(null);
  // A second press before the first re-renders must not run the command twice.
  const inFlight = useRef(false);
  const install = action === 'install';
  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    setFailure(null);
    try {
      const r = await api.changeSpecExtension(project.id, { action, id: e.id, version: e.version, source: e.source });
      if (r.ok) onDone(r.state);
      else setFailure({ reason: `Spec Kit ended with exit code ${r.exit_code}.`, tail: r.stderr_tail.trim() });
    } catch (err) {
      setFailure({ reason: describeError(err) });
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  }
  return (
    <Dialog
      open={open}
      finalFocus={finalFocus}
      onOpenChange={(o) => !running && onOpenChange(o)}
      onClosed={onClosed}
      className="max-w-sheet-wide"
      title={
        <span className="flex items-start gap-3">
          <span className="min-w-0 flex-1 break-words">
            {install ? `Install ${e.name} in ${project.name}` : `Remove ${e.name} from ${project.name}`}
          </span>
          <span className="mt-1 shrink-0">
            <EffectChip effect={e.effect} />
          </span>
        </span>
      }
      footer={
        <>
          <span className="mr-auto self-center text-caption text-muted max-sm:basis-full">
            Not committed. Review it in Changes.
          </span>
          <Button disabled={running} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant={install ? 'ink' : 'danger'} loading={running} disabled={running} onClick={() => void run()}>
            {install ? 'Install' : 'Remove'}
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-ui">
        <dt className="text-muted">UAM runs</dt>
        <dd className="min-w-0">{code(command(action, e))}</dd>
        <dt className="text-muted">From</dt>
        <dd className="min-w-0">
          {e.builtin ? (
            'Built-in'
          ) : (
            <>
              {e.source} catalog{catalogUrl && <> · {code(catalogUrl)}</>}
            </>
          )}
        </dd>
        {install && (
          <>
            <dt className="text-muted">Adds</dt>
            <dd className="min-w-0">
              {plural(e.commands, 'command')}, {plural(e.hooks, 'hook')}
            </dd>
          </>
        )}
      </dl>
      {install ? (
        <p className="mt-4 rounded-md bg-warning-wash px-2.5 py-2 text-ui text-warning">
          An extension's scripts and hooks run in this Project's Threads. Install only what your team trusts.
        </p>
      ) : (
        <p className="mt-4 text-ui text-body">Keeps its config files.</p>
      )}
      {failure && (
        <div role="alert" className="mt-3 flex flex-col gap-1.5">
          <p className="text-ui text-error">{failure.reason}</p>
          {failure.tail && (
            <pre className="max-h-48 overflow-auto rounded-md bg-sunken p-2 font-mono text-code-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-body">
              {failure.tail}
            </pre>
          )}
        </div>
      )}
    </Dialog>
  );
}
