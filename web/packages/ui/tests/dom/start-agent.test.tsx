// The one menu of a new Thread for its agent, the style of the answers, its skills and its budget, on its own.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionDetail, type SessionSummary } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { StartAgent } from '../../src/components/composer/StartAgent';
import { checked, off, openStartAgent } from './render';

afterEach(() => vi.restoreAllMocks());

const session = {
  id: 'new',
  project_id: 'p1',
  provider: 'copilot',
  model: 'auto',
  capabilities: { usage: true, custom_agents: true },
} as unknown as SessionDetail;

/** The control over a draft that takes each choice; `skills` is the Project's own list. */
function draw({ app = {}, skills }: { app?: object; skills?: string[] } = {}) {
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.taskAgents>>);
  const read = vi.spyOn(api, 'projectSkills').mockResolvedValue({
    skills: [{ name: 'code-review', description: 'Review a diff' }, { name: 'tdd' }],
    ...(skills && { project_skills: skills }),
  });
  const onChange = vi.fn();
  function Draft() {
    const [draft, setDraft] = useState(session);
    return (
      <StartAgent
        session={draft}
        onChange={(change: Partial<SessionSummary>) => {
          onChange(change);
          setDraft((d) => ({ ...d, ...change }));
        }}
      />
    );
  }
  render(
    <ApiContext.Provider value={api}>
      <AppProvider value={{ settings: {}, ...app } as unknown as AppContextValue}>
        <Draft />
      </AppProvider>
    </ApiContext.Provider>,
  );
  return { user: userEvent.setup(), onChange, read };
}

const part = (menu: Awaited<ReturnType<typeof openStartAgent>>, name: string) =>
  within(menu.getByRole('region', { name }));

test("the style library and Copilot's own style, and the button says the choice", async () => {
  const { user, onChange } = draw({
    app: { settings: { output_styles: [{ name: 'Terse', text: 'Be terse.\nNo filler.' }], output_style: 'Terse' } },
  });
  const styles = part(await openStartAgent(user), 'Style of the answers');
  expect(checked(styles.getByRole('radio', { name: /Project or default.*\(Terse\)/ }))).toBe('true');
  await user.click(styles.getByRole('radio', { name: /Terse.*Be terse\./ }));
  expect(onChange).toHaveBeenLastCalledWith({ output_style: 'Terse' });
  await user.click(styles.getByRole('radio', { name: /Copilot's own/ }));
  expect(onChange).toHaveBeenLastCalledWith({ output_style: 'Copilot' });
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('button', { name: "Agent: Default agent, Copilot's own style" })).toBeTruthy();
});

test('built-in styles from meta are there without a library, and without either there is no choice of a style', async () => {
  const meta = {
    version: 'test',
    providers: [],
    output_styles: [{ name: 'Simplified Technical English', text: 'Write in ASD-STE100.' }],
  };
  const { user, onChange } = draw({ app: { meta } });
  const menu = await openStartAgent(user);
  await user.click(menu.getByRole('radio', { name: /Simplified Technical English/ }));
  expect(onChange).toHaveBeenLastCalledWith({ output_style: 'Simplified Technical English' });
});

test("starts from the Project's skill list and picks its own", async () => {
  const { user, onChange, read } = draw({ skills: ['tdd'] });
  const menu = await openStartAgent(user);
  // No agent of the Project and no style: these parts are not there.
  expect(menu.queryByRole('region', { name: 'Agent' })).toBeNull();
  expect(menu.queryByRole('region', { name: 'Style of the answers' })).toBeNull();
  const skills = part(menu, 'Skills');
  expect(read).toHaveBeenCalledWith('p1');
  expect(checked(await skills.findByRole('checkbox', { name: 'tdd' }))).toBe('true');
  expect(checked(skills.getByRole('checkbox', { name: /code-review/ }))).toBe('false');
  expect(checked(skills.getByRole('switch', { name: 'Every skill' }))).toBe('false');
  await user.click(skills.getByRole('checkbox', { name: /code-review/ }));
  expect(onChange).toHaveBeenLastCalledWith({ skills: ['code-review', 'tdd'] });
  // Every skill over a Project list names every skill found, since an absent list would inherit the Project's.
  await waitFor(() => expect(checked(skills.getByRole('switch', { name: 'Every skill' }))).toBe('true'));
  expect(skills.queryByRole('checkbox')).toBeNull();
  // Off again goes back to the Project's list.
  await user.click(skills.getByRole('switch', { name: 'Every skill' }));
  expect(onChange).toHaveBeenLastCalledWith({ skills: undefined });
});

test('without a Project list it offers every skill until one is unchecked', async () => {
  const { user, onChange } = draw();
  const skills = part(await openStartAgent(user), 'Skills');
  const every = await skills.findByRole('switch', { name: 'Every skill' });
  await waitFor(() => expect(off(every)).toBe(false));
  expect(checked(every)).toBe('true');
  expect(skills.queryByRole('checkbox')).toBeNull();
  await user.click(every);
  expect(onChange).toHaveBeenLastCalledWith({ skills: ['code-review', 'tdd'] });
});
