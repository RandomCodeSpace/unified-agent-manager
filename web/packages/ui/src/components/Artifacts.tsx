/**
 * Pages a Thread published with `uam_publish` (docs/guide/agents-and-automation.md "Published pages"): a card on the call in the
 * conversation, and the Thread's list of them beside it, with their versions. Each version is an immutable
 * snapshot the service keeps; it opens in the preview panel.
 */
import { useApi } from '../ApiContext';
import { AppWindow, ExternalLink, Trash2, X } from 'lucide-react';
import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { describeError, type Artifact } from '../api';
import { useInlineEscape } from '../lib/overlays';
import { keepPageHeight, pageHeight } from '../lib/pageHeights';
import { ArtifactsRevisionContext, ScrollerContext, usePreview, type OpenPreview } from '../lib/previewContext';
import { useArtifacts, versionFacts, versionTarget } from '../lib/useArtifacts';
import { Note, Skeleton } from './common';
import { PageCardSkeleton } from './PageCardSkeleton';
import { PageFrame } from './PageFrame';
import { PanelHeader, PanelWidthButton, SidePanel } from './ui/side-panel';
import { Button, buttonVariants } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';

/**
 * The start of a page, as a picture of it: it takes no focus and no press of its own, so the wheel and a finger scroll
 * the conversation, and a press anywhere on it opens the page. Its height is fixed before the page loads. The frame
 * exists only near the reader: it has no state to lose.
 */
function PageStart({
  callId,
  url,
  title,
  onOpen,
}: Readonly<{ callId: string; url: string; title: string; onOpen: () => void }>) {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const [known] = useState(() => pageHeight(callId) || undefined);
  const [longer, setLonger] = useState(false);
  const scroller = useContext(ScrollerContext);
  const observe = useCallback(
    (slot: HTMLDivElement | null) => {
      if (!slot || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), {
        // The margin counts only from the element that scrolls.
        root: scroller?.current,
        rootMargin: '600px 0px',
      });
      observer.observe(slot);
      return () => observer.disconnect();
    },
    [scroller],
  );
  const measured = useCallback(
    (height: number, frame: HTMLIFrameElement) => {
      keepPageHeight(callId, height);
      setLonger(height > frame.clientHeight);
    },
    [callId],
  );
  return (
    <div
      ref={observe}
      role="presentation"
      // A failure needs more room than a page of one line had.
      className="relative h-87.5 cursor-pointer overflow-hidden bg-canvas max-sm:h-70 has-[[role=alert]]:max-h-none! forced-colors:border-t"
      style={{ maxHeight: known }}
      onClick={(e) => {
        // A page that did not load has a button here.
        if (!(e.target as Element).closest('button')) onOpen();
      }}
    >
      {near && (
        <PageFrame
          still
          name="uam-inline"
          title={title}
          url={url}
          sandbox="allow-scripts"
          className="pointer-events-none block size-full"
          onHeight={measured}
        />
      )}
      {longer && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-canvas to-transparent forced-colors:hidden"
        />
      )}
    </div>
  );
}

/** The newest version of an HTML page shows its start; an older one, or another kind of file, is one row. */
export const ArtifactCard = memo(function ArtifactCard({
  sessionId,
  callId,
}: Readonly<{ sessionId: string; callId: string }>) {
  const api = useApi();
  const preview = usePreview();
  const open = useRef<HTMLButtonElement>(null);
  const { list, error } = useArtifacts(sessionId, useContext(ArtifactsRevisionContext));
  const artifact = list?.find((a) => a.versions.some((v) => v.call_id === callId));
  const version = artifact?.versions.find((v) => v.call_id === callId);
  const row = !!version && (artifact?.versions.at(-1) !== version || !/\.html?$/i.test(version.entry));
  useEffect(() => {
    if (row) keepPageHeight(callId, 0);
  }, [row, callId]);
  if (error)
    return (
      <Note tone="error" role="alert">
        Could not load this page: {error}
      </Note>
    );
  if (!list) return <PageCardSkeleton callId={callId} />;
  if (!artifact || !version) return <Note>This published version is no longer kept.</Note>;
  const url = api.artifactUrl(sessionId, artifact.id, version.version);
  return (
    <section
      aria-label={`Published: ${artifact.title}, version ${version.version}`}
      // In forced colours a ring is not drawn, and the page would cover an outline inside the card.
      className="min-w-0 max-w-full overflow-hidden rounded-md bg-raised ring-1 ring-hairline forced-colors:border"
    >
      <header className="flex h-11 min-w-0 items-center gap-2 pr-2 pl-3">
        <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <h3 className="min-w-0 truncate text-ui font-medium text-ink" title={artifact.title}>
          {artifact.title}
        </h3>
        <span className="shrink-0 text-caption text-muted tabular-nums">version {version.version}</span>
        <Button
          ref={open}
          size="sm"
          variant="secondary"
          className="ml-auto"
          aria-label={`Open ${artifact.title}, version ${version.version}`}
          onClick={(e) => preview?.(versionTarget(api, sessionId, artifact, version), e.currentTarget)}
        >
          Open
        </Button>
      </header>
      {!row && (
        <PageStart
          key={url}
          callId={callId}
          url={url}
          title={`Start of ${artifact.title}, version ${version.version}`}
          onOpen={() => open.current?.click()}
        />
      )}
    </section>
  );
});

