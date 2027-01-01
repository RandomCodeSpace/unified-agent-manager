import type { History, OlderHistory } from '@nodaic/chat/next';

export type Direction = 'older' | 'newer';

/** One request at a time. Both ends wait while a page is on its way. */
export function useEnds({
  before,
  after,
  request,
  active,
  read,
  toStart,
}: {
  before?: string;
  after?: string;
  request?: { direction?: Direction; loading?: boolean; error?: string } | null;
  active: boolean;
  read: (direction: Direction) => void;
  toStart: () => void;
}): { older?: OlderHistory; newer?: History } {
  const end = (direction: Direction): History => {
    const error = (request?.direction ?? 'older') === direction ? request?.error : undefined;
    return {
      state: error ? 'failed' : request?.loading ? 'loading' : 'more',
      error,
      words: direction === 'older' ? 'Earlier messages' : 'Newer messages',
      onLoad: () => read(direction),
    };
  };
  return {
    older: active && before ? { ...end('older'), onStart: toStart } : undefined,
    newer: active && after ? end('newer') : undefined,
  };
}
