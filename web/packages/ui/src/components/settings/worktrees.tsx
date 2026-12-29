import { FolderOpen, TriangleAlert } from 'lucide-react';
import { Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  DEFAULT_BRANCH_PREFIX,
  ApiError,
  describeError,
  offers,
  type CheckCommandFound,
  type CleanResult,
  type DiskInfo,
  type KeptBranch,
  type Project,
  type WorktreeEntry,
  type Worktrees,
} from '../../api';
import { cn } from '../../lib/cn';
import { cleanedText, counted, percentFree, sizeText, worktreeSizeText } from '../../lib/worktrees';
import { useApp, Note, ProjectBadge, Skeleton, dateTime, timeAgo, useMinuteTick } from '../common';
import { Field, Row } from '../TaskDefaults';
import { TaskList } from '../taskActions';
import { Collapse, usePresence } from '../ui/collapse';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { HelpTip } from '../ui/tooltip';
import { SETTINGS_SEGMENTS, SwitchRow, type AddSetting, type SearchSources, type SettingsSave } from './parts';
import { BranchRow, WorktreeRow } from './worktree-rows';
import { lazyAgain } from '../../lib/lazyAgain';

const RULE =
  'Settling, archiving or deleting a thread removes its worktree. The branch UAM made for it goes too once its work is merged: at that moment, or with the check that runs every hour and also settles a thread whose work is merged. A worktree with changes not committed is kept until you remove it here. Using the thread again brings it back.';
// A part of the page, as every Settings section: the dialog is the one raised surface, so it draws no card of its own.
const card = 'flex flex-col gap-2 px-1';
/** While a size is still being measured, the sizes are read again this often. */
const MEASURING_POLL_MS = 3000;
const MB = 1024 ** 2;
/** Floor for worktree size bar scaling so tiny/0-byte worktrees never render a full-width bar. */
const MIN_BAR_BYTES = 10 * MB;

/**
 * Settings → Projects & worktrees (mock C, "storage first"): the folders new projects and worktrees go in, the disk
 * with its 10% line, the Thread worktrees biggest first with what removing each would lose, and the ones settling
 * removed on its own. `projectFolder` is the default project location's field, shown first in Folders; `branches` is
 * where new threads start, the branch prefix field (BranchPrefixField) and the switch for the remote, shown in Branches; each Project's setup command follows (SetupCard), and
 * `checkGate` says the Check gate is on in Features, which shows each Project's check command (CheckGateCard).
 */
