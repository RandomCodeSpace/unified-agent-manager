// Which Threads got new data for their row in a list: the list draws a row again only for that. A test mocks
// components/sidebar/items with `watched`.
import type * as Items from '../../src/components/sidebar/items';

export const made: string[] = [];

export const watched = (items: typeof Items): typeof Items => ({
  ...items,
  rowMaker: () => {
    const make = items.rowMaker();
    const last = new Map<string, unknown>();
    return (s, facts) => {
      const row = make(s, facts);
      if (last.get(s.id) !== row) made.push(s.id);
      last.set(s.id, row);
      return row;
    };
  },
});
