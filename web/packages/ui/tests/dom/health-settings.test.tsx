// Settings → Health: the service's checks with a next step for what is not OK, run on open and on request, and the
// report, shown whole before it is saved. The Settings icon marks what is known to be broken without a check.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Health } from '../../src/api';
import * as assist from '../../src/lib/assist';
import { renderApp } from './render';
import { closeSettings, openPage, openSettings, pageList, pageRow } from './settings-page';

const health = (over: Partial<Health> = {}): Health => ({
  checked_at: '2026-12-23T10:00:00Z',
  checks: [
    { name: 'UAM', state: 'ok', text: 'v1.2.3 is running.' },
    { name: 'GitHub Copilot sign-in', state: 'broken', text: 'Signed out.', page: 'copilot' },
    {
      name: 'Boot service',
      state: 'look',
      text: 'Not installed.',
      fix: 'On the server, run uam web stop, then uam web.',
    },
    { name: 'GitLab', state: 'ok', text: 'Signed in.', detail: 'gitlab.example.com, alex' },
    { name: 'Later', state: 'look', text: 'From a newer server.', page: 'not-a-page' },
  ],
  ...over,
});

/** Settings on Health, for a service that answers with `client`. */
async function show(client: Partial<Pick<typeof api, 'health' | 'healthReport'>>) {
  for (const [name, answer] of Object.entries(client))
    vi.spyOn(api, name as 'health').mockImplementation(answer as never);
  return openSettings('Health');
}

type Page = ReturnType<typeof within>;
/** The area of a check that found something, by its name. */
const finding = async (page: Page, name: string) =>
  within((await page.findByText(name, { exact: true })).closest<HTMLElement>('.nd-note')!);
const passed = async (page: Page) => within(await page.findByRole('list', { name: 'Checks that passed' }));

