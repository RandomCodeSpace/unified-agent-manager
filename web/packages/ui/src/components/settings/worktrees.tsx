// Projects and worktrees: the worktrees of the threads with what removing each one loses, the branches without one, and
// where new worktrees go.
import {
  AlertIcon,
  GitBranchIcon,
  Dot,
  Link,
  List,
  ListCell,
  ListItem,
  SettingGroup,
  ShareMeter,
  Text,
} from '@nodaic/ui';
import { Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  DEFAULT_BRANCH_PREFIX,
  describeError,
  offers,
  uncommittedRefusal,
  type CheckCommandFound,
  type DiskInfo,
  type KeptBranch,
  type Project,
  type Uncommitted,
  type WorktreeEntry,
  type Worktrees,
} from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { cleanedText, counted, diskLowText, sizeText, worktreeSizeText } from '../../lib/worktrees';
import { Note, ProjectBadge, Skeleton, dateTime, timeAgo, useMinuteTick, useSettings } from '../common';
import { TaskList, useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { HelpTip } from '../ui/tooltip';
import {
  Fault,
  GroupQuestion,
  Mono,
  Page,
  Refusal,
  RowAnswer,
  Said,
  SettingRow,
  SwitchRow,
  TextRow,
  type AddSetting,
  type SearchSources,
  ClosedLine,
} from './parts';
import { useKept, useRows } from './save';

const RULE =
  'Settling, archiving or deleting a thread removes its worktree. The branch UAM made for it goes too once its work is merged: at that moment, or with the check that runs every hour and also settles a thread whose work is merged. A worktree with changes not committed is kept until you remove it here. Using the thread again brings it back.';
/** While a size is still being measured, the sizes are read again this often. */
const MEASURING_POLL_MS = 3000;
/** Below it, the largest worktree has no line over the complete width. */
const MIN_BAR_BYTES = 10 * 1024 ** 2;

export function searchWorktrees(add: AddSetting, { settings }: SearchSources) {
  add('worktrees', 'default-project-dir', 'Default project location', 'folder directory home path');
  add(
    'worktrees',
    'threads-in-folder',
    'New threads start in',
    'place folder worktree branch origin default checkout',
    settings.threads_in_folder ? 'Project folder' : 'New worktree',
    ['New worktree', 'Project folder'],
  );
  add('worktrees', 'branch-prefix', 'Branch prefix', 'branch name');
  add('worktrees', 'worktree-folder', 'Folder for new worktrees', 'worktreePathTemplate path location');
  const remote = 'clean up origin github gitlab push';
  add(
    'worktrees',
    'delete-remote-branches',
    'Delete merged branches on the remote too',
    remote,
    !settings.keep_remote_branches,
  );
  const setup = 'worktree setup install dependencies ports .worktreeinclude';
  add('worktrees', 'setup-commands', 'Setup command of each project', setup);
  if (settings.check_gate)
    add('worktrees', 'check-commands', 'Check command of each project', 'check gate commands tests');
}

type Entry = WorktreeEntry | KeptBranch;
const isWorktree = (entry: Entry): entry is WorktreeEntry => 'path' in entry;
const keyOf = (entry: Entry) => (isWorktree(entry) ? entry.path : `${entry.project_id}:${entry.branch}`);
/** The clean-up takes it. */
const isMerged = (entry: Entry) => !!entry.kept?.startsWith('merged');
const nameOf = (entry: Entry) => entry.branch || (isWorktree(entry) ? entry.path : '');

/** A row that is gone keeps its place, and says so, until the page closes. */
interface Gone {
  entry: Entry;
  at: number;
  text: string;
}

/** The rows of the service, with those that went away at their old places. */
function withGone<T extends Entry>(rows: T[], gone: Gone[]): (T | Gone)[] {
  const all: (T | Gone)[] = [...rows];
  for (const one of gone) if (!rows.some((row) => keyOf(row) === keyOf(one.entry))) all.splice(one.at, 0, one);
  return all;
}

/** What is asked at the moment: about one row, or about the clean-up. */
type Asked = { key: string; uncommitted?: Uncommitted } | null;
const CLEAN = 'clean-up';

export function WorktreesPage() {
  const api = useApi();
  const [list, setList] = useState<Worktrees | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    (sizes = false) =>
      api.worktrees(sizes).then(
        (next) => {
          setList(next);
          setError(null);
          return next;
        },
        (e: unknown) => {
          setError(describeError(e));
          return null;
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
    let timer = 0;
    let over = false;
    const next = () => {
      timer = window.setTimeout(() => void load(true).finally(() => over || next()), MEASURING_POLL_MS);
    };
    next();
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [measuring, load]);
  return (
    <Page tools={list?.disk && <DiskSpace disk={list.disk} worktrees={sum(list)} />}>
      {error && (
        <Fault
          tone="danger"
          role="alert"
          title="The worktrees could not be read"
          action={
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          }
        >
          {error}
        </Fault>
      )}
      {list && <Lists list={list} measuring={measuring} onChanged={load} />}
      {!list && !error && <Skeleton label="Reading the worktrees…" rows={3} />}
      <NewWorktrees list={list} />
    </Page>
  );
}

const sum = (list: Worktrees) => list.worktrees.reduce((n, w) => n + (w.size_bytes ?? 0), 0);

/** How much of the disk is free, and the mark from which UAM warns. */
function DiskSpace({ disk, worktrees }: Readonly<{ disk: DiskInfo; worktrees: number }>) {
  const other = Math.max(0, disk.total_bytes - disk.free_bytes - worktrees);
  const words = `${sizeText(disk.free_bytes)} of ${sizeText(disk.total_bytes)} free`;
  return (
    <Text
      as="span"
      size="s"
      tone={disk.low ? 'attention' : 'neutral'}
      className="flex items-center gap-2.5 whitespace-nowrap tabular-nums"
      title={diskLowText(disk) || `UAM warns below 10% free. The worktrees take ${sizeText(worktrees)}.`}
    >
      <ShareMeter
        className="w-30"
        label="Disk"
        valueText={`Worktrees ${sizeText(worktrees)}, everything else ${sizeText(other)}, free ${sizeText(disk.free_bytes)}`}
        parts={[
          { label: 'Everything else', value: other, tone: 'neutral' },
          { label: 'UAM worktrees', value: worktrees, tone: 'neutral' },
          { label: 'Free', value: disk.free_bytes, ...(disk.low ? { tone: 'attention' } : { free: true }) },
        ]}
        limit={disk.total_bytes * 0.9}
      />
      {disk.low && <AlertIcon className="size-4" />}
      {disk.low ? `Only ${words}` : words}
    </Text>
  );
}

function Lists({
  list,
  measuring,
  onChanged,
}: Readonly<{ list: Worktrees; measuring: boolean; onChanged: () => Promise<Worktrees | null> }>) {
  const api = useApi();
  const onOrigin = !useSettings().keep_remote_branches;
  const [asked, setAsked] = useState<Asked>(null);
  /** The row whose request is on its way. */
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<Gone[]>([]);
  const [failed, setFailed] = useState<{ key: string; text: string; again: () => void } | null>(null);
  const [cleaned, setCleaned] = useState<string | null>(null);
  const branches = list.branches ?? [];
  const worktreeRows = withGone(
    list.worktrees,
    gone.filter((g) => isWorktree(g.entry)),
  );
  const branchRows = withGone(
    branches,
    gone.filter((g) => !isWorktree(g.entry)),
  );
  const largest = Math.max(MIN_BAR_BYTES, ...list.worktrees.map((w) => w.size_bytes ?? 0));
  const total = sum(list);
  const off = !!asked || !!busy;

  /** Does `work`, then says at the places of `rows` which of them are gone. */
  async function run(key: string, rows: Entry[], work: () => Promise<unknown>, text: (entry: Entry) => string) {
    setAsked(null);
    setFailed(null);
    setBusy(key);
    try {
      await work();
    } catch (e) {
      setBusy(null);
      throw e;
    }
    const places = rows.map((entry) => {
      const all: (Entry | Gone)[] = isWorktree(entry) ? worktreeRows : branchRows;
      return { entry, at: all.indexOf(entry), text: text(entry) };
    });
    const next = await onChanged();
    setBusy(null);
    if (!next) return;
    const left = new Set([...next.worktrees, ...(next.branches ?? [])].map(keyOf));
    setGone((was) => [...was, ...places.filter((p) => !left.has(keyOf(p.entry))).sort((a, b) => a.at - b.at)]);
  }
  const fail = (key: string, again: () => void) => (e: unknown) => setFailed({ key, text: describeError(e), again });

  function remove(w: WorktreeEntry, force = false) {
    const freed = w.size_bytes ? `Removed, ${worktreeSizeText(w.size_bytes)} freed.` : 'Removed.';
    run(
      w.path,
      [w],
      () => api.removeWorktree(w.path, force),
      () => (w.branch ? `${freed} The branch stays.` : freed),
    ).catch((e: unknown) => {
      // The service names what would be lost, as it is now.
      const uncommitted = force ? null : uncommittedRefusal(e);
      if (uncommitted) setAsked({ key: w.path, uncommitted });
      else fail(w.path, () => remove(w, force))(e);
    });
  }
  function removeBranch(b: KeptBranch) {
    const text = b.pushed ? 'Deleted. The copy on origin stays.' : 'Deleted.';
    run(
      keyOf(b),
      [b],
      () => api.removeBranch(b),
      () => text,
    ).catch(fail(keyOf(b), () => removeBranch(b)));
  }
  const merged = [...list.worktrees, ...branches].filter(isMerged);
  function clean() {
    setCleaned(null);
    run(
      CLEAN,
      // It looks again, so it can take more than what is known as merged here.
      [...list.worktrees, ...branches],
      async () => setCleaned(cleanedText(await api.cleanMerged())),
      (entry) => (isWorktree(entry) ? 'Removed' : 'Merged and deleted'),
    ).catch(fail(CLEAN, clean));
  }

  const row = (entry: Entry | Gone) => {
    if ('entry' in entry) return <GoneRow key={keyOf(entry.entry)} {...entry} />;
    const key = keyOf(entry);
    const mine = asked?.key === key ? asked : null;
    return (
      <EntryRow
        key={key}
        entry={entry}
        largest={largest}
        off={off}
        waits={busy === key}
        asked={mine}
        failed={failed?.key === key ? failed : null}
        onAsk={() => (isWorktree(entry) ? remove(entry) : setAsked({ key }))}
        onCancel={() => setAsked(null)}
        onRemove={() => (isWorktree(entry) ? remove(entry, true) : removeBranch(entry))}
      />
    );
  };
  return (
    <>
      <SettingGroup
        title="Worktrees"
        detail={
          list.worktrees.length > 0 &&
          `${list.worktrees.length}, together ${measuring ? 'at least ' : ''}${worktreeSizeText(total)}. The largest one first.`
        }
        aside={
          <>
            <span className="flex pointer-coarse:me-1">
              <HelpTip label="Worktrees" id="worktrees-help">
                {RULE}
              </HelpTip>
            </span>
            {(list.worktrees.length > 0 || branches.length > 0) && (
              <Button
                size="sm"
                variant="secondary"
                loading={busy === CLEAN}
                disabled={off}
                onClick={() => setAsked({ key: CLEAN })}
              >
                Clean up merged…
              </Button>
            )}
          </>
        }
      >
        {asked?.key === CLEAN && (
          <CleanQuestion
            list={list}
            merged={merged}
            onOrigin={onOrigin}
            onClean={clean}
            onCancel={() => setAsked(null)}
          />
        )}
        <div role="status">{cleaned && <Said>{cleaned}</Said>}</div>
        {failed?.key === CLEAN && <Refusal {...failed} />}
        {worktreeRows.length ? (
          <List columns aria-label="Worktrees">
            {worktreeRows.map(row)}
          </List>
        ) : (
          <Said>No worktrees. A thread that starts in a new worktree is listed here.</Said>
        )}
      </SettingGroup>
      {branchRows.length > 0 && (
        <SettingGroup
          title="Branches without a worktree"
          detail={`${branches.length ? `${branches.length}, all made by UAM.` : 'None.'}${
            list.remote?.deleted
              ? ` The last clean-up deleted ${counted(list.remote.deleted, 'merged branch', 'merged branches')} on origin.`
              : ''
          }`}
        >
          <List columns aria-label="Branches without a worktree">
            {branchRows.map(row)}
          </List>
        </SettingGroup>
      )}
      <Facts list={list} />
    </>
  );
}

/** What the clean-up takes and what it leaves, before it runs. */
function CleanQuestion({
  list,
  merged,
  onOrigin,
  onClean,
  onCancel,
}: Readonly<{ list: Worktrees; merged: Entry[]; onOrigin: boolean; onClean: () => void; onCancel: () => void }>) {
  const branches = list.branches ?? [];
  const some = (n: number, m: number) =>
    [n && counted(n, 'branch', 'branches'), m && counted(m, 'worktree')].filter(Boolean).join(' and ');
  const mergedTrees = merged.filter(isWorktree).length;
  const going = some(merged.length - mergedTrees, mergedTrees);
  const stays = some(branches.length - (merged.length - mergedTrees), list.worktrees.length - mergedTrees);
  const origin = onOrigin && merged.some((entry) => isWorktree(entry) || entry.pushed);
  const refused = list.remote?.refused ?? [];
  return (
    <GroupQuestion
      name="Clean up merged"
      title={
        merged.length
          ? `${going} ${merged.length === 1 ? 'goes' : 'go'}${origin ? ', here and on origin' : ''}:`
          : 'UAM knows of nothing that is merged now.'
      }
      text={
        <>
          {merged.length > 0 && (
            <ul>
              {merged.map((entry) => (
                <li key={keyOf(entry)}>
                  <Mono>{nameOf(entry)}</Mono>
                </li>
              ))}
            </ul>
          )}
          <p>
            {merged.length
              ? `${merged.length === 1 ? 'It is' : 'They are'} merged, so no commit is lost. `
              : 'It looks once more, and removes what is merged by then. '}
            {stays && `${stays} ${stays.startsWith('1 ') && !stays.includes(' and ') ? 'stays' : 'stay'}. `}
            {onOrigin &&
              refused.length > 0 &&
              `UAM also tries ${counted(refused.length, 'branch', 'branches')} again that origin kept.`}
          </p>
        </>
      }
      actions={
        <Button variant={merged.length ? 'destructive' : 'primary'} onClick={onClean}>
          {merged.length ? `Delete ${going}` : 'Look and clean up'}
        </Button>
      }
      onCancel={onCancel}
    />
  );
}

const STAGE = { active: '', settled: 'settled', archived: 'archived' } as const;

/** The thread's name, which opens it, over the branch. */
function useEntryText(entry: Entry) {
  const { projects } = useContext(TaskList);
  const actions = useTaskActions();
  const project = projects.find((p) => p.id === entry.project_id);
  const { task_id, thread } = entry;
  return {
    mark: project ? <ProjectBadge badge={project.badge} /> : <GitBranchIcon />,
    title: task_id ? (
      <Link quiet onClick={() => actions.select(task_id)}>
        {thread || 'New thread'}
      </Link>
    ) : (
      'No thread'
    ),
    text: (
      <>
        <Mono>{nameOf(entry)}</Mono>
        {entry.stage && STAGE[entry.stage] && <span className="pl-2">{STAGE[entry.stage]}</span>}
      </>
    ),
  };
}

/** What removing it loses, a line for each kind, in words. */
function losses(entry: Entry): string[] {
  if (!isWorktree(entry)) return entry.commits ? [`${counted(entry.commits, 'commit')} only here`] : [];
  const { uncommitted, incomplete } = entry;
  return [
    incomplete && !uncommitted && 'Its files could not be read',
    uncommitted && `${incomplete ? 'At least ' : ''}${counted(uncommitted, 'file')} not committed`,
    entry.unpushed && `${counted(entry.unpushed, 'commit')} not pushed`,
  ].filter((line): line is string => !!line);
}

/** Why the clean-up leaves it, in the words of the service, unless a loss says it already. */
function reason({ kept }: Entry): string {
  if (!kept || kept.endsWith('not committed')) return '';
  return kept
    .split(': ')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('. ');
}

function EntryRow({
  entry,
  largest,
  off,
  waits,
  asked,
  failed,
  onAsk,
  onCancel,
  onRemove,
}: Readonly<{
  entry: Entry;
  largest: number;
  off: boolean;
  waits: boolean;
  asked: Asked;
  failed: { text: string; again: () => void } | null;
  onAsk: () => void;
  onCancel: () => void;
  onRemove: () => void;
}>) {
  const { mark, title, text } = useEntryText(entry);
  const actions = useTaskActions();
  const worktree = isWorktree(entry);
  const lost = losses(entry);
  const why = reason(entry);
  const size = worktree ? entry.size_bytes : undefined;
  let state: ReactNode = (
    <>
      {lost.map((line) => (
        <div key={line}>{line}</div>
      ))}
      {why &&
        (entry.url ? (
          <Link href={entry.url} external>
            {why}
          </Link>
        ) : (
          <div>{why}</div>
        ))}
      {!lost.length && !why && <span className="text-muted">All saved</span>}
    </>
  );
  if (waits)
    state = (
      <span role="status" className="inline-flex items-center gap-1.5">
        <Dot tone="work" />
        {worktree ? 'Removing' : 'Deleting'}
      </span>
    );
  return (
    <ListItem
      mark={mark}
      title={title}
      off={waits}
      cells={
        <>
          <ListCell width="xl" tone={waits ? 'work' : lost.length ? 'attention' : undefined}>
            {state}
          </ListCell>
          <ListCell numeric width="s" share={size === undefined ? undefined : size / largest}>
            {worktree &&
              (size === undefined ? 'Measuring…' : `${entry.size_partial ? '≥ ' : ''}${worktreeSizeText(size)}`)}
          </ListCell>
        </>
      }
      actions={
        offers(entry, 'remove') && !waits ? (
          <Button
            size="sm"
            variant="secondary"
            aria-label={worktree ? `Remove worktree ${nameOf(entry)}` : `Delete branch ${entry.branch}`}
            disabled={off}
            onClick={onAsk}
          >
            {worktree ? 'Remove' : 'Delete'}
          </Button>
        ) : undefined
      }
      question={
        asked && {
          ...(worktree
            ? worktreeQuestion(entry, asked.uncommitted ?? { total: entry.uncommitted, files: [] })
            : branchQuestion(entry)),
          onCancel,
          actions: (
            <>
              <Button variant="destructive" onClick={onRemove}>
                {worktree ? removeLabel(asked.uncommitted) : 'Delete branch'}
              </Button>
              {worktree && entry.task_id && actions.openChanges && (
                <Button variant="secondary" onClick={() => actions.openChanges?.(entry.task_id!)}>
                  Look at the changes
                </Button>
              )}
            </>
          ),
        }
      }
    >
      {text}
      {failed && <Refusal {...failed} />}
    </ListItem>
  );
}

function GoneRow({ entry, text }: Readonly<Gone>) {
  const words = useEntryText(entry);
  return (
    <ListItem
      mark={words.mark}
      title={words.title}
      off
      cells={
        <>
          <ListCell width="xl">{text}</ListCell>
          <ListCell numeric width="s" />
        </>
      }
    >
      {words.text}
    </ListItem>
  );
}

const removeLabel = (left?: Uncommitted) =>
  left?.total ? `Remove and lose ${left.incomplete ? 'at least ' : ''}${counted(left.total, 'file')}` : 'Remove';

/** The files that removing a worktree loses, as the service read them at the press. */
function worktreeQuestion(w: WorktreeEntry, { total, files, incomplete }: Uncommitted) {
  const more = total - files.length;
  return {
    title: total
      ? `${incomplete ? 'At least ' : ''}${counted(total, 'file is', 'files are')} not committed. ${total === 1 ? 'It' : 'They'} will be lost:`
      : 'UAM could not read which files are not committed. They will be lost.',
    text: (
      <>
        {files.length > 0 && (
          <ul>
            {files.map((file) => (
              <li key={file.path}>
                <Mono>{file.path}</Mono> <span className="text-muted">{file.status}</span>
              </li>
            ))}
            {more > 0 && <li>{counted(more, 'more file')}</li>}
          </ul>
        )}
        <p>
          {w.branch &&
            `The branch stays${w.unpushed ? `, with its ${counted(w.unpushed, 'commit that is', 'commits that are')} not pushed` : ''}. `}
          {w.task_id && 'The thread stays too.'}
        </p>
      </>
    ),
  };
}

/**
 * What deleting a branch loses, by the commits that are nowhere else. What a reset or an amend took off it is only in its
 * reflog, which goes too and is not counted.
 */
function branchQuestion(b: KeptBranch) {
  return {
    title: b.commits
      ? `${counted(b.commits, 'commit is', 'commits are')} on no other branch. ${b.commits === 1 ? 'It' : 'They'} will be lost.`
      : 'Older versions of its commits will be lost.',
    text: (
      <p>
        {!b.commits &&
          'Its commits are also on another branch or on origin. Versions from before a reset or an amend are only here. '}
        {b.pushed ? 'The copy on origin stays.' : 'The branch is not on origin.'}
      </p>
    ),
  };
}

/** Closed lines below the lists: what stays on origin and why, and what settling removed. */
function Facts({ list }: Readonly<{ list: Worktrees }>) {
  const { projects } = useContext(TaskList);
  useMinuteTick();
  const refused = list.remote?.refused ?? [];
  const { removed } = list;
  const freed = removed.reduce((n, r) => n + (r.size_bytes ?? 0), 0);
  if (!refused.length && !removed.length) return null;
  return (
    <div>
      {refused.length > 0 && (
        <ClosedLine
          title={`Stays on origin: ${counted(refused.length, 'branch', 'branches')}`}
          holds={refused.length === 1 ? refused[0]!.branch : undefined}
        >
          <List compact aria-label="Stays on origin">
            {refused.map((r) => (
              <ListItem key={`${r.branch} ${r.reason}`} title={<Mono>{r.branch}</Mono>}>
                {r.reason}
              </ListItem>
            ))}
          </List>
          <Note>UAM tries again at the next clean-up.</Note>
        </ClosedLine>
      )}
      {removed.length > 0 && (
        <ClosedLine
          title={`Removed on settling: ${counted(removed.length, 'worktree')}`}
          holds={`${freed ? `${worktreeSizeText(freed)} freed, the last one ` : 'The last one '}${timeAgo(removed[0]!.at)}`}
        >
          <List compact aria-label="Removed on settling">
            {removed.map((r) => {
              const project = projects.find((p) => p.id === r.project_id);
              return (
                <ListItem
                  key={`${r.path}:${r.at}`}
                  mark={project && <ProjectBadge badge={project.badge} />}
                  title={r.thread || 'New thread'}
                  actions={
                    <time className="text-caption text-muted" dateTime={r.at} title={dateTime(r.at)}>
                      {timeAgo(r.at)}
                    </time>
                  }
                >
                  <Mono>{r.branch}</Mono>
                  {r.branch_removed && ' · merged, branch removed'}
                  {r.size_bytes !== undefined && ` · ${worktreeSizeText(r.size_bytes)} freed`}
                </ListItem>
              );
            })}
          </List>
        </ClosedLine>
      )}
    </div>
  );
}

const FolderPicker = lazyAgain(() => import('../FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** `path` with the home folder as ~, when the default folder (<home>/.uam/worktrees) gives it away. */
function homePath(path: string, defaultRoot?: string): string {
  const home = defaultRoot?.endsWith('/.uam/worktrees') ? defaultRoot.slice(0, -'/.uam/worktrees'.length) : '';
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

function NewWorktrees({ list }: Readonly<{ list: Worktrees | null }>) {
  const settings = useSettings();
  const { save } = useRows();
  const prefix = settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX;
  const [browsing, setBrowsing] = useState(false);
  const browse = useRef<HTMLButtonElement>(null);
  const folder = settings.default_project_dir ?? '';
  const saveFolder = (default_project_dir: string) => save('default-project-dir', { default_project_dir });
  const closePicker = () => {
    setBrowsing(false);
    browse.current?.focus();
  };
  return (
    <>
      <SettingGroup title="New worktrees">
        <SettingRow
          id="threads-in-folder"
          title="New threads start in"
          help="A new worktree starts from the newest state on the remote."
          more="It gives each thread its own copy of the repository. A project without git or without a remote always uses its folder. You can pick another place for each thread."
        >
          <Segmented
            // Clear of the area around "More" that a finger presses.
            className="pointer-coarse:mt-1.5"
            value={settings.threads_in_folder ? 'folder' : 'worktree'}
            onValueChange={(v) => void save('threads-in-folder', { threads_in_folder: v === 'folder' })}
            items={[
              { value: 'worktree', label: 'New worktree' },
              { value: 'folder', label: 'Project folder' },
            ]}
          />
        </SettingRow>
        <TextRow
          id="branch-prefix"
          title="Branch prefix"
          help={
            <>
              New branches are named like <Mono>{prefix}fix-login</Mono>. A project can set its own.
            </>
          }
          more="Empty gives no prefix. A prefix that does not end in / or - gets a /. Branches from before keep their names."
          width="w-36"
          field={{ code: true, placeholder: 'No prefix' }}
          value={prefix}
          onSave={(branch_prefix) => save('branch-prefix', { branch_prefix })}
        />
        <TextRow
          id="default-project-dir"
          title="Default project location"
          help="Add project starts here. Empty is the home folder."
          width="w-64"
          field={{ code: true, placeholder: '/path/to/projects' }}
          value={folder}
          onSave={saveFolder}
          beside={
            <Button
              ref={browse}
              variant="secondary"
              aria-expanded={browsing}
              aria-controls={browsing ? 'default-project-dir-picker' : undefined}
              onClick={() => setBrowsing(!browsing)}
            >
              Browse…
            </Button>
          }
        />
        {browsing && (
          <Suspense fallback={null}>
            <FolderPicker
              id="default-project-dir-picker"
              start={folder}
              onUse={(path) => {
                closePicker();
                void saveFolder(path);
              }}
              onClose={closePicker}
            />
          </Suspense>
        )}
        {list && (
          <SettingRow
            id="worktree-folder"
            title="Folder for new worktrees"
            help={
              <>
                Copilot sets it with <Mono>worktreePathTemplate</Mono>. Worktrees that exist stay where they are.
              </>
            }
          >
            <Mono title={list.root}>{homePath(list.root, list.default_root)}</Mono>
          </SettingRow>
        )}
        <SwitchRow
          id="delete-remote-branches"
          title="Delete merged branches on the remote too"
          help="The clean-up and settling also delete the copy on origin."
          more="UAM deletes a branch that it made once its pull or merge request is merged and nothing would be lost. The copy on origin stays when somebody pushed to it after the merge, or when an open request merges into it."
          on={!settings.keep_remote_branches}
          patch={(on) => ({ keep_remote_branches: !on })}
        />
      </SettingGroup>
      <div>
        <SetupCommands />
        {settings.check_gate && <CheckCommands />}
      </div>
    </>
  );
}

/** Each project's command that runs once in each new worktree. Only what the owner types here runs. */
function SetupCommands() {
  const { projects } = useContext(TaskList);
  const rows = projects.filter((p) => !p.scratch && (p.setup_command || offers(p, 'worktree')));
  if (!rows.length) return null;
  return (
    <ClosedLine
      id="setup-commands"
      title="Setup command of each project"
      holds={`${rows.filter((p) => p.setup_command).length} of ${rows.length} set`}
    >
      <Note>
        It runs once in each new worktree, before the first message goes to the agent. The files that{' '}
        <Mono>.worktreeinclude</Mono> names are copied first. <Mono>$UAM_PORT_BASE</Mono> is the first of ten ports that
        the worktree has to itself.
      </Note>
      <List dense aria-label="Setup commands">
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
      </List>
    </ClosedLine>
  );
}

/** The commands of the Check gate, found in each project's files or set here. A project's files can change, so they are read each time. */
function CheckCommands() {
  const api = useApi();
  const { projects } = useContext(TaskList);
  const [found, setFound] = useState<Record<string, CheckCommandFound> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.checkCommands().then(
      (f) => live && setFound(f),
      (e: unknown) => live && setError(describeError(e)),
    );
    return () => {
      live = false;
    };
  }, [api]);
  const rows = projects.filter((p) => !p.scratch);
  const known = rows.filter((p) => p.check_command || found?.[p.id]).length;
  function where(p: Project) {
    if (p.check_command) return 'Set here';
    const at = found?.[p.id];
    if (at) return `Found in ${at.found_in}`;
    return found ? 'No check command found; the gate skips this project.' : 'Looking for a check command…';
  }
  return (
    <ClosedLine
      id="check-commands"
      title="Check command of each project"
      holds={found ? `${known} of ${rows.length} known` : undefined}
    >
      <Note>The Check gate runs it after a turn that edited files, in Allow all threads only.</Note>
      {error ? (
        <Note tone="error" role="alert">
          Could not look for the check commands: {error}
        </Note>
      ) : (
        <List dense aria-label="Check commands">
          {rows.map((p) => (
            <CommandRow
              key={p.id}
              project={p}
              kind="check"
              own={p.check_command}
              found={found?.[p.id]?.command}
              where={where(p)}
              placeholder={found?.[p.id]?.command ?? 'e.g. go test ./...'}
            />
          ))}
        </List>
      )}
    </ClosedLine>
  );
}

/** A project's command, its own or the one that was `found`, and `where` it comes from. Saved empty, its own one goes. */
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
  const id = `${kind}-command-${project.id}`;
  const [draft, setDraft] = useKept<string | null>(id, null);
  const { run, waits } = useRows();
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const command = own ?? found;
  const send = (value: string) =>
    run(id, () =>
      api.updateProject(project.id, kind === 'check' ? { check_command: value } : { setup_command: value }),
    );
  function close() {
    setDraft(null);
    requestAnimationFrame(() => button.current?.focus());
  }
  function submit(value: string) {
    // The found command typed back is no override: it keeps following the project's files.
    const next = !own && value === found ? '' : value;
    if (next === (own ?? '')) close();
    else void send(next).then((ok) => ok && close());
  }
  if (draft === null)
    return (
      <ListItem
        title={project.name}
        actions={
          <>
            {command && <Mono cut>{command}</Mono>}
            <Button
              ref={button}
              size="sm"
              variant="secondary"
              aria-label={`${command ? 'Change' : 'Set'} the ${kind} command of ${project.name}`}
              onClick={() => {
                setDraft(command ?? '');
                requestAnimationFrame(() => input.current?.focus());
              }}
            >
              {command ? 'Change' : 'Set'}
            </Button>
          </>
        }
      >
        {where}
      </ListItem>
    );
  return (
    <ListItem
      title={project.name}
      actions={
        <form
          className="flex min-w-0 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!waits(id)) submit(draft.trim());
          }}
        >
          <Input
            ref={input}
            aria-label={`${kind === 'check' ? 'Check' : 'Setup'} command of ${project.name}`}
            className="w-64 min-w-0"
            code
            spellCheck={false}
            autoComplete="off"
            placeholder={placeholder}
            value={draft}
            readOnly={waits(id)}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" size="sm" variant="primary" loading={waits(id)}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={close}>
            Cancel
          </Button>
        </form>
      }
    >
      {where}
      <RowAnswer id={id} />
    </ListItem>
  );
}
