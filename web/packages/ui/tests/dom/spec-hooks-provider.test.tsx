// The spec control's extension parts on their own: which Threads take hook blocks out of their replies, and a hook
// sent from More steps waiting for a step's send as Run does.
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useContext, type ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type SpecHook, type SpecState } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { SpecHookCommandsContext, SpecProvider, useSpec, type SpecControl } from '../../src/components/spec/useSpec';

afterEach(() => vi.restoreAllMocks());

const hook: SpecHook = {
  extension: 'git',
  command: 'speckit.git.commit',
  skill: 'speckit-git-commit',
  optional: true,
  when: 'after',
  step: 'plan',
};

function Commands() {
  const hooks = useContext(SpecHookCommandsContext);
  return <p>{hooks ? [...hooks.commands].join(',') : 'none'}</p>;
}

const control = (state: SpecState) => ({ state }) as unknown as SpecControl;

test("a Spec Kit Thread parses hooks in a folder whose own tool is OpenSpec; another Thread's or the switch off does not", () => {
  const both: SpecState = {
    enabled: true,
    tool: 'openspec',
    thread: { mode: 'accepted', tool: 'speckit' },
    hooks: [hook],
  };
  const { rerender } = render(
    <SpecProvider value={control(both)} on>
      <Commands />
    </SpecProvider>,
  );
  expect(screen.getByText('git:speckit.git.commit')).toBeTruthy();
  rerender(
    <SpecProvider value={control({ ...both, thread: { mode: 'accepted', tool: 'openspec' } })} on>
      <Commands />
    </SpecProvider>,
  );
  expect(screen.getByText('none')).toBeTruthy();
  rerender(
    <SpecProvider value={control(both)} on={false}>
      <Commands />
    </SpecProvider>,
  );
  expect(screen.getByText('none')).toBeTruthy();
});

test('a hook from More steps waits while a step’s send is held', async () => {
  vi.spyOn(api, 'spec').mockResolvedValue({
    enabled: true,
    tool: 'speckit',
    thread: { mode: 'accepted', tool: 'speckit' },
  });
  const action = vi.spyOn(api, 'specAction').mockResolvedValue({ enabled: true });
  const app = {
    settings: { spec_tools: true, sdd_extension_steps: true },
    specChanges: 0,
  } as unknown as AppContextValue;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AppContext.Provider value={app}>{children}</AppContext.Provider>
  );
  const { result } = renderHook(() => useSpec({ sessionId: 't3', projectId: 'p1', projectName: 'p' }), { wrapper });
  await waitFor(() => expect(result.current.state).not.toBeNull());
  const sent: string[] = [];
  // The composer's send never answers: the step stays held.
  act(() => result.current.onRun((command) => (sent.push(command), new Promise<boolean>(() => {}))));
  await act(() => result.current.runHook(hook));
  expect(action).toHaveBeenCalledTimes(1);
  expect(sent).toEqual(['/speckit-git-commit']);
  await act(() => result.current.runHook(hook));
  expect(action).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(1);
});
