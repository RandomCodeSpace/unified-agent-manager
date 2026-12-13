/**
 * Pages a Thread published with `uam_publish` (docs/guide/agents-and-automation.md "Published pages"): a card on the call in the
 * conversation, and the Thread's list of them beside it, with their versions. Each version is an immutable
 * snapshot the service keeps; it opens in the file preview.
 */
import { useApi } from '../ApiContext';
import { AppWindow, ChevronDown, ChevronRight, ExternalLink, History, Trash2, X } from 'lucide-react';
import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { describeError, type ApiClient, type Artifact, type ArtifactVersion } from '../api';
import { useInlineEscape } from '../lib/overlays';
import { cn } from '../lib/cn';
import { formatSize } from '../lib/attachments';
import {
  ArtifactsContext,
  ArtifactsRevisionContext,
  usePreview,
  type OpenPreview,
  type PreviewTarget,
} from '../lib/previewContext';
import { Note, Skeleton, timeAgo } from './common';
import { Tip } from './ui/tooltip';
import { PanelHeader, SidePanel } from './ui/side-panel';
import { Button, buttonVariants } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';

/** A version's page in the file preview, framed as a page of the Thread's folder is. */
function versionTarget(api: ApiClient, sessionId: string, artifact: Artifact, v: ArtifactVersion): PreviewTarget {
  return {
    url: api.artifactUrl(sessionId, artifact.id, v.version),
    name: artifact.title,
    description: `${artifact.source}, version ${v.version}`,
    frameable: true,
  };
}

const facts = (v: ArtifactVersion) =>
  `${v.files} ${v.files === 1 ? 'file' : 'files'} · ${formatSize(v.bytes)} · ${timeAgo(v.at)}`;

// One list request per Thread and revision while it is in flight, shared by the Thread's cards and panel.
const reading = new Map<string, Promise<Artifact[]>>();
function readArtifacts(api: ApiClient, sessionId: string, revision: number): Promise<Artifact[]> {
  const key = `${sessionId}\n${revision}`;
  let list = reading.get(key);
  if (!list) {
    list = api.artifacts(sessionId);
    reading.set(key, list);
    const forget = () => {
      reading.delete(key);
    };
    list.then(forget, forget);
  }
  return list;
}

function useArtifacts(sessionId: string, revision: number) {
  const api = useApi();
  const [list, setList] = useState<Artifact[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    readArtifacts(api, sessionId, revision).then(
      (next) => {
        if (live) {
          setList(next);
          setError('');
        }
      },
      (err: unknown) => {
        if (live) setError(describeError(err));
      },
    );
    return () => {
      live = false;
    };
  }, [api, sessionId, revision]);
  return { list, setList, error };
}

// The opaque sandbox cannot share an origin with the app. Accept only the
// attached frame's own measurement and keep the height limits in UAM's CSS.
function sizeInlineFrame(frame: HTMLIFrameElement | null) {
  if (!frame) return;
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.data?.type !== 'uam:page-height') return;
    const { height } = event.data;
    if (Number.isFinite(height) && height > 0) frame.style.height = `${height}px`;
  };
  window.addEventListener('message', receive);
  return () => window.removeEventListener('message', receive);
}

/** Reserve space for the page immediately. Start scripts only near the reader, then keep
 * the frame mounted so scrolling away and back preserves local filters and form inputs. */