type Doomed = { artifact: Artifact; version?: number };

/** The Thread's published pages beside the conversation, newest first, each with its versions. */
export function ArtifactsPanel({
  sessionId,
  revision,
  inline,
  open,
  onClose,
  onClosed,
  onOpen,
}: Readonly<{
  sessionId: string;
  /** The Thread's `artifacts_revision`: a publish or delete elsewhere reads the list again. */
  revision: number;
  inline: boolean;
  /** False while the panel leaves; `onClosed` follows, and the owner unmounts it. */
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onOpen: OpenPreview;
}>) {
  const api = useApi();
  const { list, setList, error } = useArtifacts(sessionId, revision);
  const [notice, setNotice] = useState('');
  // Deleting removes the snapshot for good, so it is confirmed first (DESIGN.md Confirmations).
  const confirm = useConfirm<Doomed>();

  useInlineEscape(inline && open, onClose);

  const remove = async ({ artifact, version }: Doomed) => {
    setNotice('');
    try {
      await api.deleteArtifact(sessionId, artifact.id, version);
      setList(
        (all) =>
          all?.flatMap((a) => {
            if (a.id !== artifact.id) return [a];
            const versions = version ? a.versions.filter((v) => v.version !== version) : [];
            return versions.length ? [{ ...a, versions }] : [];
          }) ?? all,
      );
    } catch (err) {
      setNotice(`Could not delete: ${describeError(err)}`);
    }
  };
  const doomed = confirm.target;

  return (
    <SidePanel id="artifacts" inline={inline} open={open} onClose={onClose} onClosed={onClosed} label="Published pages">
      <PanelHeader>
        <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <h2 className="min-w-0 flex-1 truncate text-title text-ink">Published pages</h2>
        <PanelWidthButton />
        <Button size="icon-md" aria-label="Close published pages" className="text-muted" onClick={onClose}>
          <X />
        </Button>
      </PanelHeader>
      <div
        role="region"
        aria-label="This thread's published pages"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pt-1 pb-4"
      >
        {error && (
          <Note tone="error" role="alert">
            Could not load the published pages: {error}
          </Note>
        )}
        {notice && (
          <Note tone="warn" role="status">
            {notice}
          </Note>
        )}
        {!list && !error && <Skeleton label="Loading the published pages…" rows={3} />}
        {list?.length === 0 && <Note>This thread has published no pages.</Note>}
        {list?.map((a) => (
          <section
            key={a.id}
            aria-label={a.title}
            className="flex flex-col gap-1 rounded-lg bg-raised p-3.5 shadow-raised"
          >
            <div className="flex min-w-0 items-center gap-1">
              <h3 className="min-w-0 flex-1 truncate text-ui font-medium text-ink" title={a.title}>
                {a.title}
              </h3>
              <Button
                size="icon"
                aria-label={`Delete ${a.title}`}
                className="text-muted"
                onClick={() => confirm.ask({ artifact: a })}
              >
                <Trash2 />
              </Button>
            </div>
            <p className="truncate text-meta text-muted" title={a.source}>
              {a.source}
            </p>
            <ul aria-label={`Versions of ${a.title}`} className="flex flex-col">
              {[...a.versions].reverse().map((v) => (
                <li key={v.version} className="flex min-w-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="subtle"
                    className="min-w-0 flex-1 justify-start"
                    onClick={(e) => onOpen(versionTarget(api, sessionId, a, v), e.currentTarget)}
                  >
                    <span className="tabular-nums text-ink">Version {v.version}</span>{' '}
                    <span className="min-w-0 truncate font-normal text-muted">{versionFacts(v)}</span>
                    <span className="sr-only">. Open {a.title}</span>
                  </Button>
                  <a
                    href={api.artifactUrl(sessionId, a.id, v.version)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open version ${v.version} of ${a.title} in a new tab`}
                    className={buttonVariants({ size: 'icon', className: 'text-muted' })}
                  >
                    <ExternalLink />
                  </a>
                  <Button
                    size="icon"
                    aria-label={`Delete version ${v.version} of ${a.title}`}
                    className="text-muted"
                    onClick={() => confirm.ask({ artifact: a, version: v.version })}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <AlertDialog
        {...confirm.props}
        title={
          doomed?.version && doomed.artifact.versions.length > 1
            ? `Delete version ${doomed.version}?`
            : `Delete ${doomed?.artifact.title ?? 'this page'}?`
        }
        description={
          doomed?.version && doomed.artifact.versions.length > 1
            ? 'Its snapshot is removed. The other versions stay.'
            : 'Every version is removed. The files in the thread folder stay.'
        }
        confirmLabel="Delete"
        onConfirm={() => {
          confirm.close();
          if (doomed) void remove(doomed);
        }}
      />
    </SidePanel>
  );
}
