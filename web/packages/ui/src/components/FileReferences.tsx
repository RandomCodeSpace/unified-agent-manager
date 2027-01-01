import { useApi } from '../ApiContext';
import { createContext, useCallback, useContext, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { subscribeAuthLoss, type Item } from '../api';
import { filesOfTask, type FileReferences } from '../lib/fileReferences';

const Files = createContext<FileReferences | null>(null);
/** The lookup of the Thread's files, for the rules of its texts (components/common/rules.tsx). */
export const useTaskFiles = () => useContext(Files);

/** The files of a Thread's folder. A new `generation` of its history, or the page in front again, asks again. */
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
  const owner = filesOfTask(api, sessionId, workdir, (paths, signal, search) =>
    search ? api.searchFiles(sessionId, paths, signal) : api.resolveFiles(sessionId, paths, signal),
  );
  useLayoutEffect(() => {
    if (!active) return;
    owner.start();
    const unsubscribe = subscribeAuthLoss(() => {
      owner.stop();
      owner.cache.clear();
    });
    window.addEventListener('focus', owner.focus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', owner.focus);
      owner.stop();
    };
  }, [owner, generation, active]);
  useLayoutEffect(() => {
    if (active) owner.setItems('main', items);
  }, [owner, generation, items, active]);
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
