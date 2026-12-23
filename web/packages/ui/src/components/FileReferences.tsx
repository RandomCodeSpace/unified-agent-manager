import { useApi } from '../ApiContext';
import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { subscribeAuthLoss, type Item } from '../api';
import { FileReferences, taskFileCache } from '../lib/fileReferences';
import { useDetailVisibility } from './Details';

const Files = createContext<FileReferences | null>(null);

/** Keyed by task, workdir and history/auth lifetime at the Task boundary. */
export function FileReferencesProvider({
  sessionId,
  workdir,
  generation,
  active,
  items,
  children,
}: Readonly<{
  sessionId: string;
  workdir: string;
  generation: string;
  active: boolean;
  items: Item[];
  children: ReactNode;
}>) {
  const api = useApi();
  // A new lifecycle clears lookup state without remounting the transcript or composer.
  const owner = useMemo(
    () =>
      new FileReferences(
        workdir,
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by session/workdir/generation/active; api is stable.
        (paths, signal, search) =>
          search ? api.searchFiles(sessionId, paths, signal) : api.resolveFiles(sessionId, paths, signal),
        taskFileCache(api, sessionId, workdir),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally recreated when generation or active flips.
    [sessionId, workdir, generation, active],
  );
  useLayoutEffect(() => {
    if (!active) return;
    owner.start();
    const unsubscribe = subscribeAuthLoss(() => {
      owner.stop();
      owner.cache.clear();
    });
    window.addEventListener('focus', owner.focus);
    window.addEventListener('scroll', owner.scrolled, true);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', owner.focus);
      window.removeEventListener('scroll', owner.scrolled, true);
      owner.stop();
    };
  }, [owner, active]);
  useLayoutEffect(() => {
    if (active) owner.setItems('main', items);
  }, [owner, items, active]);
  return <Files.Provider value={owner}>{children}</Files.Provider>;
}

export function useFileHintItems(source: string, items: readonly Item[], open: boolean) {
  const owner = useContext(Files);
  useLayoutEffect(() => {
    if (open) owner?.setItems(source, items);
    else owner?.removeItems(source);
  }, [owner, source, items, open]);
  useLayoutEffect(() => () => owner?.removeItems(source), [owner, source]);
}

/** Not a candidate, a candidate that waits for its answer, and one that is no file: never a path, as paths hold no NUL. */
const INELIGIBLE = '\0';
const WAITING = '\0?';
const MISSING = '\0!';

/**
 * Whether `path` is to be looked up, whether its answer is still to come, whether it is known to name a file, the file it
 * names (itself, or the one file a bare name means), and whether that is a folder. With `asked` false it only says
 * whether an answer is to come, for a mention that is still arriving.
 */
export function useFileReference(path: string | undefined, inlineText?: string, asked = true) {
  const owner = useContext(Files);
  const lookup = path ? owner : null;
  const snapshot = useCallback(() => {
    if (!lookup || !path || (inlineText !== undefined && !lookup.eligible(inlineText, path))) return INELIGIBLE;
    if (!asked) return WAITING;
    const exists = lookup.cache.get(path);
    if (exists === undefined) return WAITING;
    return exists ? (lookup.cache.target(path) ?? path) : MISSING;
  }, [lookup, path, inlineText, asked]);
  // A mention that was answered as no file stays code while it shows, whatever a later answer says.
  const [missing, setMissing] = useState<string>();
  // Unrelated resolver answers need no render. Every render reads the store
  // (answers expire); an answer renders as a transition, since a store React must render at once
  // (useSyncExternalStore) restarts a history page's render under way.
  const state = asked && path && missing === path ? MISSING : snapshot();
  const rendered = useRef(state);
  const [, render] = useState(0);
  useEffect(() => {
    rendered.current = state;
  });
  useEffect(() => {
    if (!lookup || !asked || missing === path) return;
    const update = () => {
      const next = snapshot();
      if (next === MISSING) startTransition(() => setMissing(path));
      else if (next !== rendered.current) startTransition(() => render((n) => n + 1));
    };
    update();
    return lookup.subscribe(update);
  }, [lookup, snapshot, asked, missing, path]);
  const waiting = state === WAITING;
  const exists = state !== INELIGIBLE && !waiting && state !== MISSING;
  return {
    eligible: asked && (waiting || exists),
    waiting,
    exists,
    file: exists ? state : undefined,
    folder: exists && !!lookup?.cache.folder(path!),
    fromProject: exists && !!lookup?.cache.fromProject(path!),
  };
}

/**
 * A count that grows each time a completed tool in this Thread changes `path`: an open view of it reloads on change.
 * With `folder`, any file in `path`'s folder counts, so a page reloads when its style sheet or script changes.
 */
export function useFileVersion(path: string | null | undefined, folder = false): number {
  const owner = useContext(Files);
  const subscribe = useCallback((listener: () => void) => owner?.subscribeChanges(listener) ?? (() => {}), [owner]);
  return useSyncExternalStore(subscribe, () => {
    if (!owner || !path) return 0;
    return folder
      ? owner.folderChangeCount(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
      : owner.changeCount(path);
  });
}

/**
 * Asks for the references under the attached element when its text changes, or once it stops streaming (only then do
 * references render): a streamed delta asks for none, so no frame scans the page's layout for them.
 */
export function useFileDemand(text: string, streaming = false) {
  const owner = useContext(Files);
  const visible = useDetailVisibility();
  const attach = useCallback(
    (element: HTMLElement | null) => {
      if (element && visible) return owner?.observe(element);
    },
    [owner, visible],
  );
  useEffect(() => {
    if (visible && !streaming) owner?.demand();
  }, [owner, visible, text, streaming]);
  return attach;
}
