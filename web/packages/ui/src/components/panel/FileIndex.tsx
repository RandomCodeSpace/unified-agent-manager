import {
  FileLink,
  Menu,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  Note as NdNote,
  Question,
  Row,
  SearchInput,
  Text,
} from '@nodaic/ui';
import {
  AppWindow,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  ExternalLink,
  File,
  Folder,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type Artifact,
  type FileEntry,
  type FileList,
  type Project,
  type SessionDetail,
} from '../../api';
import { formatSize } from '../../lib/attachments';
import { cn } from '../../lib/cn';
import { plural } from '../../lib/plural';
import { projectPlace } from '../../lib/preview';
import type { OpenPreview } from '../../lib/previewContext';
import type { OpenFile } from '../../lib/threadPanel';
import { useArtifacts, versionFacts, versionTarget } from '../../lib/useArtifacts';
import { IMAGE_FILE, Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { PanelBar, useKeptScroll } from '../ui/side-panel';
import { Tip } from '../ui/tooltip';
import { NameMenu } from './NameMenu';

/** After so long without a letter the folder is searched. */
const PAUSE_MS = 150;
/** So many answers are enough to choose from; more words find the rest. */
const MOST = 100;

interface Listed {
  /** What it answers: a folder and a search in it. */
  of: string;
  list?: FileList;
  error?: string;
}

/** The entries of a folder, or the files that a search finds. What shows stays until the next answer. */
function useListing(sessionId: string, dir: string, query: string, version: string | number) {
  const api = useApi();
  const [listed, setListed] = useState<Listed | null>(null);
  const of = query ? `?${query}` : dir;
  useEffect(() => {
    const controller = new AbortController();
    const read = () =>
      (query ? api.files(sessionId, query, MOST, controller.signal) : api.tree(sessionId, dir, controller.signal)).then(
        (list) => !controller.signal.aborted && setListed({ of, list }),
        (e: unknown) => !controller.signal.aborted && setListed({ of, error: describeError(e) }),
      );
    const timer = setTimeout(() => void read(), query ? PAUSE_MS : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, sessionId, dir, query, of, version]);
  return { listed, waits: listed?.of !== of };
}

/** The title of some rows. */
const Head = ({ children, end }: Readonly<{ children: ReactNode; end?: ReactNode }>) => (
  <div className="flex min-h-8 items-center gap-2 px-3 pt-2 text-ui">
    <h3 className="shrink-0 font-semibold text-ink">{children}</h3>
    <Text as="span" size="s" tone="neutral" className="min-w-0 truncate">
      {end}
    </Text>
  </div>
);

/** One file or folder of a list, with its state in Git and its size. */
function EntryRow({
  file: { path, type, status, size },
  whole,
  onOpen,
}: Readonly<{
  file: FileEntry;
  /** The path shows, not only the name: the files of a search are in more than one folder. */
  whole: boolean;
  onOpen: (path: string, folder: boolean, row: HTMLElement) => void;
}>) {
  const folder = type === 'directory';
  const at = path.lastIndexOf('/') + 1;
  return (
    <li>
      <Row
        size="small"
        onClick={(e) => onOpen(path, folder, e.currentTarget)}
        end={
          <span className="flex items-center gap-3 text-meta">
            {status && <span>{status}</span>}
            {!folder && size !== undefined && <span className="tabular-nums">{formatSize(size)}</span>}
          </span>
        }
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <FileLink
            plain
            path={path.slice(at) + (folder ? '/' : '')}
            icon={folder ? <Folder aria-hidden="true" /> : <File aria-hidden="true" />}
          />
          {whole && at > 0 && <span className="min-w-0 truncate text-caption text-muted">{path.slice(0, at)}</span>}
        </span>{' '}
      </Row>
    </li>
  );
}

type Doomed = { artifact: Artifact; version?: number };

/** The pages that the Thread published, newest first, each with its versions. */
function Pages({ session, onOpen }: Readonly<{ session: SessionDetail; onOpen: OpenPreview }>) {
  const api = useApi();
  const { list, setList, error } = useArtifacts(session.id, session.artifacts_revision ?? 0);
  const [failure, setFailure] = useState('');
  /** The pages whose older versions show. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  // Deleting removes the snapshot for good, so it asks first, at its place.
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [deleting, setDeleting] = useState(false);
  const remove = async ({ artifact, version }: Doomed) => {
    setFailure('');
    setDeleting(true);
    try {
      await api.deleteArtifact(session.id, artifact.id, version);
      setList(
        (all) =>
          all?.flatMap((a) => {
            if (a.id !== artifact.id) return [a];
            const versions = version ? a.versions.filter((v) => v.version !== version) : [];
            return versions.length ? [{ ...a, versions }] : [];
          }) ?? all,
      );
      setDoomed(null);
    } catch (e) {
      setFailure(`Could not delete: ${describeError(e)}`);
    } finally {
      setDeleting(false);
    }
  };
  if (error)
    return (
      <Note tone="error" role="alert" className="mx-3 my-2">
        Could not load the published pages: {error}
      </Note>
    );
  if (!list?.length) return null;
  const row = (a: Artifact, v: Artifact['versions'][number], newest: boolean) => {
    const others = a.versions.length - 1;
    const only = newest && !others;
    const name = newest ? a.title : `Version ${v.version}`;
    const url = api.artifactUrl(session.id, a.id, v.version);
    const isDoomed = doomed?.artifact.id === a.id && (doomed.version === v.version || (!doomed.version && newest));
    const all = isDoomed && !doomed.version;
    return (
      <li key={`${a.id}/${v.version}`} className={cn('flex min-w-0 flex-col px-3', !newest && 'pl-9')}>
        <Question
          open={isDoomed}
          title={
            all
              ? `Delete “${a.title}”${others ? ` and its ${others + 1} versions` : ''}? The files in the thread folder stay.`
              : `Delete version ${v.version} of “${a.title}”? The other versions stay.`
          }
          actions={
            <Button size="sm" variant="danger" loading={deleting} onClick={() => doomed && void remove(doomed)}>
              {all ? 'Delete page' : 'Delete version'}
            </Button>
          }
          onCancel={() => setDoomed(null)}
        >
          <div className="flex min-h-8 min-w-0 items-center gap-2 pointer-coarse:min-h-11">
            {newest && <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted" />}
            <Button
              size="sm"
              variant="link"
              quiet
              className="min-w-0 shrink"
              title={newest ? a.source : undefined}
              onClick={(e) => onOpen(versionTarget(api, session.id, a, v), e.currentTarget)}
            >
              <span className="truncate">{name}</span>
              {!newest && <span className="sr-only"> of {a.title}</span>}
            </Button>
            {newest && others > 0 && (
              <Button
                size="sm"
                tone="neutral"
                className="shrink-0 text-meta font-normal"
                aria-expanded={unfolded.has(a.id)}
                aria-label={`${plural(a.versions.length, 'version')} of ${a.title}`}
                onClick={() =>
                  setUnfolded((was) => {
                    const now = new Set(was);
                    if (!now.delete(a.id)) now.add(a.id);
                    return now;
                  })
                }
              >
                {plural(a.versions.length, 'version')}
                {unfolded.has(a.id) ? <ChevronDown /> : <ChevronRight />}
              </Button>
            )}
            <span className="flex-1" />
            {/* A narrow panel gives the room to the title, and has the facts in the menu. */}
            <Text as="span" size="s" tone="neutral" className="shrink-0 @max-[420px]/files:hidden">
              {versionFacts(v)}
            </Text>
            <Menu
              align="end"
              trigger={
                <Button
                  size="icon-sm"
                  tone="neutral"
                  aria-label={`Actions for ${newest ? a.title : `version ${v.version} of ${a.title}`}`}
                >
                  <Ellipsis />
                </Button>
              }
            >
              <MenuGroup label={`Version ${v.version}: ${versionFacts(v)}`}>
                <MenuItem icon={<ExternalLink />} href={url} target="_blank" rel="noopener noreferrer">
                  Open in new tab
                </MenuItem>
                <MenuSeparator />
                {!only && (
                  <MenuItem icon={<Trash2 />} movesFocus onClick={() => setDoomed({ artifact: a, version: v.version })}>
                    Delete version {v.version}…
                  </MenuItem>
                )}
                {newest && (
                  <MenuItem icon={<Trash2 />} movesFocus onClick={() => setDoomed({ artifact: a })}>
                    Delete page…
                  </MenuItem>
                )}
              </MenuGroup>
            </Menu>
          </div>
        </Question>
      </li>
    );
  };
  return (
    <section aria-label="Published pages" className="@container/files">
      <Head end={list.length}>Published pages</Head>
      {failure && (
        <Note tone="error" role="alert" className="mx-3 mb-1">
          {failure}
        </Note>
      )}
      <ul className="flex flex-col">
        {list.flatMap((a) => {
          const [newest, ...older] = [...a.versions].reverse();
          return [row(a, newest, true), ...(unfolded.has(a.id) ? older.map((v) => row(a, v, false)) : [])];
        })}
      </ul>
    </section>
  );
}

