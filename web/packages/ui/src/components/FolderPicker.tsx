import { ChoiceList, PathField, Row, type Choice } from '@nodaic/ui';
import { ArrowUp, Folder, FolderPlus, FolderSymlink, GitBranch } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { ApiError, describeError, isStatus, type DirEntry, type DirList, type Project } from '../api';
import { useApi } from '../ApiContext';
import { cn } from '../lib/cn';
import { cleanPath, isWholePath, listingError, parentOf } from '../lib/folders';
import { usePage } from '../lib/page';
import { PHONE } from '../lib/phone';
import { Note, ProjectBadge, useMedia } from './common';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';

/** One listing request. A fresh object each time, so the same folder can be listed again after a folder is created in it. */
interface Want {
  /** Absent: the instance's default project location, or the service user's home. */
  path?: string;
  /** Dot-folders too; the server filters and caps after the filter. */
  hidden: boolean;
  /** Fall back to the instance default when this path cannot be listed (the field held something that is not a folder). */
  fallback?: boolean;
  /** The letters of the path field, sent once the folder holds more than one listing shows: the server filters before its cap. */
  filter?: string;
  /** The path is written by a person: this folder keeps its place until the other one is there, and the words stay. */
  from?: Want;
}

interface Listing extends DirList {
  for: Want;
  /** Why `entries` is empty; the path and Up still work on the folder that failed. */
  error?: string;
}

/** How long typing rests before a capped folder is listed again, filtered by the server. */
const FILTER_MS = 250;

/**
 * The choice of a folder: the one that shows, or the row in it that is selected, is the target. In the path field a
 * press on a part opens that folder, letters filter the folders that show, and a complete path opens with Enter or Open;
 * until then nothing is the target. A path that cannot open stays in the field, with the reason.
 */
