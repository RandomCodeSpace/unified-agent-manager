// How much of a command a row of Home has room for (components/home/useListRoom.ts).
import { expect, test } from 'vitest';
import { roomOf } from '../../src/components/home/useListRoom';

test('a row has room for fewer letters where the letters of the browser are larger', () => {
  const usual = roomOf(1440, 320);
  expect(usual).toEqual({ columns: true, fits: 98 });
  expect(roomOf(1440, 320, 1.25).fits).toBeLessThan(usual.fits / 1.25);
  // The words stand below the name, and wrap, where the page is narrow for these letters.
  expect(roomOf(1000, 320).columns).toBe(true);
  expect(roomOf(1000, 320, 1.25)).toEqual({ columns: false, fits: 240 });
});
