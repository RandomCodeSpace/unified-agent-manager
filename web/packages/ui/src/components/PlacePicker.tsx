import { ChoiceList, Popover, SearchInput, type Choice } from '@nodaic/ui';
import { ChevronDown, Cloud, Folder, FolderGit2, GitBranch, GitBranchPlus, Laptop, Lock } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  LIVE,
  offers,
  readOnly,
  type BranchList,
  type Project,
  type SessionSummary,
  type ThreadPlace,
} from '../api';
import { cn } from '../lib/cn';
import { localWorktree, newWorktree, remoteWorktree } from '../lib/places';
import { timeAgo } from './common';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { Tip } from './ui/tooltip';

const TEXT = 'flex h-7 min-w-0 items-center gap-1.5 px-2 text-caption text-body [&_svg]:size-3.5 [&_svg]:shrink-0';
/** A line of the branch menu that is not a row, level with the rows' text. */
const LINE = 'flex items-start gap-1.5 px-2.5';

type Branch = BranchList['branches'][number];
/** A row of the branch menu: a new branch from the folder's branch, or an existing one. */
type Pick = { kind: 'new' } | { kind: 'existing'; branch: Branch };

/**
 * The branch menu above its button, as light as the model picker: a search field, then a New branch row, then the Local
 * and Remote branches with their last commit's age and a check on `value`. A branch the service says cannot be switched
 * to, or checked out in a new worktree, is not listed (`offers`): one checked out in another worktree, or a remote one
 * whose name a local branch has. To switch, the
 * folder's guard is mirrored from the service the same way: while a Thread has not finished there the menu lists no row,
 * and one line names the Thread; while tracked files are changed it lists only New branch, which takes the changes
 * along, and one line says how many. Rows are off only while the list is read or a switch is being made.
 */
