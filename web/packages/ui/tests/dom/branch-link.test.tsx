import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { openMenu, openSearch, openTask, sidebar, type User } from './render';

afterEach(() => vi.restoreAllMocks());

const GITHUB_PATH = 'M9 19c';
const GITLAB_PATH = 'M21 14l';

async function editProject(user: User, name: string) {
  const side = await sidebar();
  await user.click(side.getByRole('button', { name: 'Search threads' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: `Edit ${name}` }));
  return within(await screen.findByRole('dialog', { name: /Edit project/ }));
}

const mark = (link: HTMLElement) => link.querySelector('path')?.getAttribute('d') ?? '';

/** The branch's row in the Thread menu: its mark, and the address a press opens. */
async function branchItem(user: User, name: string) {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const item = (await openMenu(user, 'Thread actions')).getByRole('menuitem', { name });
  const svg = item.querySelector('svg')!;
  await user.click(item);
  const [href, target, features] = open.mock.lastCall ?? [];
  open.mockRestore();
  expect(target).toBe('_blank');
  expect(features).toContain('noopener');
  return { svg, mark: svg.querySelector('path')?.getAttribute('d') ?? '', href };
}

test("the Thread menu opens a pushed branch on GitHub, with GitHub's mark", async () => {
  const { user } = await openTask('t3');
  const branch = await branchItem(user, 'Open feat/web-project-defaults-and-sidebar-revamp on the web');
  expect(branch.href).toBe(
    'https://github.com/RandomCodeSpace/unified-agent-manager/tree/feat/web-project-defaults-and-sidebar-revamp',
  );
  expect(branch.mark).toMatch(new RegExp(`^${GITHUB_PATH}`));
});

test('an unpushed branch opens the default branch and says so', async () => {
  const { user } = await openTask('t15');
  const branch = await branchItem(user, 'uam/remove-unused-exports is not pushed: open main');
  expect(branch.href).toBe('https://github.com/RandomCodeSpace/unified-agent-manager/tree/main');
});

test('a Project without a branch link has no branch link', async () => {
  const { user } = await openTask('t6');
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.queryByRole('menuitem', { name: /^(?:Open \S+ on the web|.*is not pushed)/ })).toBeNull();
});

test('a self-hosted GitLab project keeps its mark in Search and the Thread menu', async () => {
  const state = data.seed();
  const project = state.projects.find((p) => p.id === 'p3')!;
  const url = 'https://code.example.com:8443/team/web/notes-site';
  project.web_url = url;
  project.branch_link = `${url}/-/tree/{branch}`;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t8');
  const { dialog } = await openSearch(user);
  const link = dialog.getByRole('link', { name: 'Open notes-site on the web' });
  expect(link.getAttribute('href')).toBe(url);
  expect(mark(link)).toMatch(new RegExp(`^${GITLAB_PATH}`));
  await user.keyboard('{Escape}');
  const menu = await openMenu(user, 'Thread actions');
  expect(mark(menu.getByRole('menuitem', { name: 'Open project on the web' }))).toMatch(new RegExp(`^${GITLAB_PATH}`));
});

test('Edit project detects, refuses and saves the branch link, and the Thread menu follows it', async () => {
  const { user } = await openTask('t8');
  const branch = await branchItem(user, 'Open main on the web');
  expect(branch.href).toBe('https://gitlab.example.com/web/notes-site/-/tree/main');
  expect(branch.mark).toMatch(new RegExp(`^${GITLAB_PATH}`));

  const requests = vi.spyOn(window, 'fetch');
  let dialog = await editProject(user, 'notes-site');
  const field = dialog.getByRole('textbox', { name: 'Branch link' });
  expect(field).toHaveProperty('value', 'https://gitlab.example.com/web/notes-site/-/tree/{branch}');
  expect(dialog.getByText('An https address with {branch} where the branch name goes.')).toBeTruthy();
  await user.clear(field);
  await user.type(field, 'https://code.example.com/notes');
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  expect((await dialog.findByRole('alert')).textContent).toBe(
    'the branch link must contain {branch} exactly once, where the branch name goes',
  );
  await user.click(dialog.getByRole('button', { name: 'Detect from git remote' }));
  await waitFor(() => expect(field).toHaveProperty('value', 'https://github.com/example/notes-site/tree/{branch}'));
  await user.clear(field);
  await user.type(field, 'https://code.example.com/notes/tree/{{branch}');
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Edit project/ })).toBeNull());
  const patch = requests.mock.calls.filter(([, init]) => init?.method === 'PATCH').at(-1);
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({
    name: 'notes-site',
    branch_link: 'https://code.example.com/notes/tree/{branch}',
  });
  const plain = await branchItem(user, 'Open main on the web');
  expect(plain.href).toBe('https://code.example.com/notes/tree/main');
  expect(plain.svg.classList.contains('lucide-external-link')).toBe(true);

  // A rename leaves the link out; clearing it takes the row out of the menu.
  dialog = await editProject(user, 'notes-site');
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Edit project/ })).toBeNull());
  expect(
    JSON.parse(String(requests.mock.calls.filter(([, init]) => init?.method === 'PATCH').at(-1)?.[1]?.body)),
  ).toEqual({ name: 'notes-site' });
  dialog = await editProject(user, 'notes-site');
  await user.clear(dialog.getByRole('textbox', { name: 'Branch link' }));
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.queryByRole('menuitem', { name: 'Open main on the web' })).toBeNull();
  requests.mockRestore();
});

