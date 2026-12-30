// When the messages at the top of the page come, and come again (components/Toasts.tsx).
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ApiClient, SessionSummary } from '../../src/api';
import { Toasts } from '../../src/components/Toasts';
import type { PutAway } from '../../src/lib/undo';
import { pass, stopClock } from './clock';

beforeEach(stopClock);

const away: PutAway = {
  api: {} as ApiClient,
  kind: 'settle',
  was: { id: 'a', name: 'Bump pins' } as SessionSummary,
};
const nothing = {
  area: { current: null },
  putAway: null,
  busy: false,
  onUndo: () => {},
  titles: [],
  onTitlesTold: () => {},
  refreshing: false,
  covered: false,
};
const message = (name: string) => screen.queryByRole('dialog', { name });
const shown = async (name: string) => waitFor(() => expect(message(name)).not.toBeNull());
const gone = async (name: string) => waitFor(() => expect(message(name)).toBeNull());

describe('Undo', () => {
  test('its time is over: other work on the thread does not bring it back', async () => {
    const { rerender } = render(<Toasts {...nothing} putAway={away} />);
    await shown('Settled');
    await pass(6000);
    await gone('Settled');
    rerender(<Toasts {...nothing} putAway={away} busy />);
    rerender(<Toasts {...nothing} putAway={away} />);
    await pass(300);
    expect(message('Settled')).toBeNull();
  });

  test('it stays while other work runs on the thread, and comes again when it failed', async () => {
    const onUndo = vi.fn();
    const { rerender } = render(<Toasts {...nothing} putAway={away} onUndo={onUndo} />);
    await shown('Settled');
    rerender(<Toasts {...nothing} putAway={away} onUndo={onUndo} busy />);
    rerender(<Toasts {...nothing} putAway={away} onUndo={onUndo} />);
    expect(message('Settled')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledExactlyOnceWith(away);
    rerender(<Toasts {...nothing} putAway={away} onUndo={onUndo} busy />);
    await gone('Settled');
    rerender(<Toasts {...nothing} putAway={away} onUndo={onUndo} />);
    await shown('Settled');
  });

  test('it goes when the thread is back', async () => {
    const { rerender } = render(<Toasts {...nothing} putAway={away} />);
    await shown('Settled');
    rerender(<Toasts {...nothing} />);
    await gone('Settled');
  });
});

test('each title is told once, and given back', async () => {
  const titles = [{ id: 'a', kept: false, title: 'Bump pins' }];
  const onTitlesTold = vi.fn();
  render(<Toasts {...nothing} titles={titles} onTitlesTold={onTitlesTold} />);
  await shown('Title updated');
  expect(onTitlesTold).toHaveBeenCalledExactlyOnceWith(titles);
});