export function useFolderChoice({ start, fallback = false }: { start: string; fallback?: boolean }) {
  const api = useApi();
  const root = useRef<HTMLDivElement>(null);
  const [want, setWant] = useState<Want>(() => ({ path: cleanPath(start) || undefined, hidden: false, fallback }));
  /** The request in flight or answered last; a create that finishes after the user moved on must not undo the move. */
  const latest = useRef(want);
  const [listing, setListing] = useState<Listing | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState('');
  // The field keeps its letters itself: another number is a new field, without any.
  const [field, setField] = useState(0);
  /** Why the written path did not open. */
  const [refused, setRefused] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const loading = listing?.for !== want;
  const typedPath = isWholePath(text);
  const filter = typedPath ? '' : text.trim();
  const entries = useMemo(
    () => (listing?.entries ?? []).filter((entry) => entry.name.toLowerCase().includes(filter.toLowerCase())),
    [listing, filter],
  );
  /** What the folders on the screen are of: a written path that is not there yet has not taken their place. */
  const here = (loading && want.from) || want;
  const shownPath = here.path ?? listing?.path ?? '';
  const ready = !loading && !listing.error && !creating && !createBusy && !typedPath && (!filter || !!selected);
  // A path, not an index: a folder just created is the target before the re-list shows it.
  const target = ready ? (selected ?? listing.path) : null;

  const focusList = () => root.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
  const clearText = () => {
    setText('');
    setRefused('');
    setField((n) => n + 1);
  };
  useEffect(() => {
    latest.current = want;
    let live = true;
    api
      .listDirs(want.path, want.hidden, want.filter)
      .then((l) => {
        if (!live) return;
        setListing({ ...l, for: want });
        if (!want.from) return;
        // The keyboard goes from the written path to its folders.
        if (root.current?.contains(document.activeElement)) focusList();
        clearText();
      })
      .catch((e: unknown) => {
        if (!live) return;
        const status = e instanceof ApiError ? e.status : 0;
        // Not a folder (400, 404): start at the instance default. An unreadable folder says so.
        if (want.fallback && status !== 403) {
          setWant({ hidden: want.hidden });
          return;
        }
        const path = want.path ?? '';
        const error =
          path && !path.startsWith('/') ? 'Enter an absolute folder path' : listingError(status, describeError(e));
        if (want.from) {
          setRefused(error);
          setWant({ ...want.from, from: undefined });
          return;
        }
        setListing({ path, parent: parentOf(path), entries: [], truncated: false, for: want, error });
      });
    return () => {
      live = false;
    };
  }, [api, want]);

  // A folder past the listing's cap is found by the server: the letters go to it once typing rests.
  const serverFilter = listing?.truncated || want.filter ? filter : '';
  useEffect(() => {
    if (here !== want || (want.filter ?? '') === serverFilter) return;
    const timer = window.setTimeout(
      () => setWant((w) => ({ path: w.path, hidden: w.hidden, ...(serverFilter && { filter: serverFilter }) })),
      FILTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [serverFilter, here, want]);

  const endCreate = () => {
    setCreating(false);
    setCreateError(null);
  };
  function open(path: string) {
    setWant({ path: cleanPath(path), hidden: want.hidden });
    setSelected(null);
    if (text) clearText();
    endCreate();
    focusList();
  }
  /** Opens what is written in the path field, or the pressed part of it. */
  function openWritten(path: string) {
    setWant({ path: cleanPath(path), hidden: want.hidden, from: here });
    setSelected(null);
    setRefused('');
    endCreate();
  }
  function select(path: string | null) {
    setSelected(path);
    if (path && typedPath) clearText();
  }
  /** The folder that Enter opens after some letters: the one with this name, else the first one that shows. */
  const hit = filter
    ? (entries.find((entry) => entry.name.toLowerCase() === filter.toLowerCase()) ?? entries.at(0))
    : undefined;
  function showHidden(hidden: boolean) {
    if (!hidden && entries.find((entry) => entry.path === selected)?.hidden) setSelected(null);
    setWant({ ...here, hidden, fallback: false, from: undefined });
  }
  async function create() {
    const name = newName.trim();
    if (!name || !listing || loading || createBusy) return;
    const at = want;
    setCreateBusy(true);
    setCreateError(null);
    try {
      const { path } = await api.makeDir(listing.path, name);
      setCreating(false);
      // Select the new folder only while the user is still in the folder it was made in; a move made meanwhile stands.
      if (latest.current.path === at.path) {
        setSelected(path);
        clearText();
        setWant({ path: at.path, hidden: latest.current.hidden || name.startsWith('.') });
      }
      focusList();
    } catch (e) {
      setCreateError(isStatus(e, 409) ? 'A folder with this name already exists' : describeError(e));
    } finally {
      setCreateBusy(false);
    }
  }
  return {
    root,
    listing,
    loading,
    entries,
    selected,
    target,
    shownPath,
    /** The path as the field shows it: letters are a name in the folder that shows. */
    path: text ? shownPath : (selected ?? shownPath),
    field,
    filter,
    /** A name for a new folder, or a path or a name in the field: it is not used yet. */
    typed: !!text || (creating && !!newName),
    /** What has to come before the target can be used, or nothing. */
    first:
      creating || createBusy
        ? 'First create the folder.'
        : typedPath
          ? 'First open the path.'
          : filter && !selected
            ? 'First choose a folder.'
            : '',
    creating,
    newName,
    createBusy,
    createError,
    hidden: want.hidden,
    refused,
    hit,
    setText: (next: string) => {
      setText(next);
      setRefused('');
    },
    setNewName,
    open,
    openWritten,
    select,
    showHidden,
    focusList,
    startCreate: () => {
      setNewName('');
      setCreateError(null);
      setCreating(true);
    },
    cancelCreate: () => {
      endCreate();
      focusList();
    },
    create,
  };
}

export type FolderChoice = ReturnType<typeof useFolderChoice>;

/** A folder as a row: its mark, and in words what it is. */
function folderRow({ name, path, git, link, hidden }: DirEntry, project: Project | undefined): Choice {
  const words = [project ? 'is a project' : git && 'git repository', link && 'link'].filter(Boolean).join(', ');
  const Mark = link ? FolderSymlink : git ? GitBranch : Folder;
  return {
    value: path,
    label: name,
    mark: project ? <ProjectBadge badge={project.badge} /> : <Mark aria-hidden="true" className="size-4 text-muted" />,
    detail: words || undefined,
    content: hidden && !words ? <span className="block truncate text-muted">{name}</span> : undefined,
  };
}

/** The path field, a row that makes a new folder, and the folders of the one that shows. */
export function FolderBrowser({
  choice: c,
  id,
  page = false,
  className,
  children,
}: Readonly<{
  choice: FolderChoice;
  id: string;
  /** It is the page itself: the list takes the height that is left. */
  page?: boolean;
  className?: string;
  /** What stands between the path and the folders. */
  children?: React.ReactNode;
}>) {
  const phone = useMedia(PHONE);
  const { listing, loading, entries, creating, createError, createBusy, open, select } = c;
  const nameInput = useRef<HTMLInputElement>(null);
  const projects = usePage((s) => s.projects);
  const options = useMemo(() => {
    const byFolder = new Map(projects.map((p) => [p.dir, p]));
    return entries.map((entry) => folderRow(entry, byFolder.get(entry.path)));
  }, [entries, projects]);

  useEffect(() => {
    if (creating) nameInput.current?.focus();
  }, [creating]);
  // The name is disabled while the folder is made, which moves focus off it: a failure brings focus back to it.
  useEffect(() => {
    if (createError) nameInput.current?.focus();
  }, [createError]);

  // Letters are a name in the folder that shows, and not in the selected one: that is let go before the first letter
  // comes, as the field forgets its letters with each new path.
  const letGo = () => {
    if (c.selected) flushSync(() => select(null));
  };
  const onPathKey = (e: KeyboardEvent) => {
    const { key, target, nativeEvent } = e;
    if (!(target instanceof HTMLInputElement) || nativeEvent.isComposing) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (key === 'ArrowDown') {
      if (!c.selected && entries.length) select(entries[0].path);
      c.focusList();
    } else if (key === 'Enter' && c.hit) open(c.hit.path);
    else return;
    e.preventDefault();
  };
  /** The list jumps to a name by itself. Past its cap the name may not be there: the letters go to the path field. */
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!listing?.truncated || e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
    e.stopPropagation();
    document.getElementById(`${id}-path`)?.focus();
  };
  return (
    <div ref={c.root} className={cn('@container/folders flex min-h-0 min-w-0 flex-col', className)}>
      <div
        className={cn(
          'flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1',
          page && 'py-2.5 pr-3 pl-1.5 sm:pt-3 sm:pr-6 sm:pb-2 sm:pl-4.5',
        )}
      >
        <Button
          size="icon-md"
          tone="neutral"
          aria-label="Up to the folder above"
          disabled={!listing?.parent}
          onClick={() => listing?.parent && open(listing.parent)}
        >
          <ArrowUp />
        </Button>
        <PathField
          key={c.field}
          id={`${id}-path`}
          label="Folder path"
          className="min-w-0 flex-1 basis-56"
          value={c.path}
          placeholder={phone ? 'Name or path' : 'Type a folder name, or paste a path'}
          onValueChange={c.openWritten}
          onTextChange={c.setText}
          onBeforeInput={letGo}
          onPaste={letGo}
          onCompositionStart={letGo}
          onKeyDown={onPathKey}
        />
        <Checkbox checked={c.hidden} onCheckedChange={c.showHidden} className="@max-md/folders:ml-2">
          Hidden folders
        </Checkbox>
      </div>
      {c.refused && (
        <div className={page ? 'px-4.5 pb-1 sm:px-6' : 'pt-1'}>
          <Note tone="error" role="alert">
            {c.refused}
          </Note>
        </div>
      )}
      {children}
      <div className={cn('flex min-h-0 flex-1 flex-col', page ? 'px-2 pb-2 sm:px-3.5 sm:pb-3' : 'mt-2')}>
        {creating ? (
          <div className="flex min-h-9 shrink-0 items-center gap-2 px-2.5 pointer-coarse:min-h-11">
            <FolderPlus aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <Input
              ref={nameInput}
              aria-label="Name of the new folder"
              aria-invalid={createError ? true : undefined}
              aria-describedby={createError ? `${id}-create-error` : undefined}
              className="min-w-0 max-w-96 flex-1"
              spellCheck={false}
              autoComplete="off"
              value={c.newName}
              disabled={createBusy}
              onChange={(e) => c.setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey)) {
                  e.preventDefault(); // not the form's submit
                  void c.create();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation(); // cancels the row, not the picker or the page
                  c.cancelCreate();
                }
              }}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={loading || createBusy || !c.newName.trim()}
              onClick={() => void c.create()}
            >
              Create
            </Button>
            <Button size="sm" disabled={createBusy} onClick={c.cancelCreate}>
              Cancel
            </Button>
          </div>
        ) : (
          <Row
            size="large"
            look="quiet"
            className="shrink-0"
            mark={<FolderPlus aria-hidden="true" />}
            disabled={loading || !listing || !!listing.error}
            onClick={c.startCreate}
          >
            New folder
          </Row>
        )}
        {creating && createError && (
          <Note id={`${id}-create-error`} tone="error" role="alert" className="mx-2.5 mb-1">
            {createError}
          </Note>
        )}
        <ChoiceList
          label="Folders"
          className={page ? 'min-h-0 flex-1' : undefined}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the arrow keys work at once, as the picker opens on a press
          autoFocus
          arrow
          loading={loading}
          options={options}
          value={options.some((o) => o.value === c.selected) ? c.selected : null}
          onValueChange={(path) => path && !loading && select(path)}
          onTake={(path) => !loading && open(path)}
          onBack={() => listing?.parent && open(listing.parent)}
          onKeyDownCapture={onListKey}
          empty={
            listing?.error ?? (listing && !loading ? (c.filter ? 'No matching folders' : 'No folders here') : null)
          }
          note={
            listing?.truncated &&
            (c.filter ? 'Showing the first 1,000 matches' : 'Showing the first 1,000. Type a name to search them all.')
          }
        />
      </div>
    </div>
  );
}