test("Edit project's refusal shows beside Save, outside the scrolling form, so a phone sees it", async () => {
  const { user } = await openTask('t8');
  const dialog = await editProject(user, 'notes-site');
  const field = dialog.getByRole('textbox', { name: 'Branch link' });
  await user.clear(field);
  await user.type(field, 'https://code.example.com/notes');
  const save = dialog.getByRole('button', { name: 'Save' });
  await user.click(save);
  const alert = await dialog.findByRole('alert');
  expect(alert.textContent).toBe('the branch link must contain {branch} exactly once, where the branch name goes');
  expect(alert.closest('form')).toBeNull();
  expect(alert.parentElement).toBe(save.parentElement);
});

test('a Project whose remote gives no link has no Detect from git remote', async () => {
  const state = data.seed();
  state.projects = state.projects.map((p) => (p.id === 'p3' ? { ...p, unavailable: ['detect_link'] } : p));
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t8');
  const dialog = await editProject(user, 'notes-site');
  expect(dialog.getByRole('textbox', { name: 'Branch link' })).toBeTruthy();
  expect(dialog.queryByRole('button', { name: 'Detect from git remote' })).toBeNull();
});

test('Detect from git remote says why when there is no remote', async () => {
  const { user } = await openTask('t6');
  const dialog = await editProject(user, 'dotfiles');
  await user.click(dialog.getByRole('button', { name: 'Detect from git remote' }));
  expect((await dialog.findByRole('alert')).textContent).toBe('git has no origin remote here that uam can read');
  expect(dialog.getByRole('textbox', { name: 'Branch link' })).toHaveProperty('value', '');
});

test('Detect from git remote says whether the link was read from GitLab or built from the origin remote', async () => {
  const { user } = await openTask('t8');
  const dialog = await editProject(user, 'notes-site');
  const field = dialog.getByRole('textbox', { name: 'Branch link' });
  await user.click(dialog.getByRole('button', { name: 'Detect from git remote' }));
  expect(
    await dialog.findByText('An https address with {branch} where the branch name goes. Built from the origin remote.'),
  ).toBeTruthy();
  // Edited, the link no longer comes from the remote, and the hint stops saying so.
  const found = (field as HTMLInputElement).value;
  await user.clear(field);
  await user.type(field, 'https://git.example.org/team/app/-/tree/{{branch}');
  expect(dialog.getByText('An https address with {branch} where the branch name goes.')).toBeTruthy();
  await user.clear(field);
  await user.type(field, found.replaceAll('{', '{{'));
  expect(
    dialog.getByText('An https address with {branch} where the branch name goes. Built from the origin remote.'),
  ).toBeTruthy();
  const fetch = window.fetch;
  const read = vi.spyOn(window, 'fetch').mockImplementation((input, init) =>
    String(input).endsWith('/branch-link/detect')
      ? Promise.resolve(
          new Response(
            JSON.stringify({
              branch_link: 'https://gitlab.example.com:8443/gitlab/web/notes-site/-/tree/{branch}',
              source: 'gitlab',
              gitlab_url: 'https://gitlab.example.com:8443/gitlab/web/notes-site',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
      : fetch(input, init),
  );
  await user.click(dialog.getByRole('button', { name: 'Detect from git remote' }));
  await waitFor(() =>
    expect(field).toHaveProperty('value', 'https://gitlab.example.com:8443/gitlab/web/notes-site/-/tree/{branch}'),
  );
  expect(
    dialog.getByText(
      'An https address with {branch} where the branch name goes. Read from GitLab: https://gitlab.example.com:8443/gitlab/web/notes-site.',
    ),
  ).toBeTruthy();
  read.mockRestore();
});
