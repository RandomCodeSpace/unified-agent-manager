import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Archive, Check, Folder, PencilLine, TriangleAlert, Users } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SpecsRepoChoice, type SpecsRepoFolder } from '../../api';
import { cn } from '../../lib/cn';
import { Loading, Note } from '../common';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/input';
import { Uam, uamText } from '../ui/uam';

/** The last element of a path. */
const base = (path: string) => path.slice(path.replace(/\/+$/, '').lastIndexOf('/') + 1).replace(/\/+$/, '');

/** A Project's folder in its specs repo as the owner reads it: `team-specs/ledger-app`. */
export const specsLabel = (r: SpecsRepoChoice) => `${base(r.dir)}/${r.folder}`;

/** The OpenSpec store id the service makes of a Project's folder in a specs repo: both names in kebab-case. */
export function storeId(r: SpecsRepoChoice): string {
  const id = `${base(r.dir)}-${r.folder}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return id.length > 64 ? id.slice(0, 64).replace(/-+$/, '') : id;
}

/** Whether two choices name the same place; null is the Project's own folder. */
export const sameSpecsRepo = (a: SpecsRepoChoice | null | undefined, b: SpecsRepoChoice | null | undefined) =>
  (a?.dir ?? '') === (b?.dir ?? '') && (a?.folder ?? '') === (b?.folder ?? '');

/** The folder name rule the service holds a Project folder in a specs repo to: one plain, visible name. */
export function specsFolderProblem(folder: string): string {
  if (!folder.trim()) return 'Name the folder for this Project.';
  if (folder !== folder.trim() || folder.includes('/') || folder.startsWith('.') || /\p{Cc}/u.test(folder))
    return 'Use one folder name, without / or a leading dot.';
  return '';
}

const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{s}</code>;

/**
 * The warnings a specs repo choice repeats wherever it shows (mock d): who else shares the repo, that Backups copy the
 * Project's folder there, and that agents write outside the Thread's folder.
 */
export function SpecsWarnings({ path, shared }: Readonly<{ path: string; shared: string[] }>) {
  const line = 'flex items-start gap-2';
  const icon = 'mt-0.5 size-4 shrink-0';
  return (
    <div className="flex flex-col gap-1.5 rounded-sm bg-warning-wash px-3 py-2 text-ui text-warning">
      {shared.length > 1 && (
        <p className={line}>
          <Users aria-hidden="true" className={icon} />
          <span>
            Shared by {shared.length} Projects: {shared.join(', ')}.
          </span>
        </p>
      )}
      <p className={line}>
        <Archive aria-hidden="true" className={icon} />
        <span>Backups include {code(path)}.</span>
      </p>
      <p className={line}>
        <PencilLine aria-hidden="true" className={icon} />
        <span>
          Agents write in {code(path)}, outside the Thread folder. Changes and Rewind do not track edits there.
        </span>
      </p>
    </div>
  );
}

/**
 * Specs go to (mock C): the Project's own folder, as today, or a specs repo with a folder for this Project in it. The
 * same field in the setup dialog and in Edit project; `moved` adds that existing features stay where they are.
 */
export function SpecsRepoField({
  projectName,
  value,
  onChange,
  disabled,
  moved,
  tool = 'Spec Kit',
}: Readonly<{
  projectName: string;
  value: SpecsRepoChoice | null;
  onChange: (next: SpecsRepoChoice | null) => void;
  disabled?: boolean;
  /** The Project kept its specs in its own folder until now: the note says nothing moves. */
  moved?: boolean;
  /** The tool whose files the check line names. */
  tool?: string;
}>) {
  const api = useApi();
  const id = useId();
  const [choosing, setChoosing] = useState(false);
  const [dir, setDir] = useState(value?.dir ?? '');
  const [folder, setFolder] = useState(value?.folder ?? projectName);
  const [checked, setChecked] = useState<{ dir: string; folder?: SpecsRepoFolder; error?: string } | null>(null);
  const repo = value !== null;
  useEffect(() => {
    if (!repo || !dir) return;
    const ctl = new AbortController();
    api.checkSpecsRepo(dir, ctl.signal).then(
      (f) => setChecked({ dir, folder: f }),
      (e: unknown) => !ctl.signal.aborted && setChecked({ dir, error: describeError(e) }),
    );
    return () => ctl.abort();
  }, [api, repo, dir]);
  const check = checked?.dir === dir ? checked : null;
  const folderProblem = repo ? specsFolderProblem(folder) : '';
  const emit = (nextDir: string, nextFolder: string) => onChange({ dir: nextDir, folder: nextFolder });
  const shared = check?.folder ? [...new Set([projectName, ...check.folder.used_by])] : [projectName];
  const card = (on: boolean) =>
    cn(
      'flex cursor-default gap-3 rounded-sm border px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-focus data-disabled:opacity-60',
      on ? 'border-ink' : 'border-hairline',
    );
  const dot = (
    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-hairline-strong bg-raised group-data-checked/radio:border-ink">
      <span className="size-2 rounded-full bg-ink opacity-0 group-data-checked/radio:opacity-100" />
    </span>
  );
  return (
    <div className="flex flex-col gap-2">
      <RadioGroup
        aria-label="Specs go to"
        value={repo ? 'repo' : 'here'}
        disabled={disabled}
        onValueChange={(v) => onChange(v === 'repo' ? { dir, folder } : null)}
        className="flex flex-col gap-2"
      >
        <Radio.Root value="here" className={cn(card(!repo), 'group/radio')}>
          {dot}
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ui text-ink">In this repo</span>
            <span className="text-caption text-muted">
              {code('specs/')} and {code('.specify/')} in {projectName}, as today.
            </span>
          </span>
        </Radio.Root>
        <div className={cn(card(repo), 'flex-col gap-2 p-0')}>
          <Radio.Root value="repo" className="group/radio flex cursor-default gap-3 px-3 pt-2.5 text-left">
            {dot}
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-ui text-ink">A specs repo</span>
              <span className="text-caption text-muted">
                A separate git checkout on this machine. Several Projects can share one.
              </span>
            </span>
          </Radio.Root>
          {repo && (
            <div className="flex flex-col gap-2 pr-3 pb-3 pl-10">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm bg-fill px-2.5 font-mono text-code-sm text-ink">
                  <Folder aria-hidden="true" className="size-4 shrink-0 text-muted" />
                  <span className="truncate" title={dir}>
                    {dir || <span className="font-sans text-ui text-muted">No folder chosen</span>}
                  </span>
                </span>
                <Button variant="secondary" disabled={disabled} onClick={() => setChoosing(true)}>
                  Choose…
                </Button>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <label htmlFor={`${id}-folder`} className="text-caption text-muted">
                  Folder for this Project
                </label>
                <Input
                  id={`${id}-folder`}
                  className="w-48 font-mono text-code-sm"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={disabled}
                  aria-invalid={!!folderProblem}
                  value={folder}
                  onChange={(e) => {
                    setFolder(e.target.value);
                    emit(dir, e.target.value);
                  }}
                />
              </div>
              {folderProblem && <Note tone="error">{folderProblem}</Note>}
              {dir && !check && <Loading label="Checking the folder" />}
              {check?.error && <Note tone="error">{check.error}</Note>}
              {check?.folder &&
                (check.folder.git && !check.folder.project && !check.folder.problem ? (
                  <p className="flex items-center gap-1.5 text-caption text-body">
                    <Check aria-hidden="true" className="size-3.5 text-success" />
                    <span>
                      Git repo
                      {check.folder.branch && (
                        <>
                          {' '}
                          on <strong className="font-semibold">{check.folder.branch}</strong>
                        </>
                      )}
                      . {tool} files go in {code(`${folder}/`)}.
                    </span>
                  </p>
                ) : (
                  <Note tone="error">
                    {check.folder.project
                      ? uamText(`${dir} is a UAM Project (${check.folder.project}), not a specs repo.`)
                      : (check.folder.problem ?? `${dir} is not a git repo.`)}
                  </Note>
                ))}
              {dir && <SpecsWarnings path={dir} shared={shared} />}
            </div>
          )}
        </div>
      </RadioGroup>
      {repo && moved && (
        <p className="flex items-start gap-2 rounded-sm bg-warning-wash px-3 py-2 text-ui text-warning">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            Features already in {code('specs/')} in {projectName} stay there. <Uam /> moves nothing; new features go to
            the specs repo.
          </span>
        </p>
      )}
      {choosing && (
        <SpecsRepoChooser
          onClose={() => setChoosing(false)}
          onPick={(path) => {
            setDir(path);
            emit(path, folder);
            setChoosing(false);
          }}
        />
      )}
    </div>
  );
}

/**
 * Choose the specs repo (mock b): the folders UAM can see, where only a git repo that is no Project can be picked,
 * and New specs repo, which makes a folder and runs git init in it. Nothing is pushed.
 */
export function SpecsRepoChooser({
  onClose,
  onPick,
}: Readonly<{ onClose: () => void; onPick: (path: string) => void }>) {
  const api = useApi();
  const [open, setOpen] = useState(true);
  const [folders, setFolders] = useState<SpecsRepoFolder[] | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState('');
  const [parent, setParent] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.specsRepos().then(
      (list) => {
        if (!live) return;
        setFolders(list);
        const first = list.find((f) => f.git && !f.project);
        setParent((p) => p || (first ? first.path.slice(0, first.path.lastIndexOf('/') + 1) : ''));
      },
      (e: unknown) => live && setError(describeError(e)),
    );
    return () => {
      live = false;
    };
  }, [api]);
  const creating = !!name.trim();
  const done = async () => {
    if (!creating) {
      onPick(picked);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const made = await api.createSpecsRepo(parent.replace(/\/+$/, '') || '/', name.trim());
      onPick(made.path);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && setOpen(false)}
      onClosed={onClose}
      className="max-w-sheet"
      title="Choose the specs repo"
      footer={
        <>
          {error && (
            <Note tone="error" role="alert" className="w-full">
              {error}
            </Note>
          )}
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            variant="ink"
            loading={busy}
            disabled={creating ? !parent.trim() : !picked}
            onClick={() => void done()}
          >
            {creating ? 'Create and use' : 'Use this folder'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-ui text-muted">
        Folders <Uam /> can see: Project folders, recent folders and their neighbours. Only git repos can be picked.
      </p>
      {!folders && !error && <Loading label="Listing folders" />}
      {folders && (
        <RadioGroup
          aria-label="Folders"
          value={picked}
          onValueChange={(v) => setPicked(v as string)}
          className="flex flex-col"
        >
          {folders.map((f) => {
            const usable = f.git && !f.project && !f.problem;
            const others = f.used_by.length ? ` · used by ${f.used_by.join(', ')}` : '';
            const why = f.project
              ? 'A UAM Project, not a specs repo'
              : f.problem
                ? f.problem
                : f.git
                  ? `Git repo${others}`
                  : 'Not a git repo';
            return (
              <Radio.Root
                key={f.path}
                value={f.path}
                disabled={!usable}
                className="flex cursor-default items-start gap-3 rounded-sm px-2 py-2 text-left hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-focus data-checked:bg-fill data-disabled:pointer-events-none data-disabled:opacity-60"
              >
                <Folder aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-ui text-ink">{f.name}</span>
                  <span className="truncate text-caption text-muted">
                    <span className="font-mono text-code-sm">{f.path}</span> · {uamText(why)}
                  </span>
                </span>
              </Radio.Root>
            );
          })}
        </RadioGroup>
      )}
      <fieldset className="mt-3 flex flex-col gap-2 rounded-sm border border-hairline px-3 py-2.5" disabled={busy}>
        <legend className="px-1 text-ui text-ink">New specs repo</legend>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            aria-label="New specs repo's parent folder"
            className="min-w-0 flex-1 font-mono text-code-sm"
            spellCheck={false}
            autoComplete="off"
            placeholder="/path/to/folder/"
            value={parent}
            onChange={(e) => setParent(e.target.value)}
          />
          <Input
            aria-label="New specs repo's name"
            className="w-44 font-mono text-code-sm"
            spellCheck={false}
            autoComplete="off"
            placeholder="product-specs"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <p className="text-caption text-muted">
          <Uam /> makes the folder and runs {code('git init')} in it. Nothing is pushed.
        </p>
      </fieldset>
    </Dialog>
  );
}
