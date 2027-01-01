// The type marks of files (lib/fileMarks.tsx) come from an icon set whose files can have an empty square around the picture.
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { FILE_MARKS } from '../../src/lib/fileMarks';

test('each shape of a mark has a colour or a line: without one it is black, on each ground', () => {
  const black = Object.entries(FILE_MARKS).flatMap(([kind, mark]) => {
    const { container } = render(<svg>{mark.draw(kind)}</svg>);
    return [...container.querySelectorAll('path, rect, circle, ellipse, polygon')]
      .filter((shape) => !shape.closest('[fill], [stroke], clipPath, mask'))
      .map((shape) => `${kind}: ${shape.outerHTML.slice(0, 60)}`);
  });
  expect(black).toEqual([]);
});
