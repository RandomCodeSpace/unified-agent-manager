import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { Field, FieldHelpProvider } from '../../src/components/TaskDefaults';
import { SwitchRow } from '../../src/components/settings/parts';
import { HelpTip } from '../../src/components/ui/tooltip';
import { isShown } from './look';
import { renderApp, checked, withMouse } from './render';

const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const openTooltip = () =>
  waitFor(() => {
    const popup = tooltip();
    expect(popup).not.toBeNull();
    return popup!;
  });

describe('settings help', () => {
  test('field help opens on keyboard focus and Escape closes it without changing the control', async () => {
    const user = withMouse(userEvent.setup());
    const submitted = vi.fn();
    render(
      <form onSubmit={submitted}>
        <FieldHelpProvider>
          <Field id="example" label="Example" hint="Optional field guidance.">
            <input id="example" aria-describedby="example-hint" defaultValue="Unchanged" />
          </Field>
        </FieldHelpProvider>
      </form>,
    );
    const help = screen.getByRole('button', { name: 'About Example' });
    const input = screen.getByRole('textbox', { name: 'Example' }) as HTMLInputElement;
    expect(help.closest('label')).toBeNull();
    const hint = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toBe('Optional field guidance.');
    expect(isShown(hint)).toBe(false);
    expect(tooltip()).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(help);
    expect((await openTooltip()).textContent).toBe('Optional field guidance.');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(tooltip()).toBeNull());
    expect(document.activeElement).toBe(help);
    expect(input.value).toBe('Unchanged');
    expect(submitted).not.toHaveBeenCalled();
    await user.tab();
    expect(document.activeElement).toBe(input);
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

  test('a long help in sight is its first sentence; the control is described by all of it, behind the tip', () => {
    const row = (help: string) => (
      <SwitchRow id="gate" label="Gate" helpVisible help={help} checked={false} disabled={false} onChange={() => {}} />
    );
    const { rerender } = render(row('Runs the check, e.g. a test. It asks nothing. Off by default.'));
    expect(screen.getByText('Runs the check, e.g. a test.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'About Gate' })).toBeTruthy();
    expect(screen.getByRole('switch', { description: /^Runs the check.*Off by default\.$/ })).toBeTruthy();
    // One sentence is whole in sight: no tip that says it again.
    rerender(row('Runs the check.'));
    expect(screen.queryByRole('button', { name: 'About Gate' })).toBeNull();
    expect(screen.getByRole('switch', { description: 'Runs the check.' })).toBeTruthy();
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

  test('field guidance outside Settings and disabled reasons stay inline', () => {
    render(
      <>
        <Field id="project" label="Project" hint="Required project guidance.">
          <input id="project" />
        </Field>
        <FieldHelpProvider>
          <Field id="unavailable" label="Unavailable" hint="This model does not offer this option." hintVisible>
            <input id="unavailable" disabled aria-describedby="unavailable-hint" />
          </Field>
        </FieldHelpProvider>
      </>,
    );
    expect(screen.queryByRole('button', { name: /^About / })).toBeNull();
    expect(isShown(screen.getByText('Required project guidance.'))).toBe(true);
    expect(isShown(screen.getByText('This model does not offer this option.'))).toBe(true);
  });

  test('settings rows and sections expose help beside labels while service warnings remain visible', async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
    const help = await screen.findByRole('button', { name: 'About Suggest replies' });
    const composer = within(screen.getByRole('region', { name: 'Conversation' }));
    const toggle = composer.getByRole('switch', { name: 'Suggest replies' });
    expect(isShown(document.getElementById(toggle.getAttribute('aria-describedby')!)!)).toBe(false);
    await user.pointer([{ keys: '[TouchA]', target: help }]);
    expect((await openTooltip()).textContent).toContain('written by the Utility model');
    expect(checked(toggle)).toBe('true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(tooltip()).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Background AI', exact: true }));
    const background = within(screen.getByRole('region', { name: 'Background AI' }));
    expect((await background.findByRole('status')).textContent).toMatch(/^Background AI is paused/);
    expect(background.getByRole('button', { name: 'About Background AI' })).toBeTruthy();
    const limit = background.getByRole('spinbutton', { name: 'Daily limit (calls)' });
    expect(isShown(document.getElementById(limit.getAttribute('aria-describedby')!)!)).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Custom providers', exact: true }));
    const providers = within(screen.getByRole('region', { name: 'Custom providers', exact: true }));
    expect(providers.getByRole('button', { name: 'About Custom providers' })).toBeTruthy();
    expect(isShown(providers.getByText("UAM_BYOM_OPENROUTER is not set in the service's environment"))).toBe(true);
  });
});
