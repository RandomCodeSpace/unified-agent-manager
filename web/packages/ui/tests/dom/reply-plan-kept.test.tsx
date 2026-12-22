import { expect, test, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { openTask } from './render';

// t3 has no live todo list (its conversation is not open), only the list kept when its turn ended:
// one of these rows done, one in progress, one to do. Its last reply restates them as a task list.
vi.mock('../../src/mock/data', async (importOriginal) => {
  const data = await importOriginal<typeof import('../../src/mock/data')>();
  return {
    ...data,
    seed: () => {
      const state = data.seed();
      const reply = state.tasks.find((t) => t.id === 't3')?.items.find((i) => i.id === 'i6');
      if (reply)
        reply.text =
          'Where it stands:\n\n- [ ] Test the new doctor line\n- [ ] Check the line in macOS Terminal\n- [ ] Mention the line in docs/doctor.md\n\n1. **Test the new doctor line** locally\n2. **Check the line in macOS Terminal** later';
      return state;
    },
  };
});

// The native Todo's saved progress is the work column's now: the transcript draws no todo card.
test('a reply that repeats the todo titles shows no saved progress of its own, and no todo card stands in the turn', async () => {
  await openTask('t3');
  await waitFor(() => expect(document.querySelectorAll('.md .task-list-item')).toHaveLength(3));
  expect(screen.queryByRole('region', { name: 'Todo at the end of this turn' })).toBeNull();
  const checklist = document.querySelectorAll<HTMLElement>('.md .task-list-item');
  expect([...checklist].map((li) => li.dataset.state)).toEqual(['pending', 'pending', 'pending']);
  expect(document.querySelectorAll('.md-steps > li')).toHaveLength(2);
  expect(document.querySelector('.md-steps > li[data-state], .md progress, .md [data-live]')).toBeNull();
});
