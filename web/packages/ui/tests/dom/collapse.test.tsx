import { render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Collapse } from '../../src/components/ui/collapse';

test('a close hides the content at once, keeps it mounted and reports one time; it opens again with the same content', () => {
  const onClosed = vi.fn();
  const draw = (open: boolean) => (
    <Collapse open={open} onClosed={onClosed}>
      <input aria-label="Kept" defaultValue="" />
    </Collapse>
  );
  const { container, rerender } = render(draw(true));
  const box = container.firstElementChild as HTMLElement;
  const field = box.querySelector('input')!;
  field.value = 'typed';
  expect(onClosed).not.toHaveBeenCalled();
  rerender(draw(false));
  expect(box.dataset.state).toBe('closed');
  expect([box.hidden, box.inert, box.getAttribute('aria-hidden')]).toEqual([true, true, 'true']);
  expect(onClosed).toHaveBeenCalledTimes(1);
  rerender(draw(true));
  expect([box.dataset.state, box.hidden, box.inert]).toEqual(['open', false, false]);
  expect(box.querySelector('input')).toBe(field);
  expect(field.value).toBe('typed');
  expect(onClosed).toHaveBeenCalledTimes(1);
});
