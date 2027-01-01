import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError } from '../api';
import { linkedPage, restPage } from '../lib/framedPage';
import { currentLook, currentScheme, usePalette } from '../lib/theme';
import { Button } from './ui/button';

/** A page that did not load, in one sentence, with the way to try again. */
export function PageFailure({ reason, onRetry }: Readonly<{ reason: string; onRetry: () => void }>) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui text-muted">
      <span className="min-w-0 [overflow-wrap:anywhere]">Could not load this page{reason ? `: ${reason}` : '.'}</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </p>
  );
}

/** The time a page's own message may come after the frame's load event: they take different ways. */
const MESSAGE_MS = 1000;
/** The time a page may take to begin: the script that answers stands at its start. */
const START_MS = 15_000;

/** Tells a page the theme and the look on the screen, which its own media query does not know. */
const tellTheme = (frame: HTMLIFrameElement | null) =>
  frame?.contentWindow?.postMessage({ type: 'uam:scheme', scheme: currentScheme(), look: currentLook() }, '*');

/** Whether a message can come from a press in the frame, and not from a script that opens one file after another. */
const pressed = (frame: HTMLIFrameElement) =>
  document.activeElement === frame && navigator.userActivation?.isActive !== false;

/**
 * A page of the Thread in its sandboxed frame. The sandbox gives the page an origin of its own, so the app cannot look
 * into it; the page's messages say that it runs, how high it is and which page of its folder a link opens. A page that
 * loads and does not answer is asked for once more, and what is wrong with it, or that it does not begin, stands in the
 * frame's place. Behind another tab of the panel (a hidden Activity) the page rests.
 */
export function PageFrame({
  url,
  name,
  title,
  sandbox,
  className,
  still = false,
  onHeight,
}: Readonly<{
  url: string;
  /** Tells the page how it is shown; without a name it says nothing, as a temporary file does. */
  name?: 'uam-inline' | 'uam-page';
  title: string;
  sandbox: string;
  className?: string;
  /** A picture of the page: no focus, no press, no scrolling and no links in it. */
  still?: boolean;
  onHeight?: (height: number, frame: HTMLIFrameElement) => void;
}>) {
  const api = useApi();
  const [address, setAddress] = useState(url);
  const [failure, setFailure] = useState<string | null>(null);
  const palette = usePalette();
  const page = useRef<HTMLIFrameElement>(null);
  /** The address of the page in the frame. */
  const shown = useRef(url);
  // True from the app's own request until the page answers: what the page itself opens later is not watched.
  const waiting = useRef(true);
  useEffect(() => tellTheme(page.current), [palette]);
  // A page that cannot rest, or had not begun, is out of the document until its tab comes back, and loads again then.
  const [out, setOut] = useState(false);
  const wake = useRef(() => {});
  useEffect(() => {
    wake.current();
    return () => {
      const frame = page.current;
      if (!frame?.isConnected) return;
      const leave = () => {
        setAddress(shown.current);
        setOut(true);
        wake.current = () => setOut(false);
      };
      if (!name || waiting.current) leave();
      else wake.current = restPage(frame, leave);
    };
  }, [name]);
  const attach = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (!frame) return;
      // It is the same one, with its page, as its tab comes back.
      if (page.current !== frame) {
        page.current = frame;
        shown.current = address;
        waiting.current = true;
      }
      if (!name) return;
      const check = new AbortController();
      let timer = 0;
      let limit = 0;
      const settle = (reason?: string) => {
        if (!waiting.current || check.signal.aborted) return;
        waiting.current = false;
        window.clearTimeout(limit);
        if (reason === undefined) return;
        setAddress(shown.current);
        setFailure(reason);
      };
      const wait = () => {
        waiting.current = true;
        // The check of the page before must not judge this one, which has not loaded yet.
        window.clearTimeout(timer);
        window.clearTimeout(limit);
        limit = window.setTimeout(() => settle(`It did not start within ${START_MS / 1000} seconds.`), START_MS);
      };
      if (waiting.current) wait();
      const receive = (event: MessageEvent) => {
        // The sandbox gives each page of the frame this origin.
        if (event.source !== frame.contentWindow || event.origin !== 'null') return;
        const { type, height, ...link } = (event.data ?? {}) as Record<string, unknown>;
        if (type === 'uam:page-ready') {
          settle();
          tellTheme(frame);
        } else if (type === 'uam:page-height' && typeof height === 'number' && Number.isFinite(height) && height > 0)
          onHeight?.(height, frame);
        else if (type === 'uam:page-link' && !still && pressed(frame)) {
          const next = linkedPage(url, link);
          if (!next) return;
          shown.current = next;
          wait();
          // Not through state: a page that the reader left with Back opens again from the same link.
          frame.src = next;
        }
      };
      const loaded = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (!waiting.current) return;
          // A picture or a text file of the folder has no script that answers; a page has.
          api.filePreview(shown.current, check.signal).then(
            (file) => settle(file.kind === 'html' ? '' : undefined),
            (error: unknown) => settle(describeError(error)),
          );
        }, MESSAGE_MS);
      };
      window.addEventListener('message', receive);
      frame.addEventListener('load', loaded);
      return () => {
        window.removeEventListener('message', receive);
        frame.removeEventListener('load', loaded);
        window.clearTimeout(timer);
        window.clearTimeout(limit);
        check.abort();
      };
    },
    [api, url, name, address, still, onHeight],
  );
  if (failure !== null)
    return (
      <div className="p-3">
        <PageFailure reason={failure} onRetry={() => setFailure(null)} />
      </div>
    );
  if (out) return null;
  return (
    <iframe
      ref={attach}
      // With the theme and the look, so the first picture of the page has them.
      name={name && `${name} ${palette}`}
      title={title}
      src={address}
      sandbox={sandbox}
      referrerPolicy="no-referrer"
      inert={still}
      aria-hidden={still || undefined}
      tabIndex={still ? -1 : undefined}
      scrolling={still ? 'no' : undefined}
      className={className}
    />
  );
}
