import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { editProject, follow, openMenu, openProjects, openSubmenu, openTask, type User } from './render';

afterEach(() => vi.restoreAllMocks());

const GITHUB_PATH = 'M9 19c';
const GITLAB_PATH = 'M21 14l';

const mark = (link: HTMLElement) => link.querySelector('path')?.getAttribute('d') ?? '';

/** The branch's row in the Thread menu: its mark, and the address a press opens. */
async function branchItem(user: User, name: string) {
  await openMenu(user, 'Thread actions');
  const item = (await openSubmenu(user, 'Open on the web')).getByRole('menuitem', { name });
  const svg = item.querySelector('svg')!;
  const went = await follow(user, item);
  expect(went?.target).toBe('_blank');
  expect(went?.rel).toContain('noopener');
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  return { svg, mark: svg.querySelector('path')?.getAttribute('d') ?? '', href: went?.href };
}

test("the Thread menu opens a pushed branch on GitHub, with GitHub's mark", async () => {
  const { user } = await openTask('t3');
  const branch = await branchItem(user, 'Branch feat/web-project-defaults-and-sidebar-revamp');
  expect(branch.href).toBe(
    'https://github.com/RandomCodeSpace/unified-agent-manager/tree/feat/web-project-defaults-and-sidebar-revamp',
  );
  expect(branch.mark).toMatch(new RegExp(`^${GITHUB_PATH}`));
});

test('an unpushed branch opens the default branch and says so', async () => {
  const { user } = await openTask('t15');
  const branch = await branchItem(user, 'Branch main: uam/remove-unused-exports is not pushed');
  expect(branch.href).toBe('https://github.com/RandomCodeSpace/unified-agent-manager/tree/main');
});

test('a Thread with no page on the web has no row for one', async () => {
  const { user } = await openTask('t6');
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.queryByRole('menuitem', { name: /web|is not pushed/ })).toBeNull();
});

test('a self-hosted GitLab project keeps its mark in the projects and the Thread menu', async () => {
  const state = data.seed();
  const project = state.projects.find((p) => p.id === 'p3')!;
  const url = 'https://code.example.com:8443/team/web/notes-site';
  project.web_url = url;
  project.branch_link = `${url}/-/tree/{branch}`;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t8');
  const link = (await openProjects(user)).getByRole('link', { name: 'Open notes-site on the web' });
  expect(link.getAttribute('href')).toBe(url);
  expect(mark(link)).toMatch(new RegExp(`^${GITLAB_PATH}`));
  await user.keyboard('{Escape}');
  // The projects are on Home.
  location.hash = '#task=t8';
  await screen.findByRole('button', { name: 'Thread actions' });
  await openMenu(user, 'Thread actions');
  const web = await openSubmenu(user, 'Open on the web');
  expect(mark(web.getByRole('menuitem', { name: 'Project' }))).toMatch(new RegExp(`^${GITLAB_PATH}`));
});