afterEach(() => {
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

describe('Settings → Health', () => {
  test('errors stand first, then what needs a look, then UAM, then what passed; each says what to do', async () => {
    const read = vi.fn(async () => health());
    const { user, page } = await show({ health: read });
    const signIn = await finding(page, 'GitHub Copilot sign-in');
    expect(signIn.getByText('Broken.')).toBeTruthy();
    const boot = await finding(page, 'Boot service');
    expect(boot.getByText('Look at this.')).toBeTruthy();
    expect(boot.getByText('On the server, run uam web stop, then uam web.')).toBeTruthy();
    // A page that this version does not have is no button.
    expect((await finding(page, 'Later')).queryByRole('button')).toBeNull();
    const ok = await passed(page);
    expect(ok.getByText('gitlab.example.com, alex')).toBeTruthy();
    // UAM has a row of its own, with its version and Restart, and it is a word here, not the mark.
    expect(ok.queryByText('UAM')).toBeNull();
    const section = document.querySelector('section[aria-label="Health"]')!;
    const at = ['Signed out.', 'Not installed.', 'is running', 'more checks passed'].map((words) =>
      section.textContent.indexOf(words),
    );
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
    expect(section.querySelector('[data-uam-name]')).toBeNull();
    // The list of the pages says it too, and the button leads to the part that helps.
    expect((await pageRow('Health')).textContent).toContain('1 error');
    await user.click(signIn.getByRole('button', { name: 'Open Accounts' }));
    expect((await openPage('Accounts')).getByRole('group', { name: 'GitHub Copilot' })).toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
  });

  test('a button that opens another page leaves the focus on that page in the list', async () => {
    const check = { name: 'Backup', state: 'look', text: 'There is no backup.', page: 'features' } as const;
    const { user, page } = await show({ health: async () => health({ checks: [check] }) });
    await user.click((await finding(page, 'Backup')).getByRole('button', { name: 'Open Features' }));
    await openPage('Features');
    expect(document.activeElement).toBe(await pageRow('Features'));
  });

  test('Check again runs the checks once more and keeps the last ones on the screen meanwhile', async () => {
    let done: (h: Health) => void = () => {};
    const read = vi.fn<() => Promise<Health>>().mockResolvedValueOnce(health());
    const { user, page } = await show({ health: read });
    await page.findByText('Signed out.');
    read.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    await user.click(page.getByRole('button', { name: 'Check again' }));
    expect(page.getByText('Signed out.').closest('[aria-busy="true"]')).not.toBeNull();
    done(health({ checks: [{ name: 'GitHub Copilot sign-in', state: 'ok', text: 'Signed in.' }] }));
    expect(await (await passed(page)).findByText('Signed in.')).toBeTruthy();
    expect(page.queryByText('Signed out.')).toBeNull();
    expect((await pageRow('Health')).textContent).not.toContain('error');
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('a failed run says why and can be tried again', async () => {
    const read = vi.fn<() => Promise<Health>>().mockRejectedValueOnce(new ApiError(0, 'Could not reach the server'));
    const { user, page } = await show({ health: read });
    expect((await page.findByRole('alert')).textContent).toContain('Could not reach the server');
    read.mockResolvedValueOnce(health());
    await user.click(page.getByRole('button', { name: 'Check again' }));
    expect(await page.findByText('Signed out.')).toBeTruthy();
    expect(page.queryByRole('alert')).toBeNull();
  });

  test('the report is shown whole in the page before exactly that file is saved', async () => {
    const text = 'UAM report\n\nChecks\n  [OK] UAM: v1.2.3 is running.\n';
    const blob = new Blob([text], { type: 'text/plain' });
    const save = vi.spyOn(assist, 'saveBlob').mockImplementation(() => {});
    const { user, page } = await show({
      health: async () => health(),
      healthReport: async () => ({ blob, name: 'uam-report-2026-12-23.txt' }),
    });
    await page.findByText('Signed out.');
    await user.click(page.getByRole('button', { name: 'Download a report' }));
    const report = within(await page.findByRole('group', { name: 'Report' }));
    const pre = report.getByText(/v1\.2\.3 is running\./).closest('pre')!;
    expect(pre.textContent).toBe(text);
    expect(pre.closest('figure')?.getAttribute('data-wrap')).toBe('anywhere');
    expect(save).not.toHaveBeenCalled();
    await user.click(report.getByRole('button', { name: 'Download' }));
    expect(save).toHaveBeenCalledExactlyOnceWith(blob, 'uam-report-2026-12-23.txt');
    await waitFor(() => expect(page.queryByRole('group', { name: 'Report' })).toBeNull());
  });

  test('a report that cannot be made says why', async () => {
    const { user, page } = await show({
      health: async () => health(),
      healthReport: async () => {
        throw new ApiError(500, 'internal error');
      },
    });
    await page.findByText('Signed out.');
    await user.click(page.getByRole('button', { name: 'Download a report' }));
    expect((await page.findByRole('alert')).textContent).toMatch(/^Could not make the report\s*internal error$/);
    expect(page.queryByRole('group', { name: 'Report' })).toBeNull();
  });

  test('the search finds the page and runs no check for it', async () => {
    const read = vi.spyOn(api, 'health');
    const { user } = await openSettings('Features');
    const list = await pageList();
    await user.type(list.getByRole('searchbox', { name: 'Find a setting' }), 'diagnose');
    const hit = await list.findByRole('option', { name: 'Health, page' });
    expect(read).not.toHaveBeenCalled();
    await user.click(hit);
    const page = await openPage('Health');
    await user.click((await finding(page, 'Backup')).getByRole('button', { name: 'Open Features' }));
    expect(await openPage('Features')).toBeTruthy();
  });
});

describe('the Settings icon', () => {
  const settings = () => screen.findByRole('button', { name: 'Settings' });
  const description = (el: HTMLElement) =>
    document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '';

  test('marks a signed-out Copilot as broken, unless custom models run without the sign-in', async () => {
    const { user } = renderApp('?copilot=out');
    // The fake server has a custom chat model.
    await user.click(await settings());
    await waitFor(async () => expect((await pageRow('Accounts')).textContent).toContain('Signed out'));
    await closeSettings(user);
    // Home is back, with a button of its own.
    const icon = await settings();
    expect(description(icon)).not.toContain('Signed out');
    await act(() => api.updateWebSettings({ custom_models: [] }));
    await waitFor(() => expect(description(icon)).toContain('GitHub Copilot: Signed out'));
    expect(icon.querySelector('[data-tone="danger"]')).toBeTruthy();
  });

  test('has no mark while nothing is known to be wrong', async () => {
    renderApp();
    expect((await settings()).querySelector('[data-tone]')).toBeNull();
  });
});
