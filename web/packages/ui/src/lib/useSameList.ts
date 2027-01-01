import { useState } from 'react';
import { sameList } from './transcript/turns';

/** `list`, or the previous one while its entries are the same: a caller that filters anew on every frame keeps caches keyed on it. */
export function useSameList<T>(list: T[]): T[] {
  const [held, setHeld] = useState(list);
  if (held === list || sameList(held, list)) return held;
  setHeld(list);
  return list;
}
