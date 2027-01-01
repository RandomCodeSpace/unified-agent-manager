// A part of the page that stays ready while another one has its place (components/app/Resting.tsx).
import { act, render, screen } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { Resting } from '../../src/components/app/Resting';
import { Page, usePage } from '../../src/lib/page';
import { useVisit } from '../../src/lib/visit';
import { initialState } from '../../src/state';
import { createPageStore } from '../../src/state/pageStore';

let drawn = 0;
let fails = false;
function Part() {
  drawn++;
  const chosen = usePage((s) => s.selectedId);
  const visit = useVisit();
  if (fails) throw new Error('broken');
  return <p>{`${chosen ?? 'none'}, visit ${visit}`}</p>;
}

function page(rests: boolean) {
  drawn = 0;
  const store = createPageStore(initialState, { append: () => {}, set: () => {}, delete: () => {} });
  const view = (resting: boolean) => (
    <Page value={store}>
      <Resting rests={resting} what="The part" className="h-full">
        <Part />
      </Resting>
    </Page>
  );
  const { rerender } = render(view(rests));
  return {
    rest: (resting: boolean) => rerender(view(resting)),
    choose: (id: string) => act(() => store.dispatch({ type: 'select', id })),
  };
}

test('is made when it is first needed', () => {
  const { rest } = page(true);
  expect(drawn).toBe(0);
  rest(false);
  expect(screen.getByText('none, visit 1')).toBeTruthy();
});

test('draws nothing at rest and is out of reach, and comes back with what is new', () => {
  const { rest, choose } = page(false);
  choose('t1');
  const part = screen.getByText('t1, visit 1');
  rest(true);
  const box = part.closest('[data-behind][aria-hidden="true"]')!;
  // It can lie over the view in front, whose presses it must not take.
  expect(box.className).toContain('data-behind:[clip-path:inset(50%)]');
  const before = drawn;
  choose('t2');
  choose('t3');
  expect(drawn).toBe(before);
  expect(part.textContent).toBe('t1, visit 1');
  rest(false);
  // The same element, with the last news only.
  expect(part.textContent).toBe('t3, visit 2');
  expect(part.closest('[data-behind], [aria-hidden]')).toBeNull();
  expect(drawn).toBe(before + 1);
});

test('one that failed is tried again at the next visit', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  fails = true;
  const { rest } = page(false);
  expect(screen.queryByText(/visit/)).toBeNull();
  fails = false;
  rest(true);
  rest(false);
  expect(screen.getByText('none, visit 2')).toBeTruthy();
});
