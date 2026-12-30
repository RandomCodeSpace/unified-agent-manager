// The one listener for each media query (common/primitives.tsx): all parts that read it follow it, and it goes with the last.
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useMedia } from '../../src/components/common';

afterEach(() => vi.restoreAllMocks());

test('parts that read the same query share one listener, and it goes with the last of them', () => {
  const list = Object.assign(new EventTarget(), { matches: false });
  const listen = vi.spyOn(list, 'addEventListener');
  const stop = vi.spyOn(list, 'removeEventListener');
  vi.spyOn(window, 'matchMedia').mockReturnValue(list as unknown as MediaQueryList);
  const parts = [0, 1, 2].map(() => renderHook(() => useMedia('(hover: none)')));
  expect(listen).toHaveBeenCalledTimes(1);
  act(() => {
    list.matches = true;
    list.dispatchEvent(new Event('change'));
  });
  expect(parts.map((part) => part.result.current)).toEqual([true, true, true]);
  parts[0].unmount();
  parts[1].unmount();
  expect(stop).not.toHaveBeenCalled();
  parts[2].unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});