function BranchMenu({
  anchor,
  open,
  onClose,
  projectId,
  from,
  switching,
  existing,
  noNew,
  value,
  self,
  busy,
  error,
  onPick,
}: Readonly<{
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** The folder's branch, which a new branch starts from. */
  from: string;
  /** Switch the folder's branch (guard); otherwise choose a new worktree's branch. */
  switching: boolean;
  /** Existing branches can be chosen (a switch needs `branch-switch-v1`; a routine's worktree never takes one). */
  existing: boolean;
  /** No New branch row: the folder cannot get a new branch. */
  noNew?: boolean;
  /** The checked row: 'new', or a branch (any branch of that name when `remote` is absent). */
  value: { name: string; remote?: boolean } | 'new';
  /** The started Thread that switches its own folder: it must have finished too. */
  self?: SessionSummary;
  /** A switch is being made. */
  busy?: boolean;
  error?: string;
  onPick: (pick: Pick) => void;
}>) {
  const api = useApi();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [list, setList] = useState<{ data?: BranchList; error?: string } | null>(null);
  // Each opening reads the branches and the guard again; the last list stays while it does.
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    api.projectBranches(projectId, ctl.signal).then(
      (data) => setList({ data }),
      (e) => {
        if (!ctl.signal.aborted) setList((l) => ({ data: l?.data, error: describeError(e) }));
      },
    );
    return () => ctl.abort();
  }, [open, api, projectId]);

  const data = list?.data;
  const selfWorking = !!self && LIVE.includes(self.state);
  const reason: ReactNode =
    !switching || !data ? null : selfWorking || (data.busy && data.busy.id === self?.id) ? (
      'This thread is working. The branch can change when it finishes.'
    ) : data.busy ? (
      <>
        <span className="font-medium text-ink">{data.busy.name}</span> is working. The branch can change when it
        finishes.
      </>
    ) : data.uncommitted ? (
      `${data.uncommitted} ${data.uncommitted === 1 ? 'file' : 'files'} not committed. Commit ${data.uncommitted === 1 ? 'it' : 'them'} to switch to another branch.`
    ) : null;
  // No row can be chosen; with changed files, no existing one.
  const locked = switching && !!data && (selfWorking || !!data.busy);
  const listed = existing && !locked && !(switching && data?.uncommitted);
  const off = switching && (!data || !!busy);
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const all = listed
      ? (data?.branches ?? []).filter(
          (b) => offers(b, switching ? 'switch' : 'worktree') && b.name.toLowerCase().includes(q),
        )
      : [];
    return [...all.filter((b) => !b.remote), ...all.filter((b) => b.remote)];
  }, [data, q, listed, switching]);
  const newRow = !q && !noNew && !locked;
  const rows: { key: string; pick: Pick }[] = [
    ...(newRow ? [{ key: '+new', pick: { kind: 'new' } as Pick }] : []),
    ...shown.map((b) => ({ key: `${b.remote ? 'r' : 'l'}:${b.name}`, pick: { kind: 'existing', branch: b } as Pick })),
  ];
  const isOn = (b: Branch) =>
    value !== 'new' && value.name === b.name && (value.remote === undefined || value.remote === b.remote);
  const checked =
    value === 'new'
      ? newRow
        ? '+new'
        : undefined
      : rows.find((r) => r.pick.kind === 'existing' && isOn(r.pick.branch))?.key;
  const reading = !data && !list?.error ? 'Reading branches…' : undefined;
  // A row that is off says why, on the line under the list while it has the highlight.
  const rowState = off
    ? { disabled: true, reason: busy ? 'Switching the branch…' : (reading ?? 'The branches could not be read.') }
    : {};
  const options: Choice[] = rows.map(({ key, pick }) => {
    if (pick.kind === 'new')
      return {
        value: key,
        label: `New branch from ${from}`,
        mark: <GitBranchPlus aria-hidden="true" />,
        content: (
          <span className="block truncate">
            New branch <span className="text-muted">from {from}</span>
          </span>
        ),
        ...rowState,
      };
    const b = pick.branch;
    const age = b.updated_at ? timeAgo(b.updated_at) : undefined;
    return {
      value: key,
      label: age ? `${b.name} ${age}` : b.name,
      group: b.remote ? 'Remote' : 'Local',
      mark: <GitBranch aria-hidden="true" />,
      // The composer cuts a long name, so the branch in use has all of it here.
      content: (
        <span title={b.name} className={cn('block', isOn(b) ? 'font-medium [overflow-wrap:anywhere]' : 'truncate')}>
          {b.name}
        </span>
      ),
      end: age,
      ...rowState,
    };
  });
  const label = switching ? 'Switch the branch' : 'Worktree branch';
  return (
    <Popover
      anchor={anchor}
      open={open}
      // A press on the button toggles it itself: the popover does not take that press as one outside.
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onClosed={() => setQuery('')}
      aria-label={label}
      side="top"
      align="start"
      initialFocus={input}
      className="w-80"
      onKeyDown={(e) => {
        // Find a branch is the menu's only stop: Tab closes the menu and focus goes back to the Branch button, as with Esc.
        if (e.key !== 'Tab') return;
        e.preventDefault();
        onClose();
        anchor?.focus();
      }}
    >
      <SearchInput
        ref={input}
        label="Find a branch"
        placeholder="Find a branch"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {switching && !!data && !listed && (
        <p className={cn(LINE, 'font-medium text-ink')}>
          <GitBranch aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{from}</span>
        </p>
      )}
      {reason && (
        <p className={cn(LINE, 'text-caption text-muted')}>
          <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0">{reason}</span>
        </p>
      )}
      <ChoiceList
        label="Branches"
        className="max-h-72"
        field={input}
        options={options}
        // The highlight starts on the checked row; a search starts it on the first match.
        start={q ? undefined : checked}
        current={checked}
        onTake={(key) => onPick(rows.find((r) => r.key === key)!.pick)}
        empty={listed && data && q ? `No branch matches “${query.trim()}”.` : (reading ?? data?.reason ?? null)}
        note={options.length ? (reading ?? data?.reason) : undefined}
      />
      {(error || list?.error) && (
        <p role="alert" className="px-2.5 text-caption text-warning">
          {error || `Could not read the branches: ${list?.error}`}
        </p>
      )}
    </Popover>
  );
}