export function WorktreesSettings({
  projectFolder,
  branches,
  checkGate = false,
}: Readonly<{
  projectFolder?: ReactNode;
  branches?: ReactNode;
  checkGate?: boolean;
}>) {
  const api = useApi();
  const [list, setList] = useState<Worktrees | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(
    (sizes = false) =>
      api.worktrees(sizes).then(
        (l) => {
          if (!mounted.current) return;
          setList(l);
          setError(null);
        },
        (e: unknown) => {
          if (mounted.current) setError(describeError(e));
        },
      ),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const measuring = !!list?.worktrees.some((w) => w.size_bytes === undefined);
  useEffect(() => {
    if (!measuring) return;
    let active = true;
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setTimeout(() => {
        void load(true).finally(() => {
          if (active) schedule();
        });
      }, MEASURING_POLL_MS);
    };
    schedule();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [measuring, load]);
  if (!list)
    return error ? (
      <Note tone="error" role="alert">
        Could not read the worktrees: {error}
      </Note>
    ) : (
      <Skeleton label="Reading the worktrees…" rows={3} />
    );
  const total = list.worktrees.reduce((n, w) => n + (w.size_bytes ?? 0), 0);
  return (
    <>
      <FolderCard list={list} projectFolder={projectFolder} />
      {branches && (
        <section aria-labelledby="worktrees-branches-title" className={cn(card, 'gap-4')}>
          <h2 id="worktrees-branches-title" className="text-title text-ink">
            Branches
          </h2>
          {branches}
        </section>
      )}
      <SetupCard />
      {checkGate && <CheckGateCard />}
      {list.disk && <DiskCard disk={list.disk} worktrees={total} />}
      <WorktreeList list={list} total={total} measuring={measuring} onChanged={() => load()} />
      {list.removed.length > 0 && <RemovedCard list={list} />}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </>
  );
}

/**
 * Each Project's setup command, run once in each new worktree before its first message. Nothing is found or suggested
 * for it: only what the owner types here runs. A Project that can have no worktree is left out.
 */
export function SetupCard() {
  const { projects } = useContext(TaskList);
  const rows = projects.filter((p) => !p.scratch && (p.setup_command || offers(p, 'worktree')));
  if (!rows.length) return null;
  return (
    <section aria-labelledby="setup-commands" className={card}>
      <h2 id="setup-commands" tabIndex={-1} className="text-title text-ink outline-hidden">
        Worktree setup
      </h2>
      <p className="text-caption text-muted">
        A Project&apos;s command runs once in each new worktree, before the first message goes to the agent. The files
        that <code className="font-mono text-code-sm">.worktreeinclude</code> names are copied first.{' '}
        <code className="font-mono text-code-sm">$UAM_PORT_BASE</code> is the first of ten ports the worktree has to
        itself.
      </p>
      <ul aria-label="Worktree setup">
        {rows.map((p) => (
          <CommandRow
            key={p.id}
            project={p}
            kind="setup"
            own={p.setup_command}
            where={p.setup_command ? 'Runs in each new worktree' : 'Off'}
            placeholder="e.g. npm ci"
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * The Check gate's commands (mock 1B), shown while the gate is on in Features: each Project's check command, found in
 * its files or set here with Change or Set (empty goes back to the one found). Read each time the card mounts: a
 * Project's files may have changed.
 */
export function CheckGateCard() {
  const api = useApi();
  const { projects } = useContext(TaskList);
  const [found, setFound] = useState<Record<string, CheckCommandFound> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.checkCommands().then(
      (f) => live && (setFound(f), setError(null)),
      (e: unknown) => live && setError(describeError(e)),
    );
    return () => {
      live = false;
    };
  }, [api]);
  return (
    <section aria-labelledby="check-commands" className={card}>
      <h2 id="check-commands" tabIndex={-1} className="text-title text-ink outline-hidden">
        Check commands
      </h2>
      <p className="text-caption text-muted">
        The Check gate runs a Project&apos;s command after a turn that edited files, in Allow all threads only.
      </p>
      {error && (
        <Note tone="error" role="alert">
          Could not look for the check commands: {error}
        </Note>
      )}
      {!error && (
        <ul aria-label="Check commands">
          {projects
            .filter((p) => !p.scratch)
            .map((p) => (
              <CheckCommandRow key={p.id} project={p} found={found?.[p.id]} looking={!found} />
            ))}
        </ul>
      )}
    </section>
  );
}

/** One Project's check command: the one set here, else the one found and where. */
function CheckCommandRow({
  project,
  found,
  looking,
}: Readonly<{ project: Project; found?: CheckCommandFound; looking: boolean }>) {
  const own = project.check_command;
  let where = 'No check command found; the gate skips this Project.';
  if (own) where = 'Set here';
  else if (found) where = `Found in ${found.found_in}`;
  else if (looking) where = 'Looking for a check command…';
  return (
    <CommandRow
      project={project}
      kind="check"
      own={own}
      found={found?.command}
      where={where}
      placeholder={found?.command ?? 'e.g. go test ./...'}
    />
  );
}

/** A Project's check or setup command (`own`, else the one `found`) and `where` it comes from, with Change or Set opening its field; saved empty, it is taken away. */
function CommandRow({
  project,
  kind,
  own,
  found,
  where,
  placeholder,
}: Readonly<{
  project: Project;
  kind: 'check' | 'setup';
  own?: string;
  found?: string;
  where: string;
  placeholder: string;
}>) {
  const api = useApi();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const command = own ?? found;
  const save = (value: string) => {
    // The found command typed back is no override: it keeps following the Project's files.
    const next = !own && value === found ? '' : value;
    if (next === (own ?? '')) {
      setDraft(null);
      return;
    }
    setSaving(true);
    api
      .updateProject(project.id, kind === 'check' ? { check_command: next } : { setup_command: next })
      .then(
        () => {
          setDraft(null);
          setError(null);
        },
        (e: unknown) => setError(describeError(e)),
      )
      .finally(() => setSaving(false));
  };
  const fieldId = `${kind}-command-${project.id}`;
  const input = useRef<HTMLInputElement>(null);
  const editing = draft !== null;
  // Change or Set opened the field to type in.
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-hairline py-3 last:pb-0">
      <div className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="truncate text-ui text-ink">{project.name}</span>
        <span className="text-caption text-muted">{where}</span>
      </div>
      {draft === null ? (
        <div className="flex min-w-0 items-center gap-2">
          {command && <code className="truncate font-mono text-code-sm text-ink">{command}</code>}
          <Button
            variant="link"
            aria-label={`${command ? 'Change' : 'Set'} the ${kind} command of ${project.name}`}
            onClick={() => setDraft(command ?? '')}
          >
            {command ? 'Change' : 'Set'}
          </Button>
        </div>
      ) : (
        <form
          className="flex min-w-0 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving) save(draft.trim());
          }}
        >
          <Input
            id={fieldId}
            aria-label={`${kind === 'check' ? 'Check' : 'Setup'} command of ${project.name}`}
            className="w-64 min-w-0 font-mono text-code-sm"
            spellCheck={false}
            autoComplete="off"
            ref={input}
            placeholder={placeholder}
            value={draft}
            readOnly={saving}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="primary" size="sm" disabled={saving}>
            Save
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </form>
      )}
      {error && (
        <Note tone="error" role="alert" className="basis-full">
          {error}
        </Note>
      )}
    </li>
  );
}

/** The prefix of the branches new Threads get: typed, saved with Save or Enter, '' for none. A refused draft stays for retry. */
export function BranchPrefixField({
  prefix,
  saving,
  onSave,
}: Readonly<{ prefix: string; saving: boolean; onSave: (prefix: string) => Promise<boolean> }>) {
  const [draft, setDraft] = useState<string | null>(null);
  // The draft the service refused, marked until it changes.
  const [refused, setRefused] = useState(false);
  const value = draft ?? prefix;
  const changed = value.trim() !== prefix;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && changed)
          void onSave(value.trim()).then((saved) => {
            setRefused(!saved);
            if (saved) setDraft(null);
          });
      }}
    >
      <Field
        id="branch-prefix"
        label="Branch prefix"
        hintVisible
        hint={`New branches are named like ${prefix}fix-login. Leave empty for no prefix; a prefix not ending in / or - gets a /. A project can set its own in Edit project. Branches made before keep their names.`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="branch-prefix"
            className="min-w-0 flex-1 basis-48 font-mono text-code-sm"
            spellCheck={false}
            autoComplete="off"
            placeholder="No prefix"
            aria-describedby="branch-prefix-hint"
            aria-invalid={refused || undefined}
            value={value}
            readOnly={saving}
            onChange={(e) => {
              setDraft(e.target.value);
              setRefused(false);
            }}
          />
          <Button type="submit" variant="primary" disabled={saving || !changed}>
            Save
          </Button>
        </div>
      </Field>
    </form>
  );
}

