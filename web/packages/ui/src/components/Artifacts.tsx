/**
 * Pages a Thread published with `uam_publish` (docs/guide/agents-and-automation.md "Published pages"): a card on the call in the
 * conversation. Each version is an immutable snapshot the service keeps; it opens in the tab Files of the panel, which
 * lists them all (panel/FileIndex.tsx).
 */
import { Card } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { AppWindow } from 'lucide-react';
import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { keepPageHeight, pageHeight } from '../lib/pageHeights';
import { ArtifactsRevisionContext, ScrollerContext, usePreview } from '../lib/previewContext';
import { useArtifacts, versionTarget } from '../lib/useArtifacts';
import { Note } from './common';
import { PageCardSkeleton } from './PageCardSkeleton';
import { PageFrame } from './PageFrame';
import { Button } from './ui/button';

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
    <section aria-label={`Published: ${artifact.title}, version ${version.version}`} className="min-w-0 max-w-full">
      <Card padding="none">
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
      </Card>
    </section>
  );
});
