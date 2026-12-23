import { useApi } from '../ApiContext';
import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  MessageSquarePlus,
  RotateCw,
  Undo2,
} from 'lucide-react';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { describeError, type ChangeFile, type Changes, type FileList } from '../api';
import { formatSize } from '../lib/attachments';
import { cn } from '../lib/cn';
import { PlaceContext, markPlace, type PanelPlace } from '../lib/panelTabs';
import { downloadUrl, projectPlace } from '../lib/preview';
import { usePreview, type PreviewTarget } from '../lib/previewContext';
import { useFilePreview } from '../lib/useFilePreview';
import { Lightbox } from './Attachments';
import { FileLink, FileMedia, IMAGE_FILE, Note, Spinner } from './common';
import { CodeView } from './CodeView';
import { FileIcon } from './FileIcon';
import { lensChanges, runText, type Hunk, type LensChange } from '../lib/lens';
import { fileDigest, lensFile } from '../lib/review';
import { useFileVersion } from './FileReferences';
import { isMarkdown, MarkdownFile } from './MarkdownFile';
import { PageFailure, PageFrame } from './PageFrame';
import { PublishedHead } from './PublishedHead';
import { PanelClose, PanelHeader, SidePanel, TakesFocus, useKeptScroll } from './ui/side-panel';
import { Button, buttonVariants, rowClass } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Segmented } from './ui/segmented';

/** What Changes says of the file at `path`, when this Thread changed it. */
function ownChange(workdir: string, path: string | undefined, changes: Changes | null | undefined) {
  const listed = changes?.supported ? changes.files : [];
  const changed = path
    ? lensFile(
        listed.map((f) => f.path),
        changes?.prefix ?? '',
        workdir,
        path,
      )
    : null;
  return listed.find((f) => f.path === changed);
}

/**
 * Lens: when the open file is one this Thread changed, its changes as marks on the file. The diff is read again when
 * the file's digest moves; `diff` loads with the first one, so the file viewer itself stays light.
 */
