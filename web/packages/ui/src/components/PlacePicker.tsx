import { ChoiceList, Popover, SearchInput, type Choice } from '@nodaic/ui';
import { ChevronDown, Folder, FolderGit2, GitBranch, GitBranchPlus, Lock } from 'lucide-react';
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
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
import { localWorktree, remoteWorktree } from '../lib/places';
import { plural } from '../lib/plural';
import { timeAgo } from './common';
import { TaskList } from './taskActions';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';

const TEXT = 'flex h-7 min-w-0 items-center gap-1.5 px-2 text-caption text-body [&_svg]:size-3.5 [&_svg]:shrink-0';
/** A line of the branch menu that is not a row, level with the rows' text. */
const LINE = 'flex items-start gap-1.5 px-2.5';

type Branch = BranchList['branches'][number];

/** The Project's branches with what keeps its folder on its branch, read again at each opening; the last list stays while it is. */
function useBranches(open: boolean, projectId: string) {
  const api = useApi();
  const [list, setList] = useState<{ data?: BranchList; error?: string } | null>(null);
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
  return list;
}

/** What keeps the folder on its branch, as the service has it: `busy`, no row can change it; changed files, only a new branch, which takes them along. */
function folderGuard(data: BranchList | undefined, self?: SessionSummary): { busy: boolean; why?: ReactNode } {
  if (!data) return { busy: false };
  if (self && (LIVE.includes(self.state) || data.busy?.id === self.id))
    return { busy: true, why: 'This thread is working. The branch can change when it finishes.' };
  if (data.busy)
    return {
      busy: true,
      why: (
        <>
          <span className="font-medium text-ink">{data.busy.name}</span> is working. The branch can change when it
          finishes.
        </>
      ),
    };
  const { uncommitted: n } = data;
  return {
    busy: false,
    why: n
      ? `${plural(n, 'file')} not committed. Commit ${n === 1 ? 'it' : 'them'} to switch to another branch.`
      : undefined,
  };
}

const NEW = '+new';

/**
 * The branch menu of a Thread in the Project folder, above its button: a search field, then a New branch row, then the
 * Local and Remote branches with their last commit's age and a check on the folder's. A branch the service says cannot be
 * switched to is not listed (`offers`): one checked out in another worktree, or a remote one whose name a local branch
 * has. While a Thread has not finished in the folder the menu lists no row, and one line names the Thread; while tracked
 * files are changed it lists only New branch, which takes the changes along, and one line says how many. Rows are off
 * only while the list is read or a switch is being made.
 */
