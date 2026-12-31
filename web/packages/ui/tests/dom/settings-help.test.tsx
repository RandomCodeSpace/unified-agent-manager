import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { Field } from '../../src/components/TaskDefaults';
import { SwitchRow } from '../../src/components/settings/parts';
import { HelpTip } from '../../src/components/ui/tooltip';
import { isShown } from './look';
import { withMouse } from './render';

const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const openTooltip = () =>
  waitFor(() => {
    const popup = tooltip();
    expect(popup).not.toBeNull();
    return popup!;
  });

describe('settings help', () => {
  test('an info icon opens on the keyboard focus, and Escape closes it without a change of the form', async () => {
    const user = withMouse(userEvent.setup());
    const submitted = vi.fn();
    render(
      <form onSubmit={submitted}>
        <HelpTip label="Example">Optional guidance.</HelpTip>
        <input aria-label="Example" defaultValue="Unchanged" />
      </form>,
    );
    const help = screen.getByRole('button', { name: 'About Example' });
    expect(tooltip()).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(help);
    expect((await openTooltip()).textContent).toBe('Optional guidance.');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(tooltip()).toBeNull());
    expect(document.activeElement).toBe(help);
    expect(submitted).not.toHaveBeenCalled();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Example' }));
  });

  test('an info icon opens on hover and closes after leaving', async () => {
    const user = withMouse(userEvent.setup());
    render(<HelpTip label="A setting">More about this setting.</HelpTip>);
    const help = screen.getByRole('button', { name: 'About A setting' });
    await user.hover(help);
    expect((await openTooltip()).textContent).toBe('More about this setting.');
    await user.unhover(help);
    await waitFor(() => expect(tooltip()).toBeNull());
  });

  test('touch taps toggle help and an outside press dismisses it', async () => {
    const user = withMouse(userEvent.setup());
    render(
      <>
        <HelpTip label="A setting">Touch guidance.</HelpTip>
        <button type="button">Elsewhere</button>
      </>,
    );
    const help = screen.getByRole('button', { name: 'About A setting' });
    const tap = () => user.pointer([{ keys: '[TouchA]', target: help }]);
    await tap();
    expect((await openTooltip()).textContent).toBe('Touch guidance.');
    await tap();
    await waitFor(() => expect(tooltip()).toBeNull());
    await tap();
    await openTooltip();
    await user.pointer([{ keys: '[TouchA]', target: screen.getByRole('button', { name: 'Elsewhere' }) }]);
    await waitFor(() => expect(tooltip()).toBeNull());
  });

  test('the help of a setting is always in sight and describes its control; More opens the complete rule below it', async () => {
    const user = userEvent.setup();
    const row = (more?: string) => (
      <SwitchRow id="gate" title="Gate" help="Runs the check." more={more} on={false} patch={() => {}} />
    );
    const { rerender } = render(row('It asks nothing. Off by default.'));
    expect(isShown(screen.getByText(/^Runs the check\./))).toBe(true);
    expect(screen.getByRole('switch', { name: 'Gate', description: /^Runs the check\./ })).toBeTruthy();
    expect(screen.queryByText('It asks nothing. Off by default.')).toBeNull();
    const more = screen.getByRole('button', { name: 'More Gate' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await user.click(more);
    expect(screen.getByText('It asks nothing. Off by default.')).toBeTruthy();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    // Without a longer rule there is no button.
    rerender(row());
    expect(screen.queryByRole('button', { name: /^(More|Less)/ })).toBeNull();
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
