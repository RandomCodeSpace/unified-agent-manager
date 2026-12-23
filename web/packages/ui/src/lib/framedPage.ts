// What a page in its sandboxed frame tells the app (internal/web/page_script.js), and what the app makes of it.
// The page is as trusted as its author, so each value is checked here.

/** The folder of a page's address: the Thread's own, or one version of a published page. */
const FOLDER = /^\/api\/sessions\/[^/]+\/(?:files\/view|artifacts\/[^/]+\/v\/\d+)\//;

/** Whether a part of the path has a name that the service keeps out of pages (skippedName in internal/web/artifacts.go). */
function isPrivate(path: string) {
  return path.split(/[/\\]/).some((name) => /^(?:\.git$|node_modules$|\.env)/i.test(name));
}

/**
 * The address of a file that the page at `url` links to, or null when the link does not stay in the page's folder or
 * names a private file.
 * The page chooses the parameters that its own script reads, never those of the route: a file of another Project stays
 * in that Project, and the service opens it alone.
 */
export function linkedPage(url: string, link: { path?: unknown; search?: unknown; hash?: unknown }): string | null {
  const from = new URL(url, location.origin);
  const folder = FOLDER.exec(from.pathname)?.[0];
  const { path, search, hash } = link;
  if (!folder || typeof path !== 'string' || typeof search !== 'string' || typeof hash !== 'string') return null;
  const next = new URL(folder + path + search + hash, location.origin);
  if (next.origin !== location.origin || !next.pathname.startsWith(folder)) return null;
  try {
    if (isPrivate(decodeURIComponent(next.pathname.slice(folder.length)))) return null;
  } catch {
    return null; // No path that the service can read.
  }
  // The route of a published page reads only the first of these.
  for (const name of folder.includes('/files/view/') ? ['download', 'specs', 'project'] : ['download']) {
    const own = from.searchParams.get(name);
    if (own === null) next.searchParams.delete(name);
    else next.searchParams.set(name, own);
  }
  return next.pathname + next.search + next.hash;
}

/** The time a page has to say that it rests. */
const REST_MS = 3000;

/**
 * Tells the page in `frame` to rest: its timers, movements and sounds stop where they are. `unable` follows when it
 * does not answer, as a picture or a page that hangs. The function it returns wakes the page.
 */
export function restPage(frame: HTMLIFrameElement, unable: () => void): () => void {
  const tell = (rest: boolean) => frame.contentWindow?.postMessage({ type: 'uam:page-rest', rest }, '*');
  const receive = (event: MessageEvent) => {
    if (event.source === frame.contentWindow && event.data?.type === 'uam:page-rests') end();
  };
  const end = () => {
    window.clearTimeout(timer);
    window.removeEventListener('message', receive);
  };
  const timer = window.setTimeout(() => {
    end();
    unable();
  }, REST_MS);
  window.addEventListener('message', receive);
  tell(true);
  return () => {
    end();
    tell(false);
  };
}