/** The disk: free of total, a bar of everything else, the worktrees and free space, and the 10% line. */
function DiskCard({ disk, worktrees }: Readonly<{ disk: DiskInfo; worktrees: number }>) {
  const other = Math.max(0, disk.total_bytes - disk.free_bytes - worktrees);
  const width = (n: number) => `${(n / disk.total_bytes) * 100}%`;
  const legend = (swatch: string, label: string, value?: number) => (
    <span className="flex items-center gap-1.5">
      <span aria-hidden="true" className={cn('size-2.5 rounded-xs', swatch)} />
      {label}
      {value !== undefined && <span className="text-ink tabular-nums">{sizeText(value)}</span>}
    </span>
  );
  return (
    <section aria-labelledby="worktrees-disk-title" className={cn(card, 'gap-4')}>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 id="worktrees-disk-title" className="text-title text-ink">
          Disk
        </h2>
        <span className={cn('flex items-center gap-1.5 text-ui tabular-nums', disk.low ? 'text-warning' : 'text-body')}>
          {disk.low && <TriangleAlert aria-hidden="true" className="size-4 self-center" />}
          <span className="font-medium">{sizeText(disk.free_bytes)} free</span> of {sizeText(disk.total_bytes)} ·{' '}
          {percentFree(disk)}%{disk.low && <span className="font-medium">· below 10%</span>}
        </span>
      </div>
      <div className="relative pb-4">
        <div
          role="img"
          aria-label={`Worktrees ${sizeText(worktrees)}, everything else ${sizeText(other)}, free ${sizeText(disk.free_bytes)}`}
          className="flex h-3 overflow-hidden rounded-xs bg-sunken"
        >
          <span className="h-full bg-hairline-strong" style={{ width: width(other) }} />
          <span className="h-full border-l-2 border-raised bg-accent" style={{ width: width(worktrees) }} />
          <span className={cn('h-full flex-1 border-l-2 border-raised', disk.low ? 'bg-warning-wash' : 'bg-sunken')} />
        </div>
        {/* The 10% line: the warning starts once free space falls right of it. */}
        <span aria-hidden="true" className="absolute -top-1 right-[10%] h-5 w-px bg-ink" />
        <span aria-hidden="true" className="absolute top-4 right-[10%] translate-x-1/2 text-meta text-muted">
          10%
        </span>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-caption text-muted">
        {legend('bg-accent', 'UAM worktrees', worktrees)}
        {legend('bg-hairline-strong', 'Everything else', other)}
        {legend(disk.low ? 'bg-warning-wash ring-1 ring-warning' : 'bg-sunken ring-1 ring-hairline-strong', 'Free')}
      </div>
    </section>
  );
}

