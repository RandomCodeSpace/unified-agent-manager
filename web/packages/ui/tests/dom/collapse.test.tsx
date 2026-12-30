import { act, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { Collapse } from '../../src/components/ui/collapse';

afterEach(() => vi.restoreAllMocks());

/** The fade of a close: the test DOM runs no animations, so this one ends when the test says. */
function fade() {
  let end!: () => void;
  const finished = new Promise<void>((resolve) => {
    end = resolve;
  });
  vi.spyOn(HTMLElement.prototype, 'getAnimations').mockReturnValue([{ finished } as unknown as Animation]);
  return () => act(async () => end());
}

const box = (container: HTMLElement) => container.firstElementChild as HTMLElement;

test('a close keeps the content while it fades, then hides it once and reports', async () => {
  const end = fade();
  const onClosed = vi.fn();
  const { container, rerender } = render(
    <Collapse open onClosed={onClosed}>
      Body
    </Collapse>,
  );
  rerender(
    <Collapse open={false} onClosed={onClosed}>
      Body
    </Collapse>,
  );
  expect(box(container).dataset.state).toBe('closing');
  expect(box(container).getAttribute('aria-hidden')).toBe('true');
  expect(box(container).inert).toBe(true);
  expect(box(container).hidden).toBe(false);
  expect(onClosed).not.toHaveBeenCalled();
  await end();
  expect(box(container).dataset.state).toBe('closed');
  expect(box(container).hidden).toBe(true);
  expect(onClosed).toHaveBeenCalledTimes(1);
});

test('reopening during the fade keeps the content and never reports closed', async () => {
  const end = fade();
  const onClosed = vi.fn();
  const { container, rerender } = render(
    <Collapse open onClosed={onClosed}>
      Body
    </Collapse>,
  );
  rerender(
    <Collapse open={false} onClosed={onClosed}>
      Body
    </Collapse>,
  );
  rerender(
    <Collapse open onClosed={onClosed}>
      Body
    </Collapse>,
  );
  await end();
  expect(box(container).dataset.state).toBe('open');
  expect(onClosed).not.toHaveBeenCalled();
});
