// Which projects a badge alone does not name (components/common/status.tsx).
import { expect, test } from 'vitest';
import type { Project } from '../../src/api';
import { unclearBadges } from '../../src/components/common/status';

const project = (id: string, color: string, more: object = {}) =>
  ({ id, name: id, badge: { code: 'UA', color, icon: 'workflow', ...more } }) as unknown as Project;

test('two colors that are drawn as one need the name of the project, as the same color does', () => {
  // Green and teal, blue and violet have one color of Nodaic each.
  expect([...unclearBadges([project('a', 'green'), project('b', 'teal'), project('c', 'red')])].sort()).toEqual([
    'a',
    'b',
  ]);
  expect([...unclearBadges([project('a', 'blue'), project('b', 'violet')])].sort()).toEqual(['a', 'b']);
  expect([...unclearBadges([project('a', 'red'), project('b', 'pink')])]).toEqual([]);
});