function InlinePage({ url, title }: Readonly<{ url: string; title: string }>) {
  const [ready, setReady] = useState(() => typeof IntersectionObserver === 'undefined');
  const observe = useCallback((slot: HTMLDivElement | null) => {
    if (!slot || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        setReady(true);
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={observe} className="border-t border-hairline empty:h-[min(48dvh,32rem)]">
      {ready && (
        <iframe
          ref={sizeInlineFrame}
          name="uam-inline"
          title={title}
          src={url}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="block h-[48dvh] max-h-[min(48dvh,32rem)] min-h-10 w-full"
        />
      )}
    </div>
  );
}

/** HTML starts expanded. A collapse unloads just that version. */
export const ArtifactCard = memo(function ArtifactCard({
  sessionId,
  callId,
}: Readonly<{ sessionId: string; callId: string }>) {
  const api = useApi();
  const preview = usePreview();
  const actions = useContext(ArtifactsContext);
  const card = useRef<HTMLElement>(null);
  const [collapsedUrl, setCollapsedUrl] = useState('');
  const { list, error } = useArtifacts(sessionId, useContext(ArtifactsRevisionContext));
  if (error)
    return (
      <Note tone="error" role="alert">
        Could not load this page: {error}
      </Note>
    );
  if (!list) return <Skeleton label="Loading the page…" rows={2} className="rounded-lg bg-raised p-4 shadow-raised" />;
  const artifact = list.find((a) => a.versions.some((v) => v.call_id === callId));
  const version = artifact?.versions.find((v) => v.call_id === callId);
  if (!artifact || !version) return <Note>This published version is no longer kept.</Note>;
  const latest = artifact.versions.at(-1)!;
  const url = api.artifactUrl(sessionId, artifact.id, version.version);
  const html = /\.html?$/i.test(version.entry);
  const expanded = html && collapsedUrl !== url;
  const versionLabel = `Version ${version.version}${latest !== version ? ` of ${latest.version}` : ''}`;
  const toggle = expanded ? 'Hide inline' : 'Show inline';
  return (
    <section
      ref={card}
      aria-label={`Published: ${artifact.title}`}
      className={cn(
        'min-w-0 max-w-full overflow-hidden rounded-sm bg-raised ring-1 ring-hairline',
        !expanded && 'w-fit',
      )}
    >
      <header className="flex min-w-0 items-center gap-1 px-2 py-1.5">
        {html && (
          <Tip label={toggle}>
            <Button
              size="icon"
              aria-label={toggle}
              aria-expanded={expanded}
              onClick={() => {
                // Measure the new card before the transcript's resize observer follows the bottom.
                flushSync(() => setCollapsedUrl(expanded ? url : ''));
                if (card.current) actions?.onToggle(card.current, !expanded);
              }}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
            </Button>
          </Tip>
        )}
        <h3 className="min-w-0 flex-1">
          <Tip label={`Open ${artifact.title} · ${facts(version)}`}>
            <Button
              size="sm"
              className="max-w-full px-1 text-ink"
              aria-label={`Open ${artifact.title}`}
              onClick={(e) => preview?.(versionTarget(api, sessionId, artifact, version), e.currentTarget)}
            >
              <span className="truncate">{artifact.title}</span>
              <ExternalLink aria-hidden="true" className="text-muted" />
            </Button>
          </Tip>
        </h3>
        {actions && (
          <Tip label={`Version history · ${versionLabel}`}>
            <Button
              size="icon"
              aria-label={`Version history, ${versionLabel}`}
              onClick={actions.openList}
              className="text-muted pointer-coarse:after:right-0"
            >
              <History aria-hidden="true" />
            </Button>
          </Tip>
        )}
        <span title={versionLabel} className="mr-1 shrink-0 text-caption text-muted tabular-nums">
          v{version.version}
        </span>
      </header>
      {expanded && (
        <InlinePage key={url} title={`Inline preview of ${artifact.title}, version ${version.version}`} url={url} />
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
    <SidePanel
      id="artifacts"
      inline={inline}
      open={open}
      onClose={onClose}
      onClosed={onClosed}
      label="Published pages"
      defaultWidth={380}
    >
      <PanelHeader>
        <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <h2 className="min-w-0 flex-1 truncate text-title text-ink">Published pages</h2>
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
                    aria-label={`Open version ${v.version} of ${a.title}`}
                    onClick={(e) => onOpen(versionTarget(api, sessionId, a, v), e.currentTarget)}
                  >
                    <span className="tabular-nums text-ink">Version {v.version}</span>
                    <span className="min-w-0 truncate font-normal text-muted">{facts(v)}</span>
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