/** The start of Files: a search in the Thread's folder, its published pages, and the folder itself, one level at a time. */
export function FileIndex({
  session,
  project,
  dir,
  open,
  onShow,
  onOpen,
}: Readonly<{
  session: SessionDetail;
  project?: Project;
  /** The folder that shows, "" for the first one. */
  dir: string;
  open: readonly OpenFile[];
  onShow: (key: string) => void;
  onOpen: OpenPreview;
}>) {
  const api = useApi();
  const id = useId();
  const [query, setQuery] = useState('');
  const [reads, setReads] = useState(0);
  // A tool, a command or a turn that changed files reads the folder again.
  const { listed, waits } = useListing(session.id, dir, query.trim(), `${session.files_at ?? ''} ${reads}`);
  const scroller = useKeptScroll();
  const top = session.workdir.split('/').filter(Boolean).pop() || session.workdir;
  const searches = !!listed?.of.startsWith('?');
  const parent = dir.split('/').slice(0, -1).join('/');
  const show = (path: string, folder: boolean, row: HTMLElement) => {
    const name = path.split('/').pop() || path;
    if (folder) onOpen({ folder: path, name, description: path }, row);
    else
      onOpen(
        {
          url: api.viewFileUrl(session.id, path),
          name,
          description: path,
          path,
          frameable: true,
          image: IMAGE_FILE.test(path),
          file: true,
        },
        row,
      );
  };
  const { list, error } = listed ?? {};
  const from = list?.from_project;
  const branch = session.branch ?? project?.branch;
  return (
    <>
      <PanelBar className="gap-2 py-1 pl-3">
        <h2 className="sr-only">Files</h2>
        <SearchInput
          label="Find a file in this thread’s folder"
          placeholder="Find a file in this thread’s folder"
          className="min-w-0 flex-1"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-controls={id}
        />
        {open.length > 0 && (
          <NameMenu
            name={plural(open.length, 'open file')}
            what="one of them"
            value=""
            groups={[
              {
                label: 'Open files',
                options: open.map(({ key, target }) => ({
                  value: key,
                  label: target.name,
                  detail: target.path ?? target.description,
                })),
              },
            ]}
            onShow={onShow}
          />
        )}
        <Tip label="Read again">
          <Button size="icon-md" tone="neutral" aria-label="Read again" onClick={() => setReads(reads + 1)}>
            <RefreshCw />
          </Button>
        </Tip>
      </PanelBar>
      <div
        id={id}
        ref={listed ? scroller : undefined}
        role="region"
        aria-label="Files of this thread"
        aria-busy={waits}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain pb-4"
      >
        {!query && !dir && !!session.artifacts && <Pages session={session} onOpen={onOpen} />}
        <section aria-label={searches ? 'Files found' : `Files in ${dir || top}`}>
          {searches ? (
            <Head end={list && (list.files.length < MOST ? list.files.length : `the first ${MOST}`)}>Found</Head>
          ) : dir ? (
            <div className="flex min-h-8 items-center gap-1 px-1.5 pt-2">
              <Tip label={`Up to ${parent || top}`}>
                <Button
                  size="icon-sm"
                  tone="neutral"
                  aria-label={`Up to ${parent || top}`}
                  onClick={(e) => show(parent, true, e.currentTarget)}
                >
                  <ArrowUp />
                </Button>
              </Tip>
              <h3 className="min-w-0 truncate text-ui font-semibold text-ink" title={dir}>
                {dir}/
              </h3>
            </div>
          ) : (
            <Head end={branch}>{top}</Head>
          )}
          {from && <Note className="mx-3">{projectPlace(from, 'folder')}</Note>}
          {list?.reason && (
            <Note className="mx-3">
              {list.reason.charAt(0).toUpperCase() + list.reason.slice(1)}
              {list.reason.endsWith('.') ? '' : '.'}
            </Note>
          )}
          {error && (
            <NdNote role="alert" tone="danger" className="mx-3">
              {error}
            </NdNote>
          )}
          {!listed && <Skeleton label="Reading the folder…" rows={6} className="gap-2 px-3" />}
          {!!list?.files.length && (
            <ul aria-label={searches ? 'Files found' : `Files in ${dir || 'this folder'}`} className="px-1">
              {list.files.map((file) => (
                <EntryRow key={file.path} file={file} whole={searches} onOpen={show} />
              ))}
            </ul>
          )}
          {list && !list.files.length && !list.reason && (
            <Note className="mx-3">{searches ? 'No file has this name.' : 'Nothing is listed in this folder.'}</Note>
          )}
        </section>
      </div>
    </>
  );
}
