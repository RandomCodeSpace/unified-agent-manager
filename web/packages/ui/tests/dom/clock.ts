// A clock that stands still, for what depends on time. It moves where a test says so (`pass`), and while a test waits
// for something: Testing Library then moves it itself, 50 ms at each look, as it does under Jest, whose name it asks for.
import { act } from '@testing-library/react';
import { onTestFinished, vi } from 'vitest';
// The app loads this on need, which takes time of its own; read here once, it is there within a tick.
import '../../src/components/behindHome';

/** Call before renderApp. */
export function stopClock() {
  vi.useFakeTimers();
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

export const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
