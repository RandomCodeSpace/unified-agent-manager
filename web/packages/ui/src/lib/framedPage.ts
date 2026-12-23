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
 * The page chooses the parameters that its own script reads, never those of the route.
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
  next.searchParams.delete('download');
  next.searchParams.delete('specs');
  if (from.searchParams.has('specs')) next.searchParams.set('specs', '1');
  return next.pathname + next.search + next.hash;
}