/**
 * The choice of a folder in its place, below the field that it is for: **Use this folder**, or Ctrl/Cmd+Enter, takes the
 * target. Escape cancels the row of a new folder first, then calls onClose. Add project has the same as a page
 * (project/AddProject.tsx).
 */
export function FolderPicker({
  id,
  start,
  onUse,
  onClose,
}: Readonly<{
  id: string;
  start: string;
  onUse: (path: string) => void;
  onClose: () => void;
}>) {
  const own = useId();
  const choice = useFolderChoice({ start, fallback: true });
  const { target, first } = choice;
  const use = () => target && onUse(target);
  const seen = useEffectEvent(() => {
    // Newer browsers give back a promise, which is no clean-up of the effect.
    choice.root.current?.scrollIntoView({ block: 'nearest' });
  });
  // On a phone the picker scrolls into view. The list takes the focus itself, so the arrow keys work at once.
  useEffect(() => seen(), []);
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- every control inside is focusable; this only relays Ctrl/Cmd+Enter and Escape from them.
    <div
      id={id}
      className="flex flex-col gap-2"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          use();
        } else if (e.key === 'Escape' && !e.defaultPrevented) {
          // Only the picker closes; the event must not reach the document listener of the page or dialog around it.
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <FolderBrowser choice={choice} id={own} />
      <div className="flex items-center justify-end gap-2">
        {first && <Note>{first}</Note>}
        <Button variant="secondary" disabled={!target} onClick={use}>
          Use this folder
        </Button>
      </div>
    </div>
  );
}