/** `⑂ main ▾`: opens the branch menu. */
function BranchButton({
  refFn,
  open,
  onClick,
  children,
  name,
}: Readonly<{
  refFn: (el: HTMLButtonElement | null) => void;
  open: boolean;
  onClick: () => void;
  children: ReactNode;
  name: string;
}>) {
  return (
    // The face is the bare branch name; the tooltip says what it is, as the toolbar's pickers do.
    <Tip label={`Branch: ${name}`} disabled={open}>
      <Button
        ref={refFn}
        size="sm"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Branch ${name}`}
        className="min-w-0 shrink"
        onClick={onClick}
      >
        {children}
        <ChevronDown aria-hidden="true" className="!size-3 text-faint @max-[6.5rem]/room:hidden" />
      </Button>
    </Tip>
  );
}

/**
 * A draft Thread's place under the composer: the segmented Project folder | New worktree, then the branch dropdown. In
 * the Project folder it switches the folder's branch (New branch from the folder's branch, or an existing branch,
 * `branch-switch-v1`); in New worktree it makes a new branch from origin's default branch (Remote) or from the folder's
 * branch (Local), or checks out an existing branch. Nothing is made before the first message, which carries the choice;
 * the new branch's own name shows only once it exists.
 *
 * A `routine` chooses the same for each of its runs, which nobody watches: the Project folder is taken as it is (no branch
 * menu there, since a run never switches the folder the other Threads share), and a worktree always gets a new branch (a
 * run never takes over an existing one).
 *
 * What the Project cannot do is not shown (`offers`): no New worktree choice where none can be made, no Local/Remote
 * where there is no origin's copy to start from, no branch menu where the folder's branch cannot change. The caller
 * shows no place at all for a Project that offers none of it (`placeable`).
 */
export function DraftPlaceFoot({
  project,
  place,
  onPlace,
  routine,
}: Readonly<{ project: Project; place: ThreadPlace; onPlace: (place: ThreadPlace) => void; routine?: boolean }>) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const worktree = place.mode === 'worktree';
  const canNew = offers(project, 'branch');
  const canSwitch = offers(project, 'switch');
  const from = project.branch ?? 'HEAD';
  // A worktree on an existing branch checks it out; without one it makes a new branch.
  const onBranch = worktree && !!place.branch;
  const remote = worktree && !!place.remote;
  // Only a routine has a worktree without a base: it starts from the folder's branch, or from origin's default one when
  // Copilot's worktreeBaseRef says so.
  const source = (!onBranch && place.base) || (project.worktree_from_default && project.default_branch) || from;
  // A new branch from the remote starts from origin's copy of the branch, so the button names that copy.
  const newFrom = remote && !onBranch && !source.startsWith('origin/') ? `origin/${source}` : source;
  const value: { name: string; remote?: boolean } | 'new' =
    place.mode === 'branch' || (worktree && !onBranch)
      ? 'new'
      : place.mode === 'switch' || onBranch
        ? { name: place.branch ?? '', remote: !!place.remote }
        : { name: from, remote: false };
  const pick = (p: Pick) => {
    setOpen(false);
    if (worktree) {
      if (p.kind === 'existing')
        onPlace({ mode: 'worktree', branch: p.branch.name, ...(p.branch.remote ? { remote: true } : {}) });
      else if (onBranch) onPlace(newWorktree(project));
    } else if (p.kind === 'new') onPlace({ mode: 'branch' });
    else if (!p.branch.remote && p.branch.name === project.branch) onPlace({ mode: 'current' });
    else onPlace({ mode: 'switch', branch: p.branch.name, ...(p.branch.remote ? { remote: true } : {}) });
  };
  const name = value !== 'new' ? value.name : worktree ? `New branch from ${newFrom}` : 'New branch';
  return (
    <div data-place="" className="flex min-w-0 items-center gap-1 text-caption">
      {offers(project, 'worktree') && (
        <Segmented
          aria-label={routine ? 'Where each run works' : 'Where this thread runs'}
          value={worktree ? 'worktree' : 'current'}
          // Nodaic's segments wrap when the line is full; here the branch name gives way, and a phone drops their glyphs.
          className={cn('shrink-0', !routine && 'ml-1')}
          onValueChange={(v) => {
            if ((v === 'worktree') !== worktree) onPlace(v === 'worktree' ? newWorktree(project) : { mode: 'current' });
          }}
          items={[
            {
              value: 'current',
              label: (
                <span className="flex items-center gap-1.5">
                  <Folder aria-hidden="true" className="size-3.5 shrink-0 max-sm:hidden" />
                  Project folder
                </span>
              ),
            },
            {
              value: 'worktree',
              label: (
                <span className="flex items-center gap-1.5">
                  <FolderGit2 aria-hidden="true" className="size-3.5 shrink-0 max-sm:hidden" />
                  New worktree
                </span>
              ),
            },
          ]}
        />
      )}
      {(worktree || (!routine && (canNew || canSwitch))) && (
        <>
          <BranchButton refFn={setAnchor} open={open} onClick={() => setOpen((o) => !o)} name={name}>
            {/* On a phone a new worktree's branch drops its glyph (New worktree already says it) for the branch it starts from. */}
            {value === 'new' ? (
              <GitBranchPlus aria-hidden="true" className={cn('text-muted', worktree && 'max-sm:hidden')} />
            ) : (
              <GitBranch aria-hidden="true" className="text-muted" />
            )}
            <span className="truncate font-medium text-ink">{worktree && value === 'new' ? newFrom : name}</span>
          </BranchButton>
          <BranchMenu
            anchor={anchor}
            open={open}
            onClose={() => setOpen(false)}
            projectId={project.id}
            from={worktree && !onBranch ? newFrom : from}
            switching={!worktree}
            existing={worktree ? !routine : canSwitch}
            noNew={!worktree && !canNew}
            value={value}
            onPick={pick}
          />
        </>
      )}
      {worktree && !onBranch && offers(project, 'worktree_remote') && (
        <Tip
          label={
            remote
              ? "From origin, fetched first. Press for the Project folder's branch."
              : "From the Project folder's branch. Press for origin, fetched first."
          }
        >
          <Button
            size="sm"
            aria-label={remote ? 'Remote: start from origin' : "Local: start from the Project folder's branch"}
            className="shrink-0"
            tone={remote ? undefined : 'neutral'}
            onClick={() => onPlace(remote ? localWorktree(project) : remoteWorktree(project))}
          >
            {remote ? <Cloud aria-hidden="true" /> : <Laptop aria-hidden="true" />}
            {/* A phone keeps the glyph alone, so the branch button beside it has room to name its branch. */}
            <span className="max-sm:sr-only">{remote ? 'Remote' : 'Local'}</span>
          </Button>
        </Tip>
      )}
    </div>
  );
}

/**
 * A Thread's place on the composer's control row once it exists. In its own worktree: one read-only run, the worktree icon and the
 * Thread's branch, with the branch it started from and the path in a tooltip. In the Project folder: the branch
 * dropdown alone, which switches the folder at once under the same rule as a draft (the Thread itself must have
 * finished too); read-only text when the Thread is settled or archived, or the service cannot switch. A draft on a
 * service without places shows its branch. The row caps its width (Composer), so the whole name is also in its tip or title.
 */
export function PlaceFoot({ session, project }: Readonly<{ session: SessionSummary; project: Project | undefined }>) {
  const api = useApi();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const worktree = session.worktree;
  const branch = worktree?.branch ?? session.branch ?? project?.branch;
  if (!branch || !project || project.no_git) return null;
  if (worktree) {
    const base = worktree.existing ? undefined : worktree.base;
    const shown = base || worktree.existing ? branch : undefined;
    return (
      <div data-place="" className="flex min-w-0 items-center">
        {/* Read-only: it only shows its branch and path, on hover, focus or a press. */}
        <Tip
          openOnClick
          label={
            <span className="break-all">
              {base && <span className="block">Worktree from {base}</span>}
              {worktree.existing && <span className="block">Worktree on</span>}
              {branch}
              <span className="block text-muted">{worktree.path}</span>
            </span>
          }
        >
          <Button
            size="sm"
            aria-label={
              base
                ? `Worktree from ${base}, branch ${branch}`
                : worktree.existing
                  ? `Worktree on ${branch}`
                  : `Worktree, branch ${branch}`
            }
            className="min-w-0 shrink"
          >
            <FolderGit2 aria-hidden="true" className="text-muted" />
            {shown ? (
              <span className="min-w-0 truncate font-medium text-ink">{shown}</span>
            ) : (
              <>
                <span className="shrink-0 text-muted">Worktree</span>
                <span className="min-w-0 truncate font-medium text-ink">{branch}</span>
              </>
            )}
          </Button>
        </Tip>
      </div>
    );
  }
  const branchText = (
    <span className={TEXT} title={branch}>
      <GitBranch aria-hidden="true" className="text-muted" />
      <span className="truncate font-medium text-ink">{branch}</span>
    </span>
  );
  if (!session.id)
    return (
      <div data-place="" className="flex min-w-0 items-center">
        {branchText}
      </div>
    );
  const canNew = offers(project, 'branch');
  const canSwitch = offers(project, 'switch');
  const switchable = !readOnly(session) && (canNew || canSwitch);
  const pick = async (p: Pick) => {
    if (p.kind === 'existing' && !p.branch.remote && p.branch.name === branch) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.switchBranch(
        session.id,
        p.kind === 'new'
          ? { mode: 'branch' }
          : { mode: 'switch', branch: p.branch.name, ...(p.branch.remote ? { remote: true } : {}) },
      );
      setOpen(false);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-place="" className="flex min-w-0 items-center">
      {switchable ? (
        <>
          <BranchButton
            refFn={setAnchor}
            open={open}
            onClick={() => {
              setError('');
              setOpen((o) => !o);
            }}
            name={branch}
          >
            <GitBranch aria-hidden="true" className="text-muted" />
            <span className="truncate font-medium text-ink">{branch}</span>
          </BranchButton>
          <BranchMenu
            anchor={anchor}
            open={open}
            onClose={() => setOpen(false)}
            projectId={project.id}
            from={branch}
            switching
            existing={canSwitch}
            noNew={!canNew}
            value={{ name: branch, remote: false }}
            self={session}
            busy={busy}
            error={error}
            onPick={(p) => void pick(p)}
          />
        </>
      ) : (
        branchText
      )}
    </div>
  );
}