function BranchMenu({
  anchor,
  open,
  onClose,
  projectId,
  branch,
  canSwitch,
  canNew,
  self,
  busy,
  error,
  onPick,
}: Readonly<{
  anchor: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** The folder's branch, which a new branch starts from. */
  branch: string;
  /** Existing branches can be chosen (`branch-switch-v1`). */
  canSwitch: boolean;
  /** The folder can get a new branch. */
  canNew: boolean;
  /** The Thread that switches its own folder: it must have finished too. */
  self: SessionSummary;
  /** A switch is being made. */
  busy: boolean;
  error: string;
  /** A branch, or null for a new one. */
  onPick: (branch: Branch | null) => void;
}>) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const list = useBranches(open, projectId);
  const data = list?.data;
  const guard = folderGuard(data, self);
  const listed = canSwitch && !guard.busy && !data?.uncommitted;
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const all = listed
      ? (data?.branches ?? []).filter((b) => offers(b, 'switch') && b.name.toLowerCase().includes(q))
      : [];
    return [...all.filter((b) => !b.remote), ...all.filter((b) => b.remote)];
  }, [data, q, listed]);
  const isOn = (b: Branch) => !b.remote && b.name === branch;
  const keyOf = (b: Branch) => `${b.remote ? 'r' : 'l'}:${b.name}`;
  const current = shown.find(isOn);
  const reading = !data && !list?.error ? 'Reading branches…' : undefined;
  // A row that is off says why, on the line under the list while it has the highlight.
  const rowState =
    !data || busy
      ? { disabled: true, reason: busy ? 'Switching the branch…' : (reading ?? 'The branches could not be read.') }
      : {};
  const options: Choice[] = shown.map((b) => {
    const age = ageOf(b);
    return {
      value: keyOf(b),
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
  if (!q && canNew && !guard.busy)
    options.unshift({
      value: NEW,
      label: `New branch from ${branch}`,
      mark: <GitBranchPlus aria-hidden="true" />,
      content: (
        <span className="block truncate">
          New branch <span className="text-muted">from {branch}</span>
        </span>
      ),
      ...rowState,
    });
  // What is typed can take the last row away, and the field stays for it.
  const showSearch = !data || listed || options.length > 0 || !!query;
  return (
    <Popover
      anchor={anchor}
      open={open}
      // A press on the button toggles it itself: the popover does not take that press as one outside.
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onClosed={() => setQuery('')}
      aria-label="Switch the branch"
      side="top"
      align="start"
      initialFocus={showSearch ? input : undefined}
      className="w-80"
      onKeyDown={(e) => {
        // Find a branch is the menu's only stop: Tab closes the menu and focus goes back to the Branch button, as with Esc.
        if (e.key !== 'Tab') return;
        e.preventDefault();
        onClose();
        anchor.current?.focus();
      }}
    >
      {showSearch && (
        <SearchInput
          ref={input}
          label="Find a branch"
          placeholder="Find a branch"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {!!data && !listed && (
        <p className={cn(LINE, 'font-medium text-ink')}>
          <GitBranch aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{branch}</span>
        </p>
      )}
      {guard.why && (
        <p className={cn(LINE, 'text-caption text-muted')}>
          <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0">{guard.why}</span>
        </p>
      )}
      <ChoiceList
        label="Branches"
        className="max-h-72"
        field={input}
        options={options}
        // The highlight starts on the checked row; a search starts it on the first match.
        start={q ? undefined : current && keyOf(current)}
        current={current && keyOf(current)}
        onTake={(key) => onPick(key === NEW ? null : shown.find((b) => keyOf(b) === key)!)}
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
  ref,
  open,
  onClick,
  children,
  name,
}: Readonly<{
  ref: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClick: () => void;
  children: ReactNode;
  name: string;
}>) {
  return (
    // The face is the bare branch name; the tooltip says what it is, as the toolbar's pickers do.
    <Tip label={`Branch: ${name}`} disabled={open}>
      <Button
        ref={ref}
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

/** Quiet words, then the branch or the folder that they are about. */
interface PlaceFace {
  words: string;
  what: string;
}

/** What `place` says on its button: where `count` new Threads will run. */
function placeFace(project: Project, place: ThreadPlace, count = 1): PlaceFace {
  const from = project.branch ?? 'HEAD';
  const { mode, branch = '', base, remote } = place;
  if (mode === 'branch') return { words: 'New branch in the folder, from', what: from };
  if (mode === 'switch') return { words: 'Project folder, switched to', what: branch };
  if (mode === 'current') return { words: 'Project folder on', what: from };
  if (branch) return { words: 'New worktree on', what: branch };
  // Only a routine has a worktree without a base: it starts from the folder's branch, or from origin's default one when
  // Copilot's worktreeBaseRef says so.
  const source = base || (project.worktree_from_default && project.default_branch) || from;
  return {
    words: count > 1 ? `${count} new worktrees from` : 'New worktree from',
    what: remote && !source.startsWith('origin/') ? `origin/${source}` : source,
  };
}

/** A place without a choice, as text. */
const PlaceText = ({ words, what }: PlaceFace) => (
  <span data-place="" className={cn(TEXT, 'text-muted')} title={`${words} ${what}`.trim()}>
    <Folder aria-hidden="true" />
    <span className="truncate">
      {words} {what && <span className="font-medium text-ink">{what}</span>}
    </span>
  </span>
);

/**
 * Where a new Thread runs, as one control whose words say what will happen: a new worktree with a new branch, from origin
 * or from the folder's branch; a new worktree on a branch that exists; or the Project folder, as it is, with a new branch
 * or switched to another one (`branch-switch-v1`). Nothing is made before the first message, which carries the choice.
 * The branches of the place that is not chosen show once a name is searched. While a Thread has not finished in the
 * folder, or files there are changed, the menu lists only what the service would do, and a line says why.
 *
 * A `routine` chooses the same for each of its runs, which nobody watches: the folder is taken as it is (a run never
 * switches the folder that the other Threads share), and a worktree always gets a new branch.
 *
 * What the Project cannot do is not shown (`offers`); without any choice the place is text.
 */
export function PlaceChoice({
  project,
  place,
  onPlace,
  count = 1,
  routine = false,
}: Readonly<{
  project: Project;
  place: ThreadPlace;
  onPlace: (place: ThreadPlace) => void;
  /** So many new Threads start, each in its own worktree. */
  count?: number;
  routine?: boolean;
}>) {
  const anchor = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const list = useBranches(open, project.id);
  const { sessions } = useContext(TaskList);
  if (project.scratch) return <PlaceText words="In a new folder of its own" what="" />;
  if (project.no_git) return <PlaceText words="In the folder, no Git" what="" />;
  const canTree = offers(project, 'worktree');
  const canNew = !routine && offers(project, 'branch');
  const canSwitch = !routine && offers(project, 'switch');
  const face = placeFace(project, place, count);
  if (!canTree && !canNew && !canSwitch) return project.branch ? <PlaceText {...face} /> : null;

  const from = project.branch ?? 'HEAD';
  const data = list?.data;
  const guard = folderGuard(data);
  const q = query.trim().toLowerCase();
  const inTree = place.mode === 'worktree';
  const branches = (option: 'switch' | 'worktree') => {
    const all = (data?.branches ?? []).filter((b) => offers(b, option) && b.name.toLowerCase().includes(q));
    return [...all.filter((b) => !b.remote), ...all.filter((b) => b.remote)];
  };
  const rows: PlaceRow[] = [];
  const add = (group: string, take: ThreadPlace, branch: string, more: PlaceRow['more'] = {}) => {
    if (branch.toLowerCase().includes(q)) rows.push({ take, group, branch, more });
  };
  if (canTree) {
    const group = 'New worktree with a new branch, from';
    if (offers(project, 'worktree_remote')) {
      const take = remoteWorktree(project);
      add(group, take, placeFace(project, take).what, { end: 'the newest commit there' });
    }
    add(group, localWorktree(project), from, { end: 'as the folder has it' });
    if (!routine && (inTree || q))
      for (const b of branches('worktree'))
        add('New worktree on a branch that exists', existing('worktree', b), b.name, { end: ageOf(b) });
  }
  // The folder stands for itself: it has no title over it, only a place of its own after the worktrees.
  const folder = canTree ? 'Project folder' : 'Branches';
  add(folder, { mode: 'current' }, from, {
    mark: <Folder aria-hidden="true" />,
    words: 'As it is, on',
  });
  if (canNew && !guard.busy)
    add(folder, { mode: 'branch' }, from, {
      mark: <GitBranchPlus aria-hidden="true" />,
      words: 'New branch, from',
    });
  if (canSwitch && !guard.busy && !data?.uncommitted && (!inTree || q))
    for (const b of branches('switch'))
      if (b.remote || b.name !== project.branch)
        add('Switch the folder to', existing('switch', b), b.name, { end: ageOf(b) });

  const checked = rows.find((r) => samePlace(r.take, place));
  const reading = !data && !list?.error ? 'Reading branches…' : undefined;
  const others = sessions.filter((s) => s.project_id === project.id && !s.worktree && !readOnly(s)).length;
  const shared =
    place.mode !== 'worktree' && others > 0
      ? `${plural(others, 'other thread')} ${others === 1 ? 'uses' : 'use'} this folder and its branch.`
      : undefined;
  const name = `Place: ${face.words} ${face.what}`;
  return (
    <div data-place="" className="flex min-w-0 items-center">
      <Tip label={`${face.words} ${face.what}`} disabled={open}>
        <Button
          ref={anchor}
          size="sm"
          tone="neutral"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={name}
          className="min-w-0 shrink"
          onClick={() => setOpen((o) => !o)}
        >
          {inTree ? <FolderGit2 aria-hidden="true" /> : <Folder aria-hidden="true" />}
          <span className="flex min-w-0 gap-1">
            <span className="truncate">{routine && !inTree ? 'Project folder' : face.words}</span>
            {(!routine || inTree) && <span className="max-w-60 truncate font-medium text-ink">{face.what}</span>}
          </span>
          <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
        </Button>
      </Tip>
      <Popover
        anchor={anchor}
        open={open}
        onOpenChange={(o) => !o && setOpen(false)}
        onClosed={() => setQuery('')}
        aria-label={routine ? 'Where each run works' : 'Where the thread runs'}
        side="bottom"
        align="start"
        initialFocus={input}
        className="w-[32.5rem] max-w-[calc(100vw-1.5rem)]"
        onKeyDown={(e) => {
          // Find a branch is the menu's only stop: Tab closes the menu and focus goes back to the button, as with Esc.
          if (e.key !== 'Tab') return;
          e.preventDefault();
          setOpen(false);
          anchor.current?.focus();
        }}
      >
        <SearchInput
          ref={input}
          label="Find a branch"
          placeholder="Find a branch"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <ChoiceList
          label="Places"
          className="max-h-[min(26rem,calc(100dvh-16rem))]"
          field={input}
          options={rows.map(({ take, group, branch, more: { words, ...more } }) => ({
            value: placeKey(take),
            label: [group, words, branch, typeof more.end === 'string' ? more.end : ''].filter(Boolean).join(' '),
            group,
            mark: <GitBranch aria-hidden="true" />,
            content: (
              <span title={branch} className="block truncate">
                {words && `${words} `}
                {words ? <span className="font-medium">{branch}</span> : branch}
              </span>
            ),
            ...more,
          }))}
          // The highlight starts on the checked row; a search starts it on the first match.
          start={q ? undefined : checked && placeKey(checked.take)}
          current={checked && placeKey(checked.take)}
          onTake={(key) => {
            setOpen(false);
            onPlace(rows.find((r) => placeKey(r.take) === key)!.take);
          }}
          empty={reading ?? `No branch matches “${query.trim()}”.`}
          note={reading ?? data?.reason ?? (inTree ? undefined : guard.why) ?? shared}
        />
        {list?.error && (
          <p role="alert" className="px-2.5 text-caption text-warning">
            Could not read the branches: {list.error}
          </p>
        )}
      </Popover>
    </div>
  );
}

interface PlaceRow {
  take: ThreadPlace;
  group: string;
  branch: string;
  /** `words` stand before the branch, and say what happens to the folder. */
  more: Partial<Pick<Choice, 'mark' | 'end'>> & { words?: string };
}

const existing = (mode: 'worktree' | 'switch', b: Branch): ThreadPlace => ({
  mode,
  branch: b.name,
  ...(b.remote ? { remote: true } : {}),
});
const ageOf = (b: Branch) => (b.updated_at ? timeAgo(b.updated_at) : undefined);
const placeKey = ({ mode, branch = '', remote }: ThreadPlace) => `${mode} ${remote ? 'origin' : ''} ${branch}`;
/** One row stands for both: a kept worktree can have an older base, which the button names. */
const samePlace = (a: ThreadPlace, b: ThreadPlace) => placeKey(a) === placeKey(b);

/**
 * A Thread's place on the composer's control row once it exists. In its own worktree: one read-only run, the worktree icon and the
 * Thread's branch, with the branch it started from and the path in a tooltip. In the Project folder: the branch
 * dropdown alone, which switches the folder at once (the Thread itself must have finished too); read-only text when the Thread is settled or archived, or the service cannot switch. A draft on a
 * service without places shows its branch. The row caps its width (Composer), so the whole name is also in its tip or title.
 */
export function PlaceFoot({ session, project }: Readonly<{ session: SessionSummary; project: Project | undefined }>) {
  const api = useApi();
  const anchor = useRef<HTMLButtonElement>(null);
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
  const pick = async (b: Branch | null) => {
    if (b && !b.remote && b.name === branch) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.switchBranch(
        session.id,
        b ? { mode: 'switch', branch: b.name, ...(b.remote ? { remote: true } : {}) } : { mode: 'branch' },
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
            ref={anchor}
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
            branch={branch}
            canSwitch={canSwitch}
            canNew={canNew}
            self={session}
            busy={busy}
            error={error}
            onPick={(b) => void pick(b)}
          />
        </>
      ) : (
        branchText
      )}
    </div>
  );
}