test('Edit project detects, refuses and saves the branch link, and the Thread menu follows it', async () => {
  const { user } = await openTask('t8');
  const branch = await branchItem(user, 'Branch main');
  expect(branch.href).toBe('https://gitlab.example.com/web/notes-site/-/tree/main');
  expect(branch.mark).toMatch(new RegExp(`^${GITLAB_PATH}`));

  const requests = vi.spyOn(window, 'fetch');
  const patches = () =>
    requests.mock.calls
      .filter(([, init]) => init?.method === 'PATCH')
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown);
  let page = await editProject(user, 'notes-site');
  const field = page.getByRole('textbox', { name: 'Branch link' });
  expect(field).toHaveProperty('value', 'https://gitlab.example.com/web/notes-site/-/tree/{branch}');
  expect(page.getByText('{branch} is the name of the branch.')).toBeTruthy();
  await user.clear(field);
  await user.type(field, 'https://code.example.com/notes{Enter}');
  expect(
    await page.findByText('Not saved: the branch link must contain {branch} exactly once, where the branch name goes'),
  ).toBeTruthy();
  await user.click(page.getByRole('button', { name: 'Detect from git remote' }));
  await waitFor(() => expect(field).toHaveProperty('value', 'https://github.com/example/notes-site/tree/{branch}'));
  await user.clear(field);
  await user.type(field, 'https://code.example.com/notes/tree/{{branch}{Enter}');
  await waitFor(() =>
    expect(patches().at(-1)).toEqual({ branch_link: 'https://code.example.com/notes/tree/{branch}' }),
  );
  await page.findByText('Saved');
  await user.click(page.getByRole('button', { name: 'Close' }));
  const plain = await branchItem(user, 'Branch main');
  expect(plain.href).toBe('https://code.example.com/notes/tree/main');
  expect(plain.svg.classList.contains('lucide-external-link')).toBe(true);

  // A field that is left as it was sends nothing; clearing the link leaves the project alone, which then stands in the menu itself.
  page = await editProject(user, 'notes-site');
  const sent = patches().length;
  await user.click(page.getByRole('textbox', { name: 'Name' }));
  await user.click(page.getByRole('textbox', { name: 'Branch link' }));
  await user.tab();
  expect(patches()).toHaveLength(sent);
  await user.clear(page.getByRole('textbox', { name: 'Branch link' }));
  await user.click(page.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(patches().at(-1)).toEqual({ branch_link: '' }));
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.queryByRole('menuitem', { name: 'Open on the web' })).toBeNull();
  expect(menu.getByRole('menuitem', { name: 'Open project on the web' })).toBeTruthy();
  requests.mockRestore();
});

test('a refused branch link has its reason under the field, and the field names it', async () => {
  const { user } = await openTask('t8');
  const page = await editProject(user, 'notes-site');
  const field = page.getByRole('textbox', { name: 'Branch link' });
  await user.clear(field);
  await user.type(field, 'https://code.example.com/notes{Enter}');
  await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
  const reason = document.getElementById(field.getAttribute('aria-describedby')!.split(' ')[0]);
  expect(reason?.textContent).toBe(
    'Not saved: the branch link must contain {branch} exactly once, where the branch name goes',
  );
});

test('a Project whose remote gives no link has no Detect from git remote', async () => {
  const state = data.seed();
  state.projects = state.projects.map((p) => (p.id === 'p3' ? { ...p, unavailable: ['detect_link'] } : p));
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t8');
  const page = await editProject(user, 'notes-site');
  expect(page.getByRole('textbox', { name: 'Branch link' })).toBeTruthy();
  expect(page.queryByRole('button', { name: 'Detect from git remote' })).toBeNull();
});

test('Detect from git remote says why when there is no remote', async () => {
  const { user } = await openTask('t6');
  const page = await editProject(user, 'dotfiles');
  await user.click(page.getByRole('button', { name: 'Detect from git remote' }));
  expect(await page.findByText('Not saved: git has no origin remote here that uam can read')).toBeTruthy();
  expect(page.getByRole('textbox', { name: 'Branch link' })).toHaveProperty('value', '');
});

test('Detect from git remote says whether the link was read from GitLab or built from the origin remote', async () => {
  const { user } = await openTask('t8');
  const page = await editProject(user, 'notes-site');
  const field = page.getByRole('textbox', { name: 'Branch link' });
  const before = (field as HTMLInputElement).value;
  await user.click(page.getByRole('button', { name: 'Detect from git remote' }));
  expect(await page.findByText('Saved. Built from the origin remote.')).toBeTruthy();
  await user.click(page.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(field).toHaveProperty('value', before));
  await page.findByText('Undone');
  // Edited, the link no longer comes from the remote, and the line stops saying so.
  await user.click(page.getByRole('button', { name: 'Detect from git remote' }));
  expect(await page.findByText('Saved. Built from the origin remote.')).toBeTruthy();
  await user.type(field, '/x');
  expect(page.queryByText(/Built from the origin remote/)).toBeNull();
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
  await user.click(page.getByRole('button', { name: 'Detect from git remote' }));
  await waitFor(() =>
    expect(field).toHaveProperty('value', 'https://gitlab.example.com:8443/gitlab/web/notes-site/-/tree/{branch}'),
  );
  expect(
    await page.findByText('Saved. Read from GitLab: https://gitlab.example.com:8443/gitlab/web/notes-site.'),
  ).toBeTruthy();
  read.mockRestore();
});
