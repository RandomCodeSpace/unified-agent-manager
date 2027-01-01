import { useApi } from '../ApiContext';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  MessageSquarePlus,
  RotateCw,
  Undo2,
} from 'lucide-react';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { ButtonLink, Dialog, DiffCount, Lightbox, Menu, Tag, Text, useBackButton } from '@nodaic/ui';
import { describeError, readOnly, type ChangeFile, type Changes, type FileDiff, type SessionSummary } from '../api';
import { formatSize } from '../lib/attachments';
import { useCopied } from '../lib/clipboard';
import { cn } from '../lib/cn';
import { PlaceContext, markPlace, type FileTarget, type PanelPlace } from '../lib/threadPanel';
import { plural } from '../lib/plural';
import { downloadUrl, projectPlace } from '../lib/preview';
import { useFilePreview } from '../lib/useFilePreview';
import { FileMedia, Note, Spinner } from './common';
import { CodeView } from './CodeView';
import { lensChanges, runHunk, type LensChange } from '../lib/lens';
import { fileDigest, lensFile } from '../lib/review';
import { useFileVersion } from './FileReferences';
import { isMarkdown, MarkdownFile } from './MarkdownFile';
import { PageFailure, PageFrame } from './PageFrame';
import { PublishedBar } from './PublishedBar';
import { ActionItems, type ActionItem } from './ui/actions';
import { PanelBar, PanelLine, useKeptScroll } from './ui/side-panel';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { Tip } from './ui/tooltip';
import { NameMenu, type NameGroup } from './panel/NameMenu';
import { RevertDialog, useReverts, type Part } from './changes/useReverts';
import type { DiffHunk } from './changes/patch';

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
  const [lens, setLens] = useState<{
    key: string;
    path: string;
    diff: FileDiff;
    hunks: DiffHunk[];
    changes: LensChange[];
  } | null>(null);
  useEffect(() => {
    // It is here already as it comes to the front again.
    if (!key || !changed || lens?.key === key) return;
    const controller = new AbortController();
    void Promise.all([api.changeFile(sessionId, 'task', changed, controller.signal), import('diff')]).then(
      ([diff, { parsePatch }]) => {
        const hunks = diff.patch && !diff.binary ? (parsePatch(diff.patch)[0]?.hunks ?? []) : [];
        if (!controller.signal.aborted) setLens({ key, path: changed, diff, hunks, changes: lensChanges(hunks) });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, sessionId, changed, key, lens?.key]);
  return key && lens && lens.path === changed ? lens : null;
}

/** The other files that are open, by their names, for the menu of the name at the top. */
export interface OpenNames {
  /** The key of this one. */
  value: string;
  groups: readonly NameGroup[];
  onShow: (key: string) => void;
}

/** One open file: its name with the others that are open, what can be done with it, and what is in it. */
export function FilePreview({
  target: asked,
  open,
  active = true,
  session,
  inline,
  names,
  onBack,
  onClose,
  onClosed,
  finalFocus,
  changes,
  onComment,
  onReverted,
}: Readonly<{
  target: FileTarget;
  /** Whether it is in front. */
  open: boolean;
  /** Whether the Thread is the one shown, so that its files can be read. */
  active?: boolean;
  session: SessionSummary;
  inline: boolean;
  /** Absent for an image over the page. */
  names?: OpenNames;
  /** To Changes, or to the list of the files. */
  onBack?: () => void;
  /** Takes it away: its page was deleted, or it is an image, which shows over the page. */
  onClose: () => void;
  /** An image over the page is out of view. */
  onClosed?: () => void;
  finalFocus?: () => HTMLElement | null;
  /** This Thread's changed files: a file among them shows its changes (Lens). */
  changes?: Changes | null;
  /** Comment on a line of a changed file, in Changes. */
  onComment?: (path: string, line: number) => void;
  onReverted?: () => void;
}>) {
  const api = useApi();
  const { id: sessionId, workdir } = session;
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
  const text = file?.kind === 'text' ? file.text : undefined;
  const lens = useLens(sessionId, own, text);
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
  const reverts = useReverts(
    session,
    () => {
      reload();
      onReverted?.();
    },
    own ? [own] : [],
  );
  /** The change in view as a part of the diff, for Revert. */
  const part = (): Part => {
    const { hunk, run } = lens!.changes[at];
    return { file: lens!.diff, hunk: runHunk(lens!.hunks[hunk], run) };
  };
  // With its last change the file leaves the list of changes, and what brings it back must not go with it.
  const revertedPath =
    asked.path && !file?.fromProject
      ? lensFile(
          reverts.reverted.map((r) => r.path),
          changes?.prefix ?? '',
          workdir,
          asked.path,
        )
      : null;
  const taken = reverts.reverted.filter((r) => r.path === revertedPath);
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
  const [, copy] = useCopied();
  const { published } = target;
  const image = !error && (target.image || file?.kind === 'image');
  const temporary = target.temporary || target.tempPath !== undefined;
  const limitation =
    "This file's contents can change. Temporary-file access expires after five minutes, or when this preview closes or goes behind something else, including in a new browser tab. Sibling assets are unavailable.";
  const reloadable = !temporary && !image && !!file;
  const linked = target.url && target.original !== false && !selection.gone ? target.url : undefined;
  const src = target.url;
  const picture = asked.image || (image && !!src);
  const notice = temporary || !!file?.fromProject || !!error || !src;
  // Back closes a picture with an access notice also on a computer with a mouse.
  useBackButton(!!picture && open && notice, onClose);
  if (picture) {
    const viewer = {
      open,
      onOpenChange: (next: boolean) => {
        if (!next) onClose();
      },
      onClosed,
      finalFocus,
    };
    // Keep the full access notice in view. The viewer has room only for a short size beside the name.
    if (notice) {
      return (
        <Dialog
          {...viewer}
          closeOnBack={false}
          title={target.name}
          description={target.description}
          size="content"
          actions={
            linked &&
            !error && (
              <>
                <ButtonLink href={linked} target="_blank" rel="noopener noreferrer" variant="secondary" size="small">
                  <ExternalLink />
                  Open original
                </ButtonLink>
                <ButtonLink href={downloadUrl(linked)} download={target.name} variant="secondary" size="small">
                  <Download />
                  Download
                </ButtonLink>
              </>
            )
          }
        >
          {temporary && <Note>{limitation}</Note>}
          {file?.fromProject && <Note>{projectPlace(file.fromProject)}</Note>}
          {error ? (
            <Note tone="error">{error}</Note>
          ) : target.url ? (
            <img src={target.url} alt={target.name} />
          ) : (
            <output>
              <Spinner /> Opening file…
            </output>
          )}
        </Dialog>
      );
    }
    return (
      <Lightbox
        {...viewer}
        hidden
        label={target.name}
        images={[
          {
            src,
            alt: target.name,
            fileName: target.name,
            facts: file?.size ? formatSize(file.size) : undefined,
            original: linked,
            download: linked && downloadUrl(linked),
          },
        ]}
      />
    );
  }
  const markdown = file?.kind === 'text' && !!file.text && !temporary && isMarkdown(target.path);
  // Code scrolls in its own box, the rest in the panel's: the place is that of the one that scrolls.
  const boxed =
    !error && (file?.kind === 'text' ? !!file.text && (!markdown || view === 'source') : framed && view === 'source');
  // The body: the failure, the wait, the text (or that there is none), the page in its frame, or the way out.
  let body: ReactNode;
  if (error)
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
      <CodeView
        variant="sheet"
        path={target.path ?? target.name}
        text={file.text}
        line={since.focus === undefined ? line : undefined}
        changes={lens?.changes}
        focus={at >= 0 ? at : undefined}
        onFocus={setFocus}
      />
    ) : (
      <Note>This file is empty.</Note>
    );
    body = (
      <>
        {file.truncated && <Note>Showing the first 64 KiB. Open or download the file to read the rest.</Note>}
        {markdown && view !== 'source' ? (
          <MarkdownFile sessionId={sessionId} workdir={workdir} path={target.path!} text={file.text!} />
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
          <CodeView variant="sheet" path={target.path ?? target.name} text={read.text ?? ''} line={line} />
        </>
      );
    body = shown;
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
  const pages = !published && (framed || markdown);
  const items: ActionItem[] = [];
  if (reloadable)
    items.push({
      key: 'reload',
      label: 'Read again',
      icon: <RotateCw />,
      disabled: selection.reloading,
      onSelect: reload,
    });
  if (target.path) items.push({ key: 'copy', label: 'Copy path', icon: <Copy />, onSelect: () => copy(target.path!) });
  if (framed && !published && inline && view !== 'source')
    items.push({
      key: 'phone',
      label: viewport === 'phone' ? 'Fit the panel' : 'Show at the width of a phone',
      onSelect: () => setViewport(viewport === 'phone' ? 'panel' : 'phone'),
    });
  if (linked)
    items.push(
      { key: 'tab', label: 'Open in new tab', icon: <ExternalLink />, href: linked, separator: true },
      { key: 'download', label: 'Download', icon: <Download />, href: downloadUrl(linked), download: target.name },
    );
  const folder = target.path?.includes('/') ? target.path.slice(0, target.path.lastIndexOf('/') + 1) : undefined;
  const facts = [
    text !== undefined && !file?.truncated && plural(text ? text.replace(/\n$/, '').split('\n').length : 0, 'line'),
    file?.size !== undefined && formatSize(file.size),
  ].filter(Boolean);
  const back = onBack && (
    <Tip label={asked.fromChanges ? 'Back to Changes' : 'All files'}>
      <Button
        size="icon-md"
        tone="neutral"
        aria-label={asked.fromChanges ? 'Back to Changes' : 'All files'}
        onClick={onBack}
      >
        <ArrowLeft />
      </Button>
    </Tip>
  );
  const editable = !readOnly(session);
  return (
    <>
      {published && target.url ? (
        <PublishedBar
          sessionId={sessionId}
          target={target}
          published={published}
          open={open}
          back={back}
          names={names}
          onReload={reload}
          source={view === 'source'}
          onSource={framed ? (on) => changeView(on ? 'source' : 'preview') : undefined}
          phone={viewport === 'phone'}
          onPhone={framed && inline && view !== 'source' ? (on) => setViewport(on ? 'phone' : 'panel') : undefined}
          onClose={onClose}
        />
      ) : (
        <PanelBar className="@container/file">
          {back}
          <NameMenu
            name={target.name}
            detail={folder ?? (target.description === target.name ? undefined : target.description)}
            title={target.path ?? target.description}
            what="another file"
            value={names?.value ?? ''}
            groups={names?.groups ?? []}
            onShow={(key) => names?.onShow(key)}
          />
          {target.badge && <Tag tone="info">{target.badge}</Tag>}
          <Text as="span" size="s" tone="neutral" className="min-w-0 flex-1 truncate @max-[480px]/file:sr-only">
            {facts.join(', ')}
          </Text>
          {pages && (
            <Segmented
              aria-label={framed ? 'Show the page as' : 'Show the file as'}
              value={view}
              onValueChange={changeView}
              items={[
                { value: 'preview', label: 'Preview' },
                { value: 'source', label: 'Source' },
              ]}
            />
          )}
          {lens && lens.changes.length > 0 && (!markdown || view === 'source') && (
            <>
              <Text as="span" size="s" tone="neutral" className="shrink-0 tabular-nums">
                <span className="sr-only">Change </span>
                {at + 1} of {lens.changes.length}
              </Text>
              <Tip label="Previous change">
                <Button
                  size="icon-md"
                  aria-label="Previous change"
                  tone="neutral"
                  disabled={at <= 0}
                  onClick={() => setFocus(at - 1)}
                >
                  <ChevronUp />
                </Button>
              </Tip>
              <Tip label="Next change">
                <Button
                  size="icon-md"
                  aria-label="Next change"
                  tone="neutral"
                  disabled={at >= lens.changes.length - 1}
                  onClick={() => setFocus(at + 1)}
                >
                  <ChevronDown />
                </Button>
              </Tip>
              {onComment && editable && (
                <Tip label="Comment on this change">
                  <Button
                    size="icon-md"
                    aria-label="Comment"
                    tone="neutral"
                    onClick={() => onComment(lens.path, lens.changes[at].line)}
                  >
                    <MessageSquarePlus />
                  </Button>
                </Tip>
              )}
              {own && reverts.revertible(own) && (
                <Tip label="Revert this change">
                  <Button
                    size="icon-md"
                    aria-label="Revert"
                    tone="neutral"
                    loading={reverts.running?.part?.file === lens.diff}
                    onClick={() => reverts.revert(own, part())}
                  >
                    <Undo2 />
                  </Button>
                </Tip>
              )}
            </>
          )}
          {items.length > 0 && (
            <Menu
              align="end"
              trigger={
                <Button size="icon-md" tone="neutral" aria-label="File actions">
                  <Ellipsis />
                </Button>
              }
            >
              <ActionItems items={items} />
            </Menu>
          )}
        </PanelBar>
      )}
      {taken.map((r) => (
        <PanelLine key={r.id}>
          <Undo2 aria-hidden="true" className="size-4" />
          You reverted this part <DiffCount added={r.added} removed={r.removed} />
          <Button size="sm" variant="subtle" flush onClick={() => void reverts.undo(r)}>
            Undo
          </Button>
        </PanelLine>
      ))}
      {reverts.error && (
        <Note tone="error" role="alert" className="mx-3 mb-2 shrink-0">
          {reverts.error}
        </Note>
      )}
      {/* On a phone a page runs edge to edge, its frame the only scroller. */}
      <div
        // Its place comes back once there is something to scroll.
        ref={!boxed && file ? scroller : undefined}
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden border-t border-hairline bg-canvas',
          framed && view !== 'source' ? 'overflow-y-hidden' : 'overflow-y-auto',
          !boxed && !(framed && view !== 'source') && 'p-3',
        )}
      >
        {(temporary || file?.fromProject || ((target.alone || file?.fromProject) && framed)) && (
          <div className={cn('flex flex-col gap-2', (boxed || framed) && 'px-3 pt-2')}>
            {temporary && <Note>{limitation}</Note>}
            {file?.fromProject && <Note>{projectPlace(file.fromProject)}</Note>}
            {(target.alone || file?.fromProject) && framed && (
              <Note>Only this file is open. The page does not have the files beside it.</Note>
            )}
          </div>
        )}
        {body}
      </div>
      <RevertDialog confirm={reverts.confirm} send={reverts.send} />
    </>
  );
}