/** What of the list is being confirmed: a worktree with files that would be lost, or a branch nothing proves merged. */
type Asked = { worktree: WorktreeEntry; branch?: undefined } | { branch: KeptBranch; worktree?: undefined };

/** The worktrees biggest first, then the branches UAM made that have no folder, each with why it stays, and one clean-up of all that is merged. */
function WorktreeList({
  list,
  total,
  measuring,
  onChanged,
}: Readonly<{ list: Worktrees; total: number; measuring: boolean; onChanged: () => Promise<void> }>) {
  const api = useApi();
  const { projects } = useContext(TaskList);
  const onRemote = !useApp().settings.keep_remote_branches;
  const confirm = useConfirm<Asked>();
  const [busy, setBusy] = useState<'one' | 'all' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cleaned, setCleaned] = useState<CleanResult | null>(null);
  const branches = list.branches ?? [];
  const none = !list.worktrees.length && !branches.length;
  const largest = Math.max(MIN_BAR_BYTES, ...list.worktrees.map((w) => w.size_bytes ?? 0));
  // What it did is said once the list shows it.
  const run = async (what: 'one' | 'all', work: () => Promise<CleanResult | void>) => {
    setBusy(what);
    setError(null);
    setCleaned(null);
    let done: CleanResult | void = undefined;
    try {
      done = await work();
    } catch (e) {
      setError(describeError(e));
    }
    await onChanged();
    setBusy(null);
    if (done) setCleaned(done);
  };
  const remove = (w: WorktreeEntry, force: boolean) =>
    run('one', async () => {
      try {
        await api.removeWorktree(w.path, force);
        confirm.close();
      } catch (e) {
        if (!(e instanceof ApiError) || e.body.code !== 'worktree_unsaved' || force) throw e;
        // Changes appeared since the list was read: ask, as for a row that showed them.
        confirm.ask({
          worktree: { ...w, uncommitted: Number((e.body.refs as string[] | undefined)?.[0]) || w.uncommitted || 1 },
        });
      }
    });
  const removeBranch = (b: KeptBranch) => run('one', () => api.removeBranch(b).finally(confirm.close));
  const projectOf = (id?: string) => projects.find((p) => p.id === id);
  const { worktree, branch } = confirm.target ?? {};
  return (
    <section aria-labelledby="worktrees-title" className={card}>
      {/* On a phone the button is a row of its own: 18px below, the 44px that it and the help above react on just meet. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pointer-coarse:gap-y-4.5">
        <div className="flex shrink-0 items-center gap-1">
          <h2 id="worktrees-title" className="text-title text-ink">
            Worktrees and branches
          </h2>
          <HelpTip label="Worktrees and branches" id="worktrees-help">
            {RULE}
          </HelpTip>
        </div>
        {!none && (
          <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-ui text-body tabular-nums">
              {[
                list.worktrees.length > 0 &&
                  `${counted(list.worktrees.length, 'worktree')} · ${measuring ? '≥ ' : ''}${worktreeSizeText(total)}`,
                branches.length > 0 && counted(branches.length, 'other branch', 'other branches'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <Button size="sm" disabled={busy !== null} onClick={() => void run('all', () => api.cleanMerged())}>
              {busy === 'all' ? 'Cleaning up…' : onRemote ? 'Clean up merged, also on origin' : 'Clean up merged'}
            </Button>
          </div>
        )}
      </div>
      <div role="status">{cleaned && <Note>{cleanedText(cleaned)}</Note>}</div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <RemoteBranches remote={list.remote} />
      {none ? (
        <Note>No worktrees. A thread started in a new worktree is listed here.</Note>
      ) : (
        <ul aria-label="Worktrees and branches" className="-mx-2 flex flex-col">
          {list.worktrees.map((w) => (
            <WorktreeRow
              key={w.path}
              w={w}
              project={projectOf(w.project_id)}
              largest={largest}
              busy={busy !== null}
              onRemove={() => (w.uncommitted > 0 ? confirm.ask({ worktree: w }) : void remove(w, false))}
            />
          ))}
          {branches.map((b) => (
            <BranchRow
              key={`${b.project_id}:${b.branch}`}
              b={b}
              project={projectOf(b.project_id)}
              busy={busy !== null}
              onDelete={() => confirm.ask({ branch: b })}
            />
          ))}
        </ul>
      )}
      <AlertDialog
        {...confirm.props}
        className="max-w-88"
        title={branch ? 'Delete this branch?' : 'Remove this worktree?'}
        description={branch ? branchLoss(branch) : worktree && worktreeLoss(worktree)}
        confirmLabel={branch ? 'Delete branch' : 'Remove worktree'}
        busy={busy !== null}
        onConfirm={() => {
          if (worktree) void remove(worktree, true);
          else if (branch) void removeBranch(branch);
        }}
      >
        {(branch ?? worktree)?.branch && (
          <p className="mt-1 text-caption text-muted">
            Branch{' '}
            <Chip fill="well" className="h-auto px-1 font-mono text-ink">
              {(branch ?? worktree)?.branch}
            </Chip>
            {worktree &&
              ` stays${worktree.unpushed ? `, with ${counted(worktree.unpushed, 'commit')} not pushed` : ''}.`}
            {branch && (branch.pushed ? ' stays on origin.' : ' is not on origin.')}
          </p>
        )}
      </AlertDialog>
    </section>
  );
}

const worktreeLoss = (w: WorktreeEntry) =>
  `${w.uncommitted} ${w.uncommitted === 1 ? 'file is' : 'files are'} not committed and will be lost.`;

/**
 * What deleting an unproven branch loses, by the commits that are nowhere else. What a reset or an amend took off it is
 * only in its reflog, which goes too and is not counted.
 */
const branchLoss = (b: KeptBranch) =>
  b.commits
    ? `${b.commits} ${b.commits === 1 ? 'commit is' : 'commits are'} on no other branch and will be lost.`
    : 'Its commits are also on another branch or on origin. Older versions of them, from before a reset or an amend, are lost.';

/** What UAM did with the copies on origin, and the ones that stay there, by the reason. */
function RemoteBranches({ remote }: Readonly<{ remote?: Worktrees['remote'] }>) {
  if (!remote) return null;
  const reasons = new Map<string, string[]>();
  for (const r of remote.refused ?? []) reasons.set(r.reason, [...(reasons.get(r.reason) ?? []), r.branch]);
  return (
    <>
      {remote.deleted > 0 && (
        <Note>UAM also deleted {counted(remote.deleted, 'merged branch', 'merged branches')} on origin.</Note>
      )}
      {[...reasons].map(([reason, branches]) => (
        <Note key={reason}>
          {branches.length === 1 ? `${branches[0]} stays` : `${branches.length} branches stay`} on origin: “{reason}”
          UAM tries again when you choose the clean-up.
        </Note>
      ))}
    </>
  );
}

/** The worktrees settling removed on its own, newest first, faded: proof the cleanup runs. */
function RemovedCard({ list }: Readonly<{ list: Worktrees }>) {
  const { projects } = useContext(TaskList);
  useMinuteTick();
  return (
    <section aria-labelledby="worktrees-removed-title" className={card}>
      <div className="flex items-center gap-1">
        <h2 id="worktrees-removed-title" className="text-title text-ink">
          Removed on settling
        </h2>
        <HelpTip label="Removed on settling" id="worktrees-removed-help">
          {RULE}
        </HelpTip>
      </div>
      <ul aria-label="Removed on settling" className="-mx-2 flex flex-col">
        {list.removed.map((r) => {
          const project = projects.find((p) => p.id === r.project_id);
          return (
            <li
              key={`${r.path}:${r.at}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 rounded-sm px-2 py-2 text-ui text-muted sm:flex sm:min-h-9 sm:items-center sm:py-1.5"
            >
              <div className="flex min-w-0 items-center gap-2 sm:flex-1">
                {project ? (
                  <ProjectBadge badge={project.badge} className="opacity-60" />
                ) : (
                  <span aria-hidden="true" className="mx-1 inline-block size-2 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{r.thread || 'New thread'}</span>
              </div>
              <div className="col-span-full row-start-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-6 text-caption sm:col-span-1 sm:row-start-auto sm:max-w-[55%] sm:pl-0">
                <span className="min-w-0 truncate font-mono text-code-sm">{r.branch}</span>
                {r.branch_removed && <span className="shrink-0">merged, branch removed</span>}
                {r.size_bytes !== undefined && (
                  <span className="shrink-0 text-right tabular-nums">{worktreeSizeText(r.size_bytes)} freed</span>
                )}
              </div>
              <time
                dateTime={r.at}
                title={dateTime(r.at)}
                className="col-start-2 row-start-1 shrink-0 text-right text-caption tabular-nums sm:w-16"
              >
                {timeAgo(r.at)}
              </time>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** `path` with the home folder as ~, when the default folder (<home>/.uam/worktrees) gives it away. */
function homePath(path: string, defaultRoot?: string): string {
  const home = defaultRoot?.endsWith('/.uam/worktrees') ? defaultRoot.slice(0, -'/.uam/worktrees'.length) : '';
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

/**
 * Folders: where Add project starts, then where new worktrees go. That place is the Copilot CLI's own rule
 * (`worktreePathTemplate`, else inside the repository), so it is shown, not set here.
 */
function FolderCard({ list, projectFolder }: Readonly<{ list: Worktrees; projectFolder?: ReactNode }>) {
  return (
    <section aria-labelledby="worktrees-folder-title" className={cn(card, 'gap-4')}>
      <h2 id="worktrees-folder-title" className="text-title text-ink">
        Folders
      </h2>
      {projectFolder}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
          <h3 className="text-caption text-muted">Folder for new worktrees</h3>
          <p className="text-caption text-muted">Existing worktrees stay where they are.</p>
        </div>
        <code className="min-w-0 truncate font-mono text-code-sm text-body" title={list.root}>
          {homePath(list.root, list.default_root)}
        </code>
      </div>
    </section>
  );
}

const FolderPicker = lazyAgain(() => import('../FolderPicker').then((m) => ({ default: m.FolderPicker })));

export function searchWorktrees(add: AddSetting, { settings }: SearchSources) {
  add('worktrees', 'default-project-dir', 'Default project location', 'folder directory home path');
  add(
    'worktrees',
    'threads-in-folder',
    'New threads start in',
    'place folder worktree branch origin default checkout',
    settings.threads_in_folder ? 'Project folder' : 'New worktree from the remote',
    ['New worktree from the remote', 'Project folder'],
  );
  add('worktrees', 'branch-prefix', 'Branch prefix', 'branch name');
  add(
    'worktrees',
    'delete-remote-branches',
    'Delete merged branches on the remote too',
    'clean up origin github gitlab push',
    !settings.keep_remote_branches,
  );
  add('worktrees', 'setup-commands', 'Worktree setup', 'setup command install dependencies ports .worktreeinclude');
  if (settings.check_gate) add('worktrees', 'check-commands', 'Check commands', 'check gate command tests');
}

/**
 * What is typed and open at Default project location. The window keeps it, since this page leaves the tree with
 * every move to another one. `dirRefused`: the typed folder was refused, and stays marked until it changes.
 */
export function useProjectFolder() {
  const [projectDir, setProjectDir] = useState<string | null>(null);
  const [projectBrowsing, setProjectBrowsing] = useState(false);
  const [dirRefused, setDirRefused] = useState(false);
  return { projectDir, setProjectDir, projectBrowsing, setProjectBrowsing, dirRefused, setDirRefused };
}

export function WorktreesPage({
  saving,
  save,
  folder,
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { folder: ReturnType<typeof useProjectFolder> }>) {
  const { settings, loaded } = useApp();
  const { projectDir, setProjectDir, projectBrowsing, setProjectBrowsing, dirRefused, setDirRefused } = folder;
  const projectPicker = usePresence(projectBrowsing);
  const projectInput = useRef<HTMLInputElement>(null);
  const projectBrowse = useRef<HTMLButtonElement>(null);
  const savedPrefix = settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX;
  const branches = loaded && (
    <>
      <Row
        id="threads-in-folder"
        label="New threads start in"
        help="A new worktree gives each thread its own copy of the repository, from the newest commit of the default branch on origin. A project without git or without a remote always uses its folder. You can pick another place for each thread."
      >
        <Segmented
          aria-labelledby="threads-in-folder-label"
          aria-describedby="threads-in-folder-help"
          className={SETTINGS_SEGMENTS}
          disabled={saving}
          value={settings.threads_in_folder ? 'folder' : 'worktree'}
          onValueChange={(v) => void save({ threads_in_folder: v === 'folder' })}
          items={[
            { value: 'worktree', label: 'New worktree from the remote' },
            { value: 'folder', label: 'Project folder' },
          ]}
        />
      </Row>
      <BranchPrefixField prefix={savedPrefix} saving={saving} onSave={(branch_prefix) => save({ branch_prefix })} />
      <SwitchRow
        id="delete-remote-branches"
        label="Delete merged branches on the remote too"
        help="UAM deletes a branch that it made once its pull or merge request is merged and nothing would be lost. With this on, it also deletes the copy on origin. That copy stays when somebody pushed to it after the merge, or when an open request merges into it."
        checked={!settings.keep_remote_branches}
        disabled={saving}
        onChange={(on) => void save({ keep_remote_branches: !on })}
      />
    </>
  );

  // Where Add project starts browsing: the first field of Projects & worktrees' Folders card.
  const projectFolder = loaded && (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && !projectBrowsing)
          void save({ default_project_dir: (projectDir ?? settings.default_project_dir ?? '').trim() }, () =>
            setProjectDir(null),
          ).then((ok) => setDirRefused(!ok));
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
                void save({ default_project_dir: path }, () => setProjectDir(null)).then((ok) => setDirRefused(!ok));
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
  return (
    <WorktreesSettings projectFolder={projectFolder} branches={branches} checkGate={loaded && !!settings.check_gate} />
  );
}
