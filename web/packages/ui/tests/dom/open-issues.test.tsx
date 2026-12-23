// Threads from open issues: the list on the new thread page, one or several started from the composer, a failure with
// Try again, and the switch, driven through the mock (src/mock/issues.ts; `openissues=1` starts with the switch on).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, fill, pickInSubmenu, renderApp, sidebar } from './render';

afterEach(() => vi.restoreAllMocks());

async function openPage(project = 'p1', query = 'openissues=1', from = data.seed()) {
  vi.spyOn(data, 'seed').mockReturnValue(from);
  history.replaceState(null, '', `/?${query}#new=${project}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

/** The mock with Settings that start new Threads in the Project folder, so ticking a second issue changes the place. */
const inFolder = () => {
  const seed = data.seed();
  seed.settings.threads_in_folder = true;
  return seed;
};

const list = async () => within(await screen.findByRole('region', { name: 'Open issues' }));
const box = async (name: RegExp) => (await list()).findByRole('checkbox', { name });
const prompts = (mock: ReturnType<typeof renderApp>['mock']) => mock.received.filter((r) => r.route === 'prompt');

describe('the list', () => {
  test('shows number, title, two labels and age, and names the Project and New thread once', async () => {
    await openPage();
    const issues = await list();
    await issues.findByRole('checkbox', { name: '#412 Login fails after the session cookie expires' });
    expect(issues.getAllByRole('checkbox')).toHaveLength(12);
    const row = issues.getAllByRole('listitem')[1];
    expect(row.textContent).toContain('feature · reports');
    expect(row.textContent).not.toContain('needs design');
    expect(row.textContent).toContain('5h ago');
    expect(issues.getByRole('link', { name: '#412' }).getAttribute('href')).toBe(
      'https://github.com/RandomCodeSpace/unified-agent-manager/issues/412',
    );
    const pane = issues.getByRole('heading', { name: 'Open issues' }).closest('.animate-rise')!.parentElement!;
    const main = document.querySelector('main') ?? pane;
    expect(within(main).getByRole('heading', { level: 1 }).textContent).toBe('New thread in unified-agent-manager');
    expect(within(main).getAllByText(/New thread/)).toHaveLength(1);
  });

  test('finds an issue by number, title or label, and has no search field for a short list', async () => {
    const { user, unmount } = await openPage();
    const issues = await list();
    const search = await issues.findByRole('searchbox', { name: 'Find an issue' });
    await user.type(search, 'theme');
    expect(issues.getAllByRole('checkbox')).toHaveLength(1);
    await user.clear(search);
    await user.type(search, '#409');
    expect(issues.getAllByRole('checkbox')).toHaveLength(1);
    await user.clear(search);
    await user.type(search, 'zzz');
    expect(issues.getByText('No issue matches “zzz”.')).toBeTruthy();
    unmount();

    await openPage('p3');
    await box(/^#12 /);
    expect((await list()).queryByRole('searchbox')).toBeNull();
  });

  test('is absent with the switch off or without a remote, and says why a read failed until it works', async () => {
    const read = vi.spyOn(api, 'openIssues');
    const off = await openPage('p1', '');
    expect(await screen.findByText('New thread in unified-agent-manager')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Open issues' })).toBeNull();
    off.unmount();
    const none = await openPage('p2');
    expect(await screen.findByText('New thread in dotfiles')).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
    none.unmount();

    const { user } = await openPage('p1', 'openissues=signed-out');
    const issues = await list();
    expect(
      await issues.findByText('gh is not signed in to github.com. Run gh auth login in a terminal on the server.'),
    ).toBeTruthy();
    read.mockResolvedValueOnce({ host: 'github', issues: [{ number: 5, title: 'Signed in', url: 'https://x' }] });
    await user.click(issues.getByRole('button', { name: 'Try again' }));
    await box(/^#5 /);
    expect(issues.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  test('a Project whose remote is neither host keeps the page as it is, and an empty list says so', async () => {
    const read = vi.spyOn(api, 'openIssues').mockResolvedValue({ issues: [] });
    const { unmount } = await openPage();
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(await screen.findByText('New thread in unified-agent-manager')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Open issues' })).toBeNull());
    unmount();
    read.mockResolvedValue({ host: 'github', issues: [] });
    await openPage();
    expect(await (await list()).findByText('No open issues.')).toBeTruthy();
  });
});

describe('starting Threads', () => {
  test('one ticked issue starts one Thread with its title and link, and opens it', async () => {
    const { user, mock } = await openPage();
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
    await user.click(await box(/^#412 /));
    await fill(user, composer(), 'Fix this. Open a pull request.');
    await user.click(screen.getByRole('button', { name: 'Start thread' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: /^#412 Login fails after the session cookie expires/ }),
    ).toBeTruthy();
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    const text = String(prompts(mock)[0].body.text);
    expect(text).toMatch(/^Fix this\. Open a pull request\.\n\n## GitHub issue #412\n/);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await pickInSubmenu(user, 'Open on the web', 'Issue #412');
    expect(opened.mock.calls[0][0]).toBe('https://github.com/RandomCodeSpace/unified-agent-manager/issues/412');
  });

  test('several start one after the other in worktrees with the composer settings, and the page stays', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user, mock } = await openPage('p1', 'openissues=1', inFolder());
    await user.click(await box(/^#412 /));
    expect(screen.queryByText('Each thread gets its own worktree.')).toBeNull();
    await user.click(await box(/^#398 /));
    expect(screen.getByText('Each thread gets its own worktree.')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Start 2 threads' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(2));
    expect(create.mock.calls.map(([b]) => [b.name, b.issue?.iid, b.place?.mode, b.mode])).toEqual([
      ['#412 Login fails after the session cookie expires', 412, 'worktree', create.mock.calls[0][0].mode],
      ['#398 The sidebar loses its scroll position', 398, 'worktree', create.mock.calls[0][0].mode],
    ]);
    expect(new Set(create.mock.calls.map(([b]) => b.request_id)).size).toBe(2);
    expect(String(prompts(mock)[1].body.text)).toMatch(/^Work on this issue, then check that it is done\./);

    // The page stays, the rows open their Threads, and nothing is ticked or worktree-bound any more.
    const issues = await list();
    await waitFor(() => expect(issues.getAllByRole('button', { name: /^In a thread/ })).toHaveLength(2));
    expect(issues.queryByRole('checkbox', { name: /^#412 / })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy());
    const side = await sidebar();
    expect(side.getByRole('button', { name: /#412 Login fails/ })).toBeTruthy();
    await user.click(issues.getByRole('button', { name: 'In a thread, open #398' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^#398 / })).toBeTruthy();
  });

  test('where new Threads start in worktrees anyway, ticking a second issue changes nothing', async () => {
    const { user } = await openPage();
    await user.click(await box(/^#412 /));
    expect(screen.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    await user.click(await box(/^#398 /));
    expect(screen.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('Each thread gets its own worktree.')).toBeNull();
  });

  test('says in one line how many wait with a limit of working Threads', async () => {
    const seed = inFolder();
    // One that only opens its conversation for a page takes no place; one whose message is on its way takes one.
    const [sending, ...opening] = seed.tasks.filter(
      (t) => t.state === 'completed' && (t.stage ?? 'active') === 'active',
    );
    for (const t of opening) t.state = 'starting';
    sending.sending = true;
    seed.settings.thread_limit = seed.tasks.filter((t) => t.state === 'working').length + 2;
    const { user } = await openPage('p1', 'openissues=1', seed);
    await user.click(await box(/^#412 /));
    // One opens its Thread, which says it itself.
    expect(screen.queryByText(/wait to start/)).toBeNull();
    await user.click(await box(/^#398 /));
    await user.click(await box(/^#77 /));
    expect(
      screen.getByText(
        `Each thread gets its own worktree. At most ${seed.settings.thread_limit} threads work at a time, so 2 of these wait to start.`,
      ),
    ).toBeTruthy();
    // After another Thread, each of them waits: the choice says so.
    await user.click(screen.getByRole('button', { name: 'Start: now' }));
    await user.click(within(await screen.findByRole('menu')).getAllByRole('menuitemradio')[1]);
    expect(screen.queryByText(/wait to start/)).toBeNull();
  });

  test('one that fails is named with the reason; the others stay, and Try again starts it alone', async () => {
    const read = vi.spyOn(api, 'readIssue');
    const create = vi.spyOn(api, 'createSession');
    const { user, mock } = await openPage();
    for (const n of [412, 77, 398]) await user.click(await box(new RegExp(`^#${n} `)));
    await fill(user, composer(), 'Fix this.');
    await user.click(screen.getByRole('button', { name: 'Start 3 threads' }));
    const failed = within(await screen.findByRole('alert'));
    expect(failed.getByText(/#77 did not start: gh could not read the issue: HTTP 500\./)).toBeTruthy();
    expect(prompts(mock)).toHaveLength(2);
    expect(composer().value).toBe('Fix this.');
    expect((await box(/^#77 /)).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: 'Start thread' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');

    read.mockResolvedValueOnce({
      name: '#77 Private: rotate the signing keys',
      issue: { iid: 77, url: 'https://github.com/RandomCodeSpace/unified-agent-manager/issues/77' },
      text: 'Fix this.\n\n## GitHub issue #77',
    });
    await user.click(failed.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^#77 / })).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(3);
    expect(create.mock.calls[2][0].place?.mode).toBe('worktree');
    expect(read.mock.calls.at(-1)).toEqual(['p1', 77, 'Fix this.']);
  });

  test('a Thread whose first message was not sent keeps it, and the page says so', async () => {
    const { user } = await openPage();
    const prompt = vi.spyOn(api, 'prompt');
    prompt.mockRejectedValueOnce(new Error('the service restarts'));
    await user.click(await box(/^#412 /));
    await user.click(await box(/^#398 /));
    await user.click(screen.getByRole('button', { name: 'Start 2 threads' }));
    const failed = within(await screen.findByRole('alert'));
    expect(
      failed.getByText(
        '#412 started, but its first message was not sent: the service restarts. It is in the composer there.',
      ),
    ).toBeTruthy();
    expect(failed.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(prompt).toHaveBeenCalledTimes(2);
    await user.click(await (await list()).findByRole('button', { name: 'In a thread, open #412' }));
    await waitFor(() => expect(composer()?.value).toContain('## GitHub issue #412'));
  });

  test('what fails after the owner left the page goes to the notice, and the spec offer waits while issues are ticked', async () => {
    let answer: (e: Error) => void = () => {};
    const { user } = await openPage('p1', 'openissues=1&spec=offer');
    expect(await screen.findByRole('group', { name: 'Spec tools' })).toBeTruthy();
    await user.click(await box(/^#412 /));
    expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull();
    await user.click(await box(/^#398 /));
    vi.spyOn(api, 'readIssue').mockImplementation(() => new Promise((_, reject) => (answer = reject)));
    await user.click(screen.getByRole('button', { name: 'Start 2 threads' }));
    expect(await screen.findByText('Starting 1 of 2…')).toBeTruthy();
    answer(new Error('gh did not answer within 20s.'));
    expect(await screen.findByText('Starting 2 of 2…')).toBeTruthy();
    await user.click((await sidebar()).getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Open issues' })).toBeNull());
    answer(new Error('the service restarts'));
    expect(
      await screen.findByText(
        /#412 did not start: gh did not answer within 20s\. #398 did not start: the service restarts\./,
      ),
    ).toBeTruthy();
  });

  test('a failed issue that got a Thread elsewhere is no longer named or tried again, and the place comes back', async () => {
    const { user, mock } = await openPage('p1', 'openissues=1', inFolder());
    await user.click(await box(/^#77 /));
    await user.click(await box(/^#412 /));
    await fill(user, composer(), 'Fix this.');
    await user.click(screen.getByRole('button', { name: 'Start 2 threads' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    const sent = prompts(mock).length;

    // Another browser starts it.
    await api.createSession({
      project_id: 'p1',
      provider: 'copilot',
      name: '#77 Private: rotate the signing keys',
      request_id: 'elsewhere',
      issue: { iid: 77, url: 'https://github.com/RandomCodeSpace/unified-agent-manager/issues/77' },
    });
    await (await list()).findByRole('button', { name: 'In a thread, open #77' });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    expect(composer().value).toBe('Fix this.');
    expect(prompts(mock)).toHaveLength(sent);
  });

  test('the draft’s spec step and issue stay behind when issues are ticked, and are there again after', async () => {
    const record = vi.spyOn(api, 'specAction');
    const { user, mock } = await openPage('p1', 'openissues=1&spec=offer&issues=1');
    await user.click(
      within(await screen.findByRole('group', { name: 'Spec tools' })).getByRole('button', { name: 'Use Spec Kit' }),
    );
    const steps = () => screen.findByRole('group', { name: 'Spec steps' });
    await user.click(await within(await steps()).findByRole('button', { name: 'From issue' }));
    await user.type(within(await steps()).getByRole('textbox', { name: 'GitLab issue number or address' }), '#128');
    await user.click(within(await steps()).getByRole('button', { name: 'Read issue' }));
    await screen.findByRole('region', { name: 'GitLab issue #128' });
    await user.click(await box(/^#412 /));
    await user.click(await box(/^#398 /));
    expect(screen.queryByRole('group', { name: 'Spec steps' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start 2 threads' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(2));
    for (const p of prompts(mock)) {
      expect(p.body.text).toMatch(/^Work on this issue/);
      expect(p.body.spec_step).toBeUndefined();
    }
    expect(await steps()).toBeTruthy();
    expect(screen.getByRole('region', { name: 'GitLab issue #128' })).toBeTruthy();
    expect(record).not.toHaveBeenCalled();
  });

  test('at most ten are ticked at once', async () => {
    const { user } = await openPage();
    const issues = await list();
    await issues.findByRole('checkbox', { name: /^#412 / });
    for (const b of issues.getAllByRole('checkbox').slice(0, 10)) await user.click(b);
    expect(screen.getByRole('button', { name: 'Start 10 threads' })).toBeTruthy();
    expect(screen.getByText(/At most 10 at once\./)).toBeTruthy();
    for (const b of issues.getAllByRole('checkbox').slice(10)) expect(b.getAttribute('aria-disabled')).toBe('true');
  });

  test('the owner can put several in the Project folder, and one tick again needs no worktree', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await openPage('p1', 'openissues=1', inFolder());
    await user.click(await box(/^#412 /));
    await user.click(await box(/^#398 /));
    await user.click(await box(/^#398 /));
    expect(screen.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    await user.click(await box(/^#398 /));
    await user.click(screen.getByRole('radio', { name: 'Project folder' }));
    expect(screen.queryByText('Each thread gets its own worktree.')).toBeNull();
    await user.click(await box(/^#391 /));
    expect(screen.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Start 3 threads' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(create.mock.calls.every(([b]) => !b.place)).toBe(true);
  });

  test('/plan starts each in Plan with the issue as its task', async () => {
    const command = vi.spyOn(api, 'command');
    const { user } = await openPage('p3');
    await user.click(await box(/^#12 /));
    await fill(user, composer(), '/plan Find the cause.');
    await user.click(screen.getByRole('button', { name: 'Start thread' }));
    await waitFor(() => expect(command).toHaveBeenCalled());
    expect(command.mock.calls[0][1]).toBe('plan');
    expect(command.mock.calls[0][2]).toMatch(/^Find the cause\.\n\n## GitLab issue #12\n/);
  });

  test('a /plan start whose message was not sent keeps the command in the Thread’s composer', async () => {
    vi.spyOn(api, 'command').mockRejectedValueOnce(new Error('the service restarts'));
    const { user } = await openPage('p3');
    await user.click(await box(/^#12 /));
    await fill(user, composer(), '/plan Find the cause.');
    await user.click(screen.getByRole('button', { name: 'Start thread' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^#12 / })).toBeTruthy();
    await waitFor(() => expect(composer()?.value).toMatch(/^\/plan Find the cause\.\n\n## GitLab issue #12\n/));
  });
});

test('Settings has the switch with the new threads, off by default', async () => {
  const { user } = renderApp('#settings');
  await user.click(await screen.findByRole('button', { name: 'New threads', exact: true }));
  const section = within(await screen.findByRole('region', { name: 'New threads' }));
  const toggle = section.getByRole('switch', { name: 'Open issues on the new thread page' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
});