function useLens(sessionId: string, file: ChangeFile | undefined, text: string | undefined) {
  const api = useApi();
  const changed = file?.path;
  const digest = file?.digest ?? '';
  const key = changed && text !== undefined ? `${changed}\n${digest}\n${text.length}` : '';
  const [lens, setLens] = useState<{ key: string; path: string; hunks: Hunk[]; changes: LensChange[] } | null>(null);
  // Session tracking does not prove who wrote a file, so only edit-tool changes revert, and not a file the service
  // refuses to revert (as in Changes).
  const revertible = !file?.session_tracked && !file?.no_revert;
  useEffect(() => {
    // It is here already as its tab comes back to the front.
    if (!key || !changed || lens?.key === key) return;
    const controller = new AbortController();
    void Promise.all([api.changeFile(sessionId, 'task', changed, controller.signal), import('diff')]).then(
      ([diff, { parsePatch }]) => {
        const hunks = diff.patch && !diff.binary ? (parsePatch(diff.patch)[0]?.hunks ?? []) : [];
        if (!controller.signal.aborted) setLens({ key, path: changed, hunks, changes: lensChanges(hunks) });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, sessionId, changed, key, lens?.key]);
  return key && lens && lens.path === changed ? { ...lens, revertible } : null;
}

/**
 * One folder of the Thread's folder as the tree route lists it (git decides what is in it, so ignored files are
 * left out): a file opens in this preview, a folder lists in its place.
 */
function FolderList({
  sessionId,
  dir,
  onFolder,
}: Readonly<{ sessionId: string; dir: string; onFolder: (dir: string, opener: HTMLElement) => void }>) {
  const api = useApi();
  const preview = usePreview();
  const [list, setList] = useState<{ dir: string; files?: FileList; error?: string } | null>(null);
  // An image opens over the folder, which stays listed beneath it; closing it returns focus to its row.
  const [image, setImage] = useState<{ name: string; path: string; url: string; open: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.tree(sessionId, dir, controller.signal).then(
      (files) => {
        if (!controller.signal.aborted) setList({ dir, files });
      },
      (error) => {
        if (!controller.signal.aborted) setList({ dir, error: describeError(error) });
      },
    );
    return () => controller.abort();
  }, [api, sessionId, dir]);
  if (list?.dir !== dir)
    return (
      <output className="flex items-center gap-2 text-caption text-muted">
        <Spinner />
        Listing folder…
      </output>
    );
  if (list.error || !list.files) return <Note tone="error">{list.error}</Note>;
  const { files, reason, from_project: from } = list.files;
  return (
    <>
      {from && <Note>{projectPlace(from, 'folder')}</Note>}
      {reason && <Note>{reason.charAt(0).toUpperCase() + reason.slice(1)}.</Note>}
      {files.length > 0 && (
        <ul aria-label={`Files in ${dir || 'this folder'}`} className="flex flex-col">
          {files.map((f) => {
            const name = f.path.split('/').pop() || f.path;
            const folder = f.type === 'directory';
            return (
              <li key={f.path}>
                <button
                  type="button"
                  className={cn(rowClass, 'pointer-coarse:min-h-11')}
                  title={f.path}
                  onClick={(event) => {
                    if (folder) onFolder(f.path, event.currentTarget);
                    else if (IMAGE_FILE.test(f.path))
                      setImage({ name, path: f.path, url: api.viewFileUrl(sessionId, f.path), open: true });
                    else
                      preview?.(
                        {
                          url: api.viewFileUrl(sessionId, f.path),
                          name,
                          description: f.path,
                          path: f.path,
                          frameable: true,
                          from: dir,
                        },
                        event.currentTarget,
                      );
                  }}
                >
                  <span className="-my-0.5 flex min-w-0 flex-1">
                    <FileLink row path={f.path} kind={folder ? 'folder' : 'file'} />
                  </span>
                  {f.status && <span className="shrink-0 text-caption text-muted">{f.status}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!files.length && !reason && <Note>Nothing is listed in this folder.</Note>}
      {image && (
        <Lightbox
          open={image.open}
          onOpenChange={(next) => !next && setImage({ ...image, open: false })}
          onClosed={() => setImage(null)}
          title={image.name}
          description={image.path}
          src={image.url}
          alt={image.name}
          footer={
            <div className="flex flex-wrap items-center justify-end gap-2">
              {from && <p className="mr-auto text-caption text-muted">{projectPlace(from)}</p>}
              <a
                href={image.url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              >
                <ExternalLink />
                Open original
              </a>
              <a
                href={downloadUrl(image.url)}
                download={image.name}
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              >
                <Download />
                Download
              </a>
            </div>
          }
        />
      )}
    </>
  );
}

export function FilePreview({
  target: asked,
  open,
  active = true,
  sessionId,
  workdir,
  inline,
  onClose,
  onCloseImage = onClose,
  onClosed,
  changes,
  readOnly = false,
  onChanges,
  onComment,
  onReverted,
}: Readonly<{
  target: PreviewTarget;
  /** False while it leaves; `onClosed` follows, and the owner unmounts it. */
  open: boolean;
  /** Whether the Thread is the one shown, so that its files can be read. */
  active?: boolean;
  sessionId: string;
  workdir: string;
  inline: boolean;
  onClose: () => void;
  /** A file that turns out to be an image shows over the page: closing it closes no panel. */
  onCloseImage?: () => void;
  onClosed: () => void;
  /** This Thread's changed files: a file among them shows its changes (Lens). */
  changes?: Changes | null;
  readOnly?: boolean;
  /** Back to the Thread's Changes. */
  onChanges?: () => void;
  /** Comment on a line of a changed file, in Changes. */
  onComment?: (path: string, line: number) => void;
  onReverted?: () => void;
}>) {
  const api = useApi();
  const closeButton = useRef<HTMLButtonElement>(null);
  const scroller = useKeptScroll();
  // Read again when the agent changed the file, or for a page any file in its folder, and when anything else did.
  const page = !!asked.published || /\.html?$/i.test(asked.path ?? '');
  const edits = useFileVersion(asked.path, page);
  const change = ownChange(workdir, asked.path, changes);
  const digest = change ? fileDigest(change) : changes ? '' : undefined;
  const { selection, reload } = useFilePreview(sessionId, asked, active, { edits, digest });
  const { target, file, error } = selection;
  // The marks and Revert are those of the Thread's own file, not of the Project's under the same path.
  const own = file?.fromProject ? undefined : change;
  const lens = useLens(sessionId, own, file?.kind === 'text' ? file.text : undefined);
  const place = useContext(PlaceContext);
  const line = Number(/#L(\d+)(?:-L?\d+)?$/.exec(target.url ?? '')?.[1]) || undefined;
  // What the reader chose since the file was last asked for (its place is new then): the change they went to, and
  // whether they see the page or its source. Until then a cited line is what shows, and lines are the source's.
  const [chosen, setChosen] = useState<{ place: PanelPlace | null; focus?: number; view?: string }>({ place });
  const since = chosen.place === place ? chosen : { place };
  const setFocus = (focus: number) => {
    // The reader goes elsewhere in the file.
    markPlace(place, { held: false });
    setChosen({ ...since, focus });
  };
  const nearest = (all: readonly LensChange[]) => {
    const next = line ? all.findIndex((c) => c.line + Math.max(c.added, 1) > line) : 0;
    return next < 0 ? all.length - 1 : next;
  };
  const at = lens?.changes.length ? Math.min(since.focus ?? nearest(lens.changes), lens.changes.length - 1) : -1;
  const [reverting, setReverting] = useState(false);
  const [revertError, setRevertError] = useState('');
  // A revert cannot be undone, so it is confirmed; the change asked about is the one reverted.
  const confirm = useConfirm<{ path: string; hunk: string }>();
  const revert = () => {
    const asked = confirm.target;
    if (!asked) return;
    setReverting(true);
    setRevertError('');
    api
      .revertChange(sessionId, asked.path, asked.hunk)
      .then(
        () => {
          reload();
          onReverted?.();
        },
        (e: unknown) => setRevertError(`Could not revert: ${describeError(e)}`),
      )
      .finally(() => {
        setReverting(false);
        confirm.close();
      });
  };
  const dir = target.folder;
  // A folder goes up to its parent, a file opened from a folder listing back up to that listing.
  const up = dir ? dir.split('/').slice(0, -1).join('/') : dir === undefined ? target.from : undefined;
  const preview = usePreview();
  const top = workdir.split('/').filter(Boolean).pop() || workdir;
  const name = dir === undefined ? target.name : dir.split('/').pop() || top;
  const takesFocus = useContext(TakesFocus);
  useEffect(() => {
    if (!takesFocus) return;
    // Another version of a page, chosen in the panel's own menu, leaves the focus there.
    if (target.published && document.activeElement?.closest('[role="menu"], [aria-haspopup="menu"]')) return;
    closeButton.current?.focus({ preventScroll: true });
  }, [target, takesFocus]);
  // A folder lists in the place of the one before it.
  const browse = (folder: string, from: HTMLElement) =>
    preview?.({ folder, name: folder.split('/').pop() || top, description: folder }, from);
  // A page and Markdown show rendered or as their source, a page at the panel's width or a phone's.
  const view = since.view ?? (line ? 'source' : 'preview');
  const changeView = (view: string) => {
    // The other one starts at its top.
    markPlace(place, { top: 0, held: false });
    setChosen({ ...since, view });
  };
  const [viewport, setViewport] = useState('panel');
  const framed = file?.kind === 'html' && target.frameable;
  // Another line of it is no other file.
  const address = target.url?.replace(/#.*$/, '');
  const sourceKey = framed && view === 'source' && address ? `${address}#${selection.revision ?? 0}` : '';
  const [source, setSource] = useState<{
    url: string;
    key?: string;
    text?: string;
    truncated?: boolean;
    error?: string;
  } | null>(null);
  useEffect(() => {
    const url = address;
    if (!sourceKey || !url || source?.key === sourceKey) return;
    const controller = new AbortController();
    api.filePreview(url, controller.signal, undefined, true).then(
      (read) => setSource({ url, key: sourceKey, text: read.text ?? '', truncated: read.truncated }),
      (e: unknown) => {
        if (!controller.signal.aborted) setSource({ url, error: describeError(e) });
      },
    );
    return () => controller.abort();
  }, [api, sourceKey, address, source?.key]);
  const { published } = target;
  const image = !error && (target.image || file?.kind === 'image');
  const temporary = target.temporary || target.tempPath !== undefined;
  const limitation =
    "This file's contents can change. Temporary-file access expires after five minutes, or when this preview closes or goes behind another tab, including in a new browser tab. Sibling assets are unavailable.";
  const reloadable = !temporary && !image && file;
  const actions = target.url && target.original !== false && !selection.gone && (
    <>
      {reloadable && (
        <Button size="sm" variant="secondary" disabled={selection.reloading} onClick={reload}>
          <RotateCw />
          Reload
        </Button>
      )}
      <a
        href={target.url}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonVariants({ variant: 'secondary', size: 'sm' })}
      >
        <ExternalLink />
        {image ? 'Open original' : 'Open in new tab'}
      </a>
      <a
        href={downloadUrl(target.url)}
        download={target.name}
        className={buttonVariants({ variant: 'secondary', size: 'sm' })}
      >
        <Download />
        Download
      </a>
    </>
  );
  // An image over the page stays there while it is asked for, and says there that it cannot be had.
  if (asked.image || (image && target.url)) {
    return (
      <Lightbox
        open={open}
        onOpenChange={(next) => !next && onCloseImage()}
        onClosed={onClosed}
        title={target.name}
        description={target.description}
        src={error ? undefined : target.url}
        alt={target.name}
        size={target.size}
        missing={
          error ? (
            <Note tone="error">{error}</Note>
          ) : (
            <output className="flex items-center gap-2 text-caption text-muted">
              <Spinner />
              Opening file…
            </output>
          )
        }
        footer={
          <div className="flex max-w-prose flex-col gap-2">
            {temporary && <p className="text-caption text-muted">{limitation}</p>}
            {file?.fromProject && <p className="text-caption text-muted">{projectPlace(file.fromProject)}</p>}
            {actions && <div className="flex flex-wrap justify-end gap-2">{actions}</div>}
          </div>
        }
      />
    );
  }
  const markdown = file?.kind === 'text' && !!file.text && !temporary && isMarkdown(target.path);
  // Code scrolls in its own box, the rest in the panel's: the place is that of the one that scrolls.
  const boxed =
    !error && (file?.kind === 'text' ? !!file.text && (!markdown || view === 'source') : framed && view === 'source');
  // The body: the failure, the wait, the text (or that there is none), the page in its frame, or the way out.
  let body: ReactNode;
  if (dir !== undefined) body = <FolderList sessionId={sessionId} dir={dir} onFolder={browse} />;
  else if (error)
    body =
      page && target.url && !temporary ? (
        <PageFailure reason={error} onRetry={reload} />
      ) : (
        <Note tone="error">{error}</Note>
      );
  else if (!file)
    body = (
      <output className="flex items-center gap-2 text-caption text-muted">
        <Spinner />
        Opening file…
      </output>
    );
  else if (file.kind === 'text') {
    // The same code view as Go to file: line numbers, highlighting, and the cited line marked.
    const source = file.text ? (
      <div ref={scroller} className="min-h-64 flex-1 overflow-x-auto rounded-sm bg-canvas">
        <CodeView
          path={target.path ?? target.name}
          text={file.text}
          line={since.focus === undefined ? line : undefined}
          changes={lens?.changes}
          focus={at >= 0 ? at : undefined}
          onFocus={setFocus}
        />
      </div>
    ) : (
      <Note>This file is empty.</Note>
    );
    body = (
      <>
        {file.truncated && <Note>Showing the first 64 KiB. Open or download the file to read the rest.</Note>}
        {markdown ? (
          <MarkdownFile
            sessionId={sessionId}
            workdir={workdir}
            path={target.path!}
            text={file.text!}
            view={view}
            onView={changeView}
          >
            {source}
          </MarkdownFile>
        ) : (
          source
        )}
      </>
    );
  } else if (framed) {
    const read = source?.url === address ? source : null;
    let shown: ReactNode;
    if (view !== 'source') {
      // White in either theme, as a browser tab shows a page: one that sets no colours stays readable when the theme
      // changes. A published page gets the colours of the theme.
      shown = (
        <PageFrame
          key={`${target.url}#${selection.revision ?? 0}`}
          url={target.url!}
          name={temporary ? undefined : 'uam-page'}
          title={`Preview ${target.name}`}
          sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
          className={cn(
            'min-h-64 flex-1',
            published ? 'bg-canvas' : 'bg-[#fff]',
            inline && !published ? 'rounded-sm' : 'rounded-none',
            inline && viewport === 'phone' ? 'w-phone max-w-full self-center' : 'w-full',
          )}
        />
      );
    } else if (read?.error) shown = <Note tone="error">{read.error}</Note>;
    else if (!read)
      shown = (
        <output className="flex items-center gap-2 text-caption text-muted">
          <Spinner />
          Reading source…
        </output>
      );
    else
      shown = (
        <>
          {read.truncated && <Note>Showing the first 64 KiB. Open or download the file to read the rest.</Note>}
          <div ref={scroller} className="min-h-64 flex-1 overflow-x-auto rounded-sm bg-canvas">
            <CodeView path={target.path ?? target.name} text={read.text ?? ''} line={line} />
          </div>
        </>
      );
    // A published page has these in the menu of its head.
    body = published ? (
      shown
    ) : (
      <>
        <div className={cn('flex flex-wrap gap-2', !inline && 'px-3')}>
          <Segmented
            size="sm"
            aria-label="Show the page as"
            value={view}
            onValueChange={changeView}
            items={[
              { value: 'preview', label: 'Preview' },
              { value: 'source', label: 'Source' },
            ]}
          />
          {inline && view === 'preview' && (
            <Segmented
              size="sm"
              aria-label="Page width"
              value={viewport}
              onValueChange={setViewport}
              items={[
                { value: 'panel', label: 'Fit panel' },
                { value: 'phone', label: 'Phone' },
              ]}
            />
          )}
        </div>
        {shown}
      </>
    );
  } else if (target.url && (file.kind === 'pdf' || file.kind === 'audio' || file.kind === 'video')) {
    body = (
      <FileMedia
        key={`${target.url}#${selection.revision ?? 0}`}
        kind={file.kind}
        url={target.url}
        name={target.name}
      />
    );
  } else body = <Note>Not shown here. Open it in a new tab or download it.</Note>;
  return (
    <SidePanel inline={inline} open={open} onClose={onClose} onClosed={onClosed} label={`Preview ${name}`}>
      {published && target.url ? (
        <PublishedHead
          sessionId={sessionId}
          target={target}
          published={published}
          open={open}
          onReload={reload}
          source={view === 'source'}
          onSource={framed ? (on) => changeView(on ? 'source' : 'preview') : undefined}
          phone={viewport === 'phone'}
          onPhone={framed && inline && view !== 'source' ? (on) => setViewport(on ? 'phone' : 'panel') : undefined}
          closeButton={closeButton}
          onClose={onClose}
        />
      ) : (
        <PanelHeader
          before={
            <>
              {lens && onChanges && (
                <Button size="icon" className="text-muted" aria-label="Back to Changes" onClick={onChanges}>
                  <ArrowLeft />
                </Button>
              )}
              {up !== undefined && preview && (
                <Button
                  size="icon"
                  className="text-muted"
                  aria-label={`Up to ${up || top}`}
                  onClick={(event) => browse(up, event.currentTarget)}
                >
                  <ArrowUp />
                </Button>
              )}
            </>
          }
          title={
            <>
              {dir !== undefined ? (
                <FileIcon path={dir} folder />
              ) : (
                (target.path || target.badge) && <FileIcon path={target.path ?? target.name} />
              )}
              <h2 className="min-w-0 flex-1 truncate text-title text-ink" title={name}>
                {name}
                {target.badge && (
                  <span className="ml-2 inline-flex h-5 items-center rounded-full bg-activity-wash px-1.5 align-middle text-caption font-medium text-activity">
                    {target.badge}
                  </span>
                )}
              </h2>
            </>
          }
          end={<PanelClose ref={closeButton} label="Close preview" onClick={onClose} />}
        />
      )}
      {/* On a phone a page runs edge to edge, its frame the only scroller. */}
      <div
        // Its place comes back once there is something to scroll.
        ref={!boxed && (file || dir !== undefined) ? scroller : undefined}
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden',
          framed && published && view !== 'source'
            ? 'overflow-y-hidden'
            : framed && !published && !inline
              ? 'overflow-y-hidden pt-3'
              : 'overflow-y-auto p-3',
        )}
      >
        {!published && (
          <p className={cn('break-all text-caption text-muted', framed && !inline && 'px-3')}>
            {dir !== undefined ? dir || workdir : (target.description ?? target.name)}
            {file?.size !== undefined ? ` · ${formatSize(file.size)}` : ''}
          </p>
        )}
        {temporary && <Note>{limitation}</Note>}
        {file?.fromProject && <Note>{projectPlace(file.fromProject)}</Note>}
        {(target.alone || file?.fromProject) && framed && (
          <Note>Only this file is open. The page does not have the files beside it.</Note>
        )}
        {body}
      </div>
      {lens && lens.changes.length > 0 && (
        // Lens: one change at a time, with what can be done to it.
        <div className="flex shrink-0 flex-wrap items-center gap-1 px-3 pt-2 text-caption">
          <span className="mr-1 tabular-nums text-muted">
            Change {at + 1} of {lens.changes.length}
          </span>
          <Button
            size="icon-sm"
            aria-label="Previous change"
            className="text-muted"
            disabled={at <= 0}
            onClick={() => setFocus(at - 1)}
          >
            <ChevronUp />
          </Button>
          <Button
            size="icon-sm"
            aria-label="Next change"
            className="text-muted"
            disabled={at >= lens.changes.length - 1}
            onClick={() => setFocus(at + 1)}
          >
            <ChevronDown />
          </Button>
          <span className="flex-1" />
          {onComment && !readOnly && (
            <Button size="sm" variant="subtle" onClick={() => onComment(lens.path, lens.changes[at].line)}>
              <MessageSquarePlus />
              Comment
            </Button>
          )}
          {!readOnly && lens.revertible && (
            <Button
              size="sm"
              variant="subtle"
              loading={reverting}
              onClick={() => {
                const c = lens.changes[at];
                confirm.ask({ path: lens.path, hunk: runText(lens.hunks[c.hunk], c.run) });
              }}
            >
              <Undo2 />
              Revert
            </Button>
          )}
          {revertError && (
            <Note tone="error" role="alert" className="w-full">
              {revertError}
            </Note>
          )}
        </div>
      )}
      {!published && <div className="flex shrink-0 flex-wrap gap-2 p-3">{actions}</div>}
      <AlertDialog
        {...confirm.props}
        className="max-w-88"
        title="Revert this change?"
        description={
          confirm.target
            ? `This change in ${confirm.target.path} goes back to how it was before this thread made it. It cannot be undone.`
            : undefined
        }
        confirmLabel="Revert change"
        busy={reverting}
        onConfirm={revert}
      />
    </SidePanel>
  );
}
