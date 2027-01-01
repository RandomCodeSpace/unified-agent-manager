import { useSyncExternalStore } from 'react';
import { knownDrafts, watchDrafts } from './drafts';

/** Which Threads hold a message typed and not sent; a new value when that changes for one of them. */
export const useDrafts = () => useSyncExternalStore(watchDrafts, knownDrafts);
