import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { Field } from '../../src/components/TaskDefaults';
import { SwitchRow } from '../../src/components/settings/parts';
import { isShown } from './look';
import { withMouse } from './render';

const tip = () => screen.findByRole('tooltip');
const noTip = () => waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
const row = (more?: string) => (
  <SwitchRow id="gate" title="Gate" help="Runs the check." more={more} on={false} patch={() => {}} />
);
const mark = () => screen.getByRole('button', { name: 'About Gate' });

describe('settings help', () => {
  test('the help of a setting is not on the page but behind a mark at its name, with the longer rule, and describes the control', async () => {
    const { rerender } = render(row('It asks nothing. Off by default.'));
    expect(screen.queryAllByText(/Runs the check\./).filter(isShown)).toEqual([]);
    const rule = /^Runs the check\.\s*It asks nothing\. Off by default\.$/;
    expect(screen.getByRole('switch', { name: 'Gate', description: rule })).toBeTruthy();
    await userEvent.setup().click(mark());
    expect((await tip()).textContent).toMatch(rule);
    rerender(row());
    expect((await tip()).textContent).toBe('Runs the check.');
  });

  test('the mark opens on the keyboard focus, and Escape closes it without a change of the setting', async () => {
    const user = withMouse(userEvent.setup());
    const keys = vi.fn();
    render(<div onKeyDown={keys}>{row()}</div>);
    await user.tab();
    expect(document.activeElement).toBe(mark());
    expect((await tip()).textContent).toBe('Runs the check.');
    await user.keyboard('{Escape}');
    await noTip();
    expect(document.activeElement).toBe(mark());
    await user.tab();
    const gate = screen.getByRole<HTMLInputElement>('switch', { name: 'Gate' });
    expect(document.activeElement).toBe(gate);
    expect(gate.checked).toBe(false);
  });

  test('the mark opens below the pointer and closes as the pointer leaves', async () => {
    const user = withMouse(userEvent.setup());
    render(row());
    await user.hover(mark());
    expect((await tip()).textContent).toBe('Runs the check.');
    await user.unhover(mark());
    await noTip();
  });

  test('a tap opens and closes it, a tap elsewhere closes it, and no tap changes the setting', async () => {
    const user = withMouse(userEvent.setup());
    render(
      <>
        {row()}
        <button type="button">Elsewhere</button>
      </>,
    );
    const tap = (target: Element) => user.pointer([{ keys: '[TouchA]', target }]);
    await tap(mark());
    expect((await tip()).textContent).toBe('Runs the check.');
    await tap(mark());
    await noTip();
    await tap(mark());
    await tip();
    await tap(screen.getByRole('button', { name: 'Elsewhere' }));
    await noTip();
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Gate' }).checked).toBe(false);
  });

  test('the hint of a field in the forms of projects and routines is always in sight', () => {
    render(
      <Field id="project" label="Project" hint="Required project guidance.">
        <input id="project" aria-describedby="project-hint" />
      </Field>,
    );
    expect(isShown(screen.getByText('Required project guidance.'))).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Project', description: 'Required project guidance.' })).toBeTruthy();
  });
});
