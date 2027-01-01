// The dialogs about a thread while their code is on its way (components/app/useThreadDialogs.ts): the last press counts,
// also when an older one gets its answer later.
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError } from '../../src/api';
import { useThreadDialogs } from '../../src/components/app/useThreadDialogs';
import * as code from '../../src/lib/useThreadViews';
import type { Refused, UnsavedTarget } from '../../src/lib/useUnsavedGuard';

afterEach(() => vi.restoreAllMocks());

const unsaved = () =>
  new ApiError(409, 'not saved', {
    code: 'unsaved_work',
    git_pending: { uncommitted: 1, unpushed: 0 },
    refs: ['a.ts'],
  });
const target =
  (id: string) =>
  (refused: Refused): UnsavedTarget => ({ id, kind: 'archive', ships: false, force: async () => {}, ...refused });

/** The dialogs, with the answers of the service in the hands of the test. */
function page() {
  const { result } = renderHook(() => useThreadDialogs());
  const held = () => {
    const answer = Promise.withResolvers<void>();
    return {
      wait: () => answer.promise,
      good: () => act(async () => answer.resolve()),
      refused: () => act(async () => answer.reject(unsaved())),
    };
  };
  /** Archive of a thread: first the check, then the request itself (`go`). */
  const archive = (id: string, go: () => Promise<unknown> = async () => {}) => {
    const check = held();
    act(() => result.current.unsaved.askPutAway(id, check.wait, target(id), go, () => false));
    return check;
  };
  const settle = (id: string) => {
    const request = held();
    act(
      () =>
        void result.current.unsaved.askUnsaved(id, null, request.wait, target(id), async () => ({
          total: 0,
          files: [],
        })),
    );
    return request;
  };
  return {
    archive,
    settle,
    remove: (id: string) => act(() => result.current.askActions.remove(id)),
    leave: () => act(() => result.current.dropThreadDialogs()),
    /** The one that waits. */
    waits: () => {
      const { question, unsaved: guard } = result.current;
      return [
        question.taskDialogOpen && `delete ${question.taskDialog?.id}`,
        guard.asks && `ask ${guard.guard.target?.id}`,
      ]
        .filter(Boolean)
        .join(', ');
    },
  };
}

test.each(['archive', 'settle'] as const)(
  'the answer to an older %s leaves the dialog that was asked for after it',
  async (kind) => {
    const { [kind]: put, remove, waits } = page();
    const old = put('a');
    remove('b');
    expect(waits()).toBe('delete b');
    await old.refused();
    expect(waits()).toBe('delete b');
  },
);

test('a check that a later dialog overtook does nothing', async () => {
  const go = vi.fn(async () => {});
  const { archive, remove, waits } = page();
  const old = archive('a', go);
  remove('b');
  await old.good();
  expect(go).not.toHaveBeenCalled();
  expect(waits()).toBe('delete b');
});

test.each(['good', 'refused'] as const)(
  'a check whose view was left does nothing, with a %s answer',
  async (answer) => {
    const go = vi.fn(async () => {});
    const { archive, leave, waits } = page();
    const old = archive('a', go);
    leave();
    await old[answer]();
    expect(go).not.toHaveBeenCalled();
    expect(waits()).toBe('');
  },
);

test('a dialog of the same thread ends its check, also when the code is here', async () => {
  const go = vi.fn(async () => {});
  const { archive, remove, waits } = page();
  vi.spyOn(code, 'codeHere').mockReturnValue(true);
  const [old, other] = [archive('a', go), archive('b', go)];
  remove('a');
  await old.good();
  expect(go).not.toHaveBeenCalled();
  expect(waits()).toBe('delete a');
  await other.good();
  expect(go).toHaveBeenCalledTimes(1);
});

test('two presses on one thread act once', async () => {
  const go = vi.fn(async () => {});
  const { archive } = page();
  const [first, second] = [archive('a', go), archive('a', go)];
  await first.good();
  await second.good();
  expect(go).toHaveBeenCalledTimes(1);
});

test('the question of an older press takes nothing from a newer one', async () => {
  const go = vi.fn(async () => {});
  const { archive, waits } = page();
  const [older, newer] = [archive('a'), archive('b', go)];
  await older.refused();
  expect(waits()).toBe('ask a');
  await newer.good();
  expect(go).toHaveBeenCalledTimes(1);
  expect(waits()).toBe('ask a');
});

test('the question of the newer press takes the place of the older one', async () => {
  const { archive, waits } = page();
  const [older, newer] = [archive('a'), archive('b')];
  await older.refused();
  await newer.refused();
  expect(waits()).toBe('ask b');
});
