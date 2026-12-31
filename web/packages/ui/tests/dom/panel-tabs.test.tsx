import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished, test, vi } from 'vitest';
import { ApiError, api } from '../../src/api';
import { TabStrip } from '../../src/components/task/TabStrip';
import {
  bringBack,
  closeTab,
  closeTabs,
  fileKey,
  joinTabs,
  openTab,
  recallTabs,
  rememberTabs,
  rememberedTabs,
  setAside,
  showTab,
  NO_PANELS,
  WORK,
  type PanelTab,
} from '../../src/lib/panelTabs';
import type { PreviewTarget } from '../../src/lib/previewContext';
import * as mockData from '../../src/mock/data';
import {
  changedRow,
  composer,
  openChanges,
  openFromColumn,
  openFromMenu,
  openTask,
  openWork,
  tabClose,
  tabLabel,
  tipOf,
  wide,
  withMouse,
  workColumn,
  type User,
} from './render';

const tabs = () => screen.queryAllByRole('tab').map(tabLabel);
const front = () => tabLabel(screen.getByRole('tab', { selected: true }));
/** The panel that shows; one behind it is still there, not drawn. */
const panel = () =>
  within(screen.getByRole('complementary', { name: /^(Changes|Preview|Command output|Published pages)/ }));

function withPages(id = 't1') {
  const state = mockData.seed();
  state.tasks.find((t) => t.id === id)!.artifacts = 1;
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
}

/** The service says how many pages t17 has published. */
const pages = (mock: Awaited<ReturnType<typeof openTask>>['mock'], artifacts: number) => {
  const session = mockData.seed().tasks.find((t) => t.id === 't17')!;
  session.artifacts = artifacts;
  act(() => mock.broadcast('session', { session: { ...session } }));
};

/** Opens the output of a background command from the work column. */
const openOutput = (user: User) => openFromColumn(user, /^Repeat the redraw tests .*background command/);
const OUTPUT = 'go test ./internal/vterm/... -run Redraw -count=200';
const path = 'internal/vterm/redraw_test.go';

/** Opens a changed file whole, from Changes. */
async function openFile(user: User, path: string) {
  if (!screen.queryByRole('complementary', { name: 'Changes' })) await openFromMenu(user, /^Changes/);
  const changes = within(await screen.findByRole('complementary', { name: 'Changes' }));
  await user.click(await changedRow(path));
  await user.click(await changes.findByRole('button', { name: `Open ${path}` }));
  await screen.findByRole('complementary', { name: `Preview ${path.split('/').pop()}` });
}

async function context(user: User) {
  await user.click(composer());
  await user.type(composer(), '/context');
  await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
  await user.keyboard('{Enter}{Enter}');
  await screen.findByRole('region', { name: 'Output of /context' });
}

test('one open thing is a tab beside Work; a second one goes after it, and each comes back as it was', async () => {
  wide();
  const { user } = await openTask('t1');
  await openChanges(user, /^Changes .*3 files\. Show them$/);
  await screen.findByRole('complementary', { name: 'Changes' });
  expect(tabs()).toEqual(['Work', 'Changes']);
  expect(front()).toBe('Changes');
  expect(document.querySelector('.nd-document-tabs')?.getAttribute('data-line')).toBe('none');
  // No other panel goes with it.
  expect(panel().getByRole('button', { name: 'Close changes' })).toBeTruthy();
  await openFile(user, 'internal/vterm/redraw_test.go');
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']);
  expect(front()).toBe('redraw_test.go');
  expect(screen.getByRole('tab', { name: /^Changes/ }).textContent).toBe('Changes 17 added, 1 removed+17−1');
  expect(await tipOf(user, screen.getByRole('tab', { selected: true }))).toBe('internal/vterm/redraw_test.go');
  // The tabs name the panels, and the panel's own controls stand under them.
  expect(panel().queryByRole('heading', { level: 2 })).toBeNull();
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  expect(screen.queryByRole('complementary', { name: /^Preview/ })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Changes/ }));
  expect(panel().getByRole('region', { name: 'internal/vterm/redraw_test.go' })).toBeTruthy();
  expect(panel().getByRole('button', { name: 'Previous file' })).toBeTruthy();
  // A comment that is not written to its end stays, too.
  await user.click((await panel().findAllByRole('button', { name: /^Comment on line/ }))[0]);
  await user.type(panel().getByRole('textbox', { name: /^Comment on line/ }), 'Why twice?');
  await user.click(screen.getByRole('tab', { name: 'redraw_test.go' }));
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  expect(panel().getByRole<HTMLTextAreaElement>('textbox', { name: /^Comment on line/ }).value).toBe('Why twice?');
  // Changes that covered the page does so again.
  await user.click(panel().getByRole('button', { name: 'Expand changes' }));
  await user.click(screen.getByRole('tab', { name: 'redraw_test.go' }));
  expect(document.querySelector('.task-chat[inert]')).toBeNull();
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  expect(panel().getByRole('button', { name: 'Show beside the thread, Esc' })).toBeTruthy();
});

test('the arrow keys go through the tabs; Delete and the × close one, the X closes them all', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  await openFile(user, 'internal/vterm/redraw_test.go');
  await openFile(user, 'internal/vterm/redraw.go');
  await openFromColumn(user, /^Published pages/);
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go', 'redraw.go', 'Published pages']);
  await user.click(screen.getByRole('tab', { name: 'Published pages' }));
  await user.keyboard('{ArrowRight}');
  expect(front()).toBe('Work');
  await user.keyboard('{ArrowRight}');
  expect(front()).toBe('Changes');
  await user.keyboard('{End}{ArrowLeft}');
  expect(front()).toBe('redraw.go');
  // The next one takes its place, and the focus.
  await user.keyboard('{Delete}');
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go', 'Published pages']);
  expect(front()).toBe('Published pages');
  expect(tabLabel(document.activeElement!)).toBe('Published pages');
  // One behind goes with its ×: what shows stays.
  await user.click(tabClose('Changes')!);
  expect(tabs()).toEqual(['Work', 'redraw_test.go', 'Published pages']);
  expect(front()).toBe('Published pages');
  await user.keyboard('{Delete}');
  expect(tabs()).toEqual(['Work', 'redraw_test.go']);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'redraw_test.go' })));
  await openFromColumn(user, /^Published pages/);
  await user.click(panel().getByRole('button', { name: 'Close all tabs' }));
  await waitFor(() => expect(document.querySelector('aside[aria-label^="Preview"]')).toBeNull());
  await waitFor(() => expect(document.querySelector('aside[aria-label="Published pages"]')).toBeNull());
  expect(tabs()).toEqual([]);
});

test('the same thing opens once, and a sixth takes the place of the one not looked at for the longest', async () => {
  wide();
  // An idle Thread, which can run a command, with the files of t1.
  const state = mockData.seed();
  for (const f of state.changes.p1) if (f.by?.includes('t1')) f.by.push('t3');
  state.tasks.find((t) => t.id === 't3')!.artifacts = 1;
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = await openTask('t3');
  await openFile(user, 'internal/vterm/redraw_test.go');
  await openFile(user, 'internal/vterm/redraw.go');
  await openFile(user, '.github/workflows/ci.yml');
  await openFile(user, 'internal/vterm/redraw_test.go');
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go', 'redraw.go', 'ci.yml']);
  expect(front()).toBe('redraw_test.go');
  await openFromColumn(user, /^Published pages/);
  // Work is none of the five.
  expect(tabs()).toHaveLength(6);
  await context(user);
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go', '/context', 'ci.yml', 'Published pages']);
});

test('the tabs belong to their thread: another one has its own, and going back finds them', async () => {
  wide();
  withPages('t3');
  const { user } = await openTask('t1');
  await openFile(user, 'internal/vterm/redraw_test.go');
  const title = screen.getByRole('heading', { level: 1 }).textContent;
  window.location.hash = '#task=t3';
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe(title));
  await waitFor(() => expect(tabs()).toEqual([]));
  expect(document.querySelector('aside[aria-label="Changes"]')).toBeNull();
  await openFromColumn(user, /^Published pages/);
  window.location.hash = '#task=t1';
  await waitFor(() => expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']));
  expect(front()).toBe('redraw_test.go');
  // It came back by itself: the focus is not the panel's.
  expect(document.activeElement?.closest('aside[aria-label^="Preview"]') ?? null).toBeNull();
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  expect(await panel().findByRole('region', { name: 'internal/vterm/redraw_test.go' })).toBeTruthy();
});

/** The rows of the work column, wherever they stand: in the column, or in the panel under its tab. */
const rows = () => document.querySelector('[data-work-column]');
const columnShown = () => !!rows() && !rows()!.closest('[hidden], [inert]');

test('what opens from the work column stands beside what was open; its button goes between Work and the last tab', async () => {
  wide();
  const { user } = await openTask('t1');
  const button = await screen.findByRole('button', { name: 'Work column' });
  /** A press closes the button's tip: the pointer comes back for it. */
  const tip = async (text: string) => {
    await user.unhover(button);
    await user.hover(button);
    await screen.findByText(text);
  };
  await openChanges(user, /^Changes .*3 files\. Show them$/);
  await screen.findByRole('complementary', { name: 'Changes' });
  expect(columnShown()).toBe(false);
  await user.click(button);
  expect(columnShown()).toBe(true);
  expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();
  await tip('Back to the open panel');
  await user.click(workColumn().getByRole('button', { name: /^Repeat the redraw tests .*background command/ }));
  await screen.findByRole('complementary', { name: 'Command output' });
  expect(tabs()).toEqual(['Work', 'Changes', OUTPUT]);
  expect(front()).toBe(OUTPUT);
  // What opened it is behind the panel: its tab has the focus, not a button that closes something on Enter.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { selected: true })));
  await user.keyboard('{Enter}');
  expect(tabs()).toEqual(['Work', 'Changes', OUTPUT]);

  await user.click(button);
  expect(columnShown()).toBe(true);
  expect(front()).toBe('Work');
  await tip('Back to 2 open tabs');
  await user.click(button);
  expect(columnShown()).toBe(false);
  expect(front()).toMatch(/^go test/);
  expect(document.activeElement).toBe(button);
  // The count line shows the column too; the same thing from there comes to the front.
  await user.click(await screen.findByRole('button', { name: /^Changes, .*Show them$/ }));
  expect(columnShown()).toBe(true);
  await user.click(workColumn().getByRole('button', { name: /^Changes .*3 files\. Show them$/ }));
  expect(tabs()).toHaveLength(3);
  expect(front()).toBe('Changes');
  // With the last tab the column is back, and its button closes it as before.
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  await user.keyboard('{Delete}');
  await user.click(await screen.findByRole('button', { name: 'Close command output' }));
  await waitFor(() => expect(columnShown()).toBe(true));
  await waitFor(() => expect(tabs()).toEqual([]));
  await user.click(button);
  expect(columnShown()).toBe(false);
});

/** What holds those rows: the column beside the conversation, or the panel. */
const work = () => rows()!.closest<HTMLElement>('aside')!;
/** The rows stand in the panel, with its width and its edge. */
const wideWork = () => work() !== null && work().parentElement!.hasAttribute('data-open');

test('Work is the first tab, with the count of the todos and no ×; its rows open beside it, and the last × gives the column back', async () => {
  wide();
  const { user } = await openTask('t8');
  await screen.findByRole('button', { name: 'Work column' });
  expect(wideWork()).toBe(false);
  expect(screen.queryByRole('tablist')).toBeNull();
  const done = workColumn().getByRole('button', { name: '3 done' });
  await user.click(done);
  await openChanges(user, /^Changes .*Show them$/);
  await screen.findByRole('complementary', { name: 'Changes' });
  const tab = () => screen.getByRole('tab', { name: /^Work/ });
  expect(tabs()).toEqual(['Work', 'Changes']);
  expect(tab().textContent).toBe('Work 3/8');
  expect(await tipOf(user, tab())).toBe('Todos 3 of 8');
  expect(tabClose('Work')).toBeNull();
  expect(tab().getAttribute('aria-keyshortcuts')).toBeNull();

  // The same rows, as wide as a panel, with the panels' edge; Delete closes nothing there.
  await user.click(tab());
  expect(document.activeElement).toBe(tab());
  expect(wideWork()).toBe(true);
  expect(within(work()).getByRole('separator', { name: 'Work' })).toBeTruthy();
  expect(workColumn().getByRole('button', { name: '3 done' })).toBe(done);
  expect(done.getAttribute('aria-expanded')).toBe('true');
  await user.keyboard('{Delete}');
  expect(tabs()).toEqual(['Work', 'Changes']);

  // A file from its rows is a tab after it, and Work is one press away.
  await user.click(
    within(workColumn().getByRole('region', { name: 'Changes' })).getByRole('button', { name: /post\.html/ }),
  );
  expect(front()).toBe('Changes');
  expect((await changedRow('templates/post.html')).getAttribute('aria-current')).toBe('true');
  await openFile(user, 'templates/post.html');
  expect(tabs()).toEqual(['Work', 'Changes', 'post.html']);
  expect(front()).toBe('post.html');
  await user.click(tab());
  await user.keyboard('{End}');
  expect(front()).toBe('post.html');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'post.html' }));

  // One that closes behind Work leaves it in front, with the focus; the last one gives the narrow column back.
  await user.click(tab());
  await user.click(tabClose('Changes')!);
  expect(front()).toBe('Work');
  expect(document.activeElement).toBe(tab());
  await user.click(tabClose('post.html')!);
  expect(tabs()).toEqual([]);
  expect(columnShown()).toBe(true);
  expect(wideWork()).toBe(false);
  await waitFor(() => expect(work().contains(document.activeElement)).toBe(true));
});

test('the X and Esc of Work close the other tabs, and the column is there', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await user.click(screen.getByRole('tab', { name: /^Work/ }));
  await user.click(within(work()).getByRole('button', { name: 'Close all tabs' }));
  expect(tabs()).toEqual([]);
  expect(columnShown()).toBe(true);
  await openChanges(user);
  await user.click(await screen.findByRole('tab', { name: /^Work/ }));
  expect(within(work()).getByRole('button', { name: 'Close the open panel' })).toBeTruthy();
  await user.keyboard('{Escape}');
  expect(tabs()).toEqual([]);
  expect(columnShown()).toBe(true);
  expect(rememberedTabs.has('t1')).toBe(false);
});

test('a closed column is a tab beside open panels all the same, and stays closed after them', async () => {
  wide();
  localStorage.setItem('uam.workColumn', 'false');
  const { user } = await openTask('t1');
  const button = await screen.findByRole('button', { name: 'Work column' });
  expect(columnShown()).toBe(false);
  await openFile(user, path);
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']);
  await user.click(button);
  expect(front()).toBe('Work');
  await user.click(button);
  expect(front()).toBe('redraw_test.go');
  // The count line brings the tab to the front too.
  await user.click(await screen.findByRole('button', { name: /^Changes, .*Show them$/ }));
  expect(front()).toBe('Work');
  await user.click(within(work()).getByRole('button', { name: 'Close all tabs' }));
  await waitFor(() => expect(rows()).toBeNull());
  expect(localStorage.getItem('uam.workColumn')).toBe('false');
});

test('without anything to show there is no Work tab, and as its last thing goes a panel is in front again', async () => {
  wide();
  const { user, unmount } = await openTask('t17');
  await openFromMenu(user, /^Changes/);
  expect(await screen.findByRole('heading', { name: 'Changes', level: 2 })).toBeTruthy();
  expect(tabs()).toEqual([]);
  unmount();

  // Its page is all that Work has.
  withPages('t17');
  const again = await openTask('t17');
  await openFromColumn(again.user, /^Published pages/);
  await again.user.click(await screen.findByRole('tab', { name: /^Work/ }));
  expect(columnShown()).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Work/ }));
  pages(again.mock, 0);
  const shown = await screen.findByRole('complementary', { name: 'Published pages' });
  expect(tabs()).toEqual([]);
  // The focus went with Work: the panel has it, as it has no tab.
  const closes = () => within(shown).getByRole('button', { name: 'Close published pages' });
  await waitFor(() => expect(document.activeElement).toBe(closes()));
  // With its tab, too.
  pages(again.mock, 1);
  await again.user.click(await screen.findByRole('tab', { name: 'Published pages' }));
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Published pages' }));
  pages(again.mock, 0);
  await waitFor(() => expect(tabs()).toEqual([]));
  await waitFor(() => expect(document.activeElement).toBe(closes()));
  // Of two tabs the one in front has it; a focus elsewhere stays there.
  await openFromMenu(again.user, /^Changes/);
  pages(again.mock, 1);
  await again.user.click(await screen.findByRole('tab', { name: /^Work/ }));
  pages(again.mock, 0);
  await waitFor(() => expect(tabs()).toEqual(['Published pages', 'Changes']));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Changes/ })));
  pages(again.mock, 1);
  await again.user.click(await screen.findByRole('tab', { name: /^Work/ }));
  act(() => screen.getByRole('button', { name: 'Thread actions' }).focus());
  pages(again.mock, 0);
  await waitFor(() => expect(tabs()).toEqual(['Published pages', 'Changes']));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thread actions' }));
});

test('a thread left at its Work tab comes back at a panel when Work has nothing to show', async () => {
  wide();
  withPages('t17');
  const { user, mock } = await openTask('t17');
  const atWork = async () => {
    await user.click(await screen.findByRole('tab', { name: /^Work/ }));
    expect(columnShown()).toBe(true);
  };
  await openFromColumn(user, /^Published pages/);
  await atWork();
  await goTo('t3');
  pages(mock, 0);
  await goTo('t17');
  expect(await screen.findByRole('complementary', { name: 'Published pages' })).toBeTruthy();
  // So does a window that was narrow meanwhile.
  pages(mock, 1);
  await atWork();
  resize(1000);
  await waitFor(() => expect(columnShown()).toBe(false));
  pages(mock, 0);
  resize();
  expect(await screen.findByRole('complementary', { name: 'Published pages' })).toBeTruthy();
});

test('a thread left at its Work tab comes back at it, with the tabs beside it', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, 'internal/vterm/redraw_test.go');
  await user.click(screen.getByRole('button', { name: 'Work column' }));
  const title = screen.getByRole('heading', { level: 1 }).textContent;
  window.location.hash = '#task=t3';
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe(title));
  window.location.hash = '#task=t1';
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
  await waitFor(() => expect(columnShown()).toBe(true));
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']);
  expect(front()).toBe('Work');
  await user.click(screen.getByRole('button', { name: 'Work column' }));
  expect(front()).toBe('redraw_test.go');
});

test('an image opens over the page, and the panel under it stays', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, 'internal/vterm/redraw_test.go');
  await user.click(screen.getByRole('button', { name: 'Open attach-flow.png' }));
  const viewer = await screen.findByRole('dialog', { name: /attach-flow\.png/ });
  await user.click(within(viewer).getByRole('button', { name: /^Close/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Open attach-flow.png');
});

test('an image of Changes is asked for as well, as its answer alone says where it is, or over the page that it is gone', async () => {
  wide();
  const path = 'docs/shot.png';
  const file = { path, status: 'added', additions: 0, deletions: 0, digest: '1' } as const;
  vi.spyOn(api, 'changes').mockResolvedValue({ scope: 'task', label: '', supported: true, files: [file] });
  vi.spyOn(api, 'changeFile').mockResolvedValue({ path, additions: 0, deletions: 0, binary: true });
  const read = vi.spyOn(api, 'filePreview');
  read.mockResolvedValue({ mime: 'image/png', kind: 'image', size: 3, fromProject: 'removed' });
  onTestFinished(() => void vi.restoreAllMocks());
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  const changes = within(await screen.findByRole('complementary', { name: 'Changes' }));
  await user.click(await changes.findByRole('button', { name: `Open ${path}` }));
  const viewer = within(await screen.findByRole('dialog', { name: 'shot.png' }));
  expect(await viewer.findByText(/^From the project's folder\./)).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
  await user.click(viewer.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  read.mockRejectedValue(new ApiError(404, 'It is gone.'));
  await user.click(changes.getByRole('button', { name: `Open ${path}` }));
  const again = within(await screen.findByRole('dialog', { name: 'shot.png' }));
  expect(await again.findByText('It is gone.')).toBeTruthy();
  expect(again.queryByRole('img')).toBeNull();
  // It is no second panel beside the tabs.
  expect([...document.querySelectorAll('aside')].map((el) => el.getAttribute('aria-label'))).not.toContain(
    'Preview shot.png',
  );
});

test('a narrow window has no tabs: the last sheet shows, and it closes alone', async () => {
  const { user } = await openTask('t1');
  await openWork(user);
  await screen.findByRole('dialog', { name: 'Work' });
  expect(tabs()).toEqual([]);
  await user.click(workColumn().getByRole('button', { name: /^Changes .*3 files\. Show them$/ }));
  const changes = within(await screen.findByRole('dialog', { name: 'Changes' }));
  await user.click(await changes.findByRole('button', { name: 'Open .github/workflows/ci.yml' }));
  const file = await screen.findByRole('dialog', { name: 'Preview ci.yml' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
  expect(tabs()).toEqual([]);
  await user.click(within(file).getByRole('button', { name: 'Close preview' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^Comment on line/ });

/** Opens Changes on a file and writes a comment there that is not added. */
async function writeComment(user: User) {
  await openFromMenu(user, /^Changes/);
  const changes = within(await screen.findByRole('complementary', { name: 'Changes' }));
  await user.click(await changedRow(path));
  await user.click((await changes.findAllByRole('button', { name: /^Comment on line/ }))[1]);
  expect(document.activeElement).toBe(box());
  await user.type(box(), 'Why twice?');
  return box().getAttribute('aria-label')!;
}

/** The comment is where it was, in its file, and did not take the focus. The place in the diff needs a real page: workspace-changes-large.spec.ts. */
async function commentBack(line: string) {
  await waitFor(() => expect(box().value).toBe('Why twice?'));
  expect(box().getAttribute('aria-label')).toBe(line);
  expect(document.activeElement).not.toBe(box());
}

async function goTo(id: string) {
  const title = screen.getByRole('heading', { level: 1 }).textContent;
  window.location.hash = `#task=${id}`;
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe(title));
}

/** The width of the window changes while the page is open. happy-dom tells a media query of it from the second resize on. */
const resize = (width?: number) =>
  act(() => {
    window.dispatchEvent(new Event('resize'));
    wide(width);
    window.dispatchEvent(new Event('resize'));
  });

/** t1 has published a page. */
test.each([
  ['beside the conversation', undefined],
  ['over it', 1000],
])('the versions of a published page share one panel %s, which gives the focus back to its card', async (_, width) => {
  wide(width);
  withPages();
  const version = (n: number) => ({
    version: n,
    at: '2026-11-26T10:00:00Z',
    entry: 'index.html',
    files: 1,
    bytes: 9,
    call_id: `publish-${n}`,
  });
  const site = { id: 'site', title: 'Demo site', source: 'site', versions: [version(1), version(2)] };
  vi.spyOn(api, 'artifacts').mockResolvedValue([site]);
  vi.spyOn(api, 'filePreview').mockResolvedValue({ kind: 'html', stamp: '1', size: 9 } as never);
  const { mock, user } = await openTask('t1');
  const tool = { name: 'uam_publish', status: 'completed' };
  mock.broadcast('item', {
    session_id: 't1',
    append: true,
    item: { id: 'publish-2', kind: 'tool', time: new Date().toISOString(), tool },
  });
  const open = await screen.findByRole('button', { name: 'Open Demo site, version 2' });
  await user.click(open);
  await user.click(await screen.findByRole('button', { name: 'Version 2, choose another' }));
  await user.click(await screen.findByRole('menuitemradio', { name: /^Version 1/ }));
  // The keyboard stays at the menu of the versions.
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Version 1, choose another' })),
  );
  expect((await screen.findByTitle('Preview Demo site')).getAttribute('src')).toMatch(/\/v\/1\/$/);
  if (width === undefined) {
    // Its tab has the title, and says which version it is.
    await openOutput(user);
    expect(tabs()).toEqual(['Work', 'Demo site', OUTPUT]);
    expect(await tipOf(user, screen.getByRole('tab', { name: 'Demo site' }))).toBe('Demo site, version 1');
    await user.click(screen.getByRole('tab', { name: 'Demo site' }));
  }
  await user.click(screen.getByRole('button', { name: /^Close (preview|all tabs)$/ }));
  await waitFor(() => expect(document.activeElement).toBe(open));
});

test('Esc in the composer leaves every panel open; from inside one it closes them', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  await openFile(user, path);
  for (const open of [() => openOutput(user), () => openFromColumn(user, /^Published pages/)]) {
    await open();
    const all = tabs();
    await user.click(composer());
    await user.keyboard('{Escape}');
    expect(tabs()).toEqual(all);
  }
  await user.click(screen.getByRole('tab', { selected: true }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(tabs()).toEqual([]));
});

test('a panel from the work column takes the focus, and gives it back to its row as it closes', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  await openFromColumn(user, /^Published pages/);
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Close published pages'));
  await user.click(screen.getByRole('button', { name: 'Close published pages' }));
  await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Published pages/));
});

test('each tab leads to its panel, which has its name', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('complementary', { name: 'Changes' });
  await openFile(user, path);
  for (const name of ['redraw_test.go', 'Work', 'Changes']) {
    await user.click(screen.getAllByRole('tab').find((tab) => tabLabel(tab) === name)!);
    const shown = await screen.findByRole('tabpanel', { name: new RegExp(`^${name}`) });
    // No other tab names a panel, as that one can be out of the page.
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-controls'))).toEqual(
      tabs().map((label) => (label === name ? shown.id : null)),
    );
  }
});

test('a comment that is being written stays when a sixth tab takes the place of Changes, and while other files show', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  const line = await writeComment(user);
  await user.click(panel().getByRole('button', { name: 'Previous file' }));
  expect(screen.queryByRole('textbox', { name: /^Comment on/ })).toBeNull();
  const next = panel().getByRole('button', { name: 'Next file' });
  await user.click(next);
  await waitFor(() => expect(box().value).toBe('Why twice?'));
  expect(document.activeElement).toBe(next);
  for (const name of [path, 'internal/vterm/redraw.go', '.github/workflows/ci.yml']) await openFile(user, name);
  await openFromMenu(user, /^Changes/);
  await user.click(await changedRow(path));
  await openFromColumn(user, /^Published pages/);
  for (const tab of tabs().slice(2)) await user.click(screen.getByRole('tab', { name: tab! }));
  await user.click(screen.getByRole('button', { name: 'Work column' }));
  await user.click(workColumn().getByRole('button', { name: /^Repeat the redraw tests .*background command/ }));
  await waitFor(() => expect(tabs()).not.toContain('Changes'));
  await openFromMenu(user, /^Changes/);
  await commentBack(line);
  // Once it is added there is no draft any more.
  await user.click(screen.getByRole('button', { name: 'Add comment' }));
  expect(JSON.parse(localStorage.getItem('uam.review.t1')!)).toMatchObject({
    comments: [{ path, body: 'Why twice?' }],
  });
  expect(localStorage.getItem('uam.review.t1')).not.toContain('draft');
});

test('Comment on a change of the open file opens its box in Changes, with what was written there, and only when asked', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  const ask = async () => {
    await user.click(screen.getByRole('tab', { name: 'redraw_test.go' }));
    await user.click(await panel().findByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(box()).toBeTruthy());
  };
  await ask();
  await waitFor(() => expect(document.activeElement).toBe(box()));
  await user.type(box(), 'Here');
  await ask();
  expect(box().value).toBe('Here');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('textbox', { name: /^Comment on/ })).toBeNull();
  // Changes is drawn anew, on the same file.
  await user.click(screen.getByRole('tab', { name: 'redraw_test.go' }));
  resize(1000);
  await screen.findByRole('dialog', { name: 'Preview redraw_test.go' });
  resize();
  await user.click(await screen.findByRole('tab', { name: /^Changes/ }));
  await panel().findAllByRole('button', { name: /^Comment on line/ });
  expect(screen.queryByRole('textbox', { name: /^Comment on/ })).toBeNull();
});

test('another thread and back: the comment and its file are there', async () => {
  wide();
  const { user } = await openTask('t1');
  const line = await writeComment(user);
  await goTo('t3');
  await waitFor(() => expect(document.querySelector('aside[aria-label="Changes"]')).toBeNull());
  await goTo('t1');
  await screen.findByRole('complementary', { name: 'Changes' });
  await commentBack(line);
});

test('a window that is narrow for a while keeps the tabs, the comment and the places', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  const line = await writeComment(user);
  await user.click(await panel().findByRole('button', { name: `Open ${path}` }));
  await screen.findByRole('complementary', { name: /^Preview/ });
  resize(1000);
  await screen.findByRole('dialog', { name: 'Preview redraw_test.go' });
  expect(document.querySelector('aside[aria-label="Changes"]')).toBeNull();
  resize();
  await waitFor(() => expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']));
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  await commentBack(line);
  // A visit in a narrow window shows no sheet, and forgets nothing.
  await goTo('t3');
  resize(1000);
  await goTo('t1');
  expect(screen.queryByRole('dialog')).toBeNull();
  await goTo('t3');
  resize();
  await goTo('t1');
  await waitFor(() => expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']));
  // It grows wide on the thread itself, with another sheet open: that one is in front of what was there.
  await goTo('t3');
  resize(1000);
  await goTo('t1');
  await user.click(await (await openWork(user)).findByRole('button', { name: /^Published pages/ }));
  await screen.findByRole('dialog', { name: 'Published pages' });
  resize();
  await waitFor(() => expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go', 'Published pages']));
  expect(front()).toBe('Published pages');
  // What the reader closes in a narrow window stays closed, and only that.
  resize(1000);
  await user.click(
    within(await screen.findByRole('dialog', { name: 'Published pages' })).getByRole('button', { name: /^Close/ }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  resize();
  await waitFor(() => expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']));
});

test('what a narrow window opens one after the other takes no place of the tabs that a wide one had', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await openFile(user, 'internal/vterm/redraw.go');
  await openFromColumn(user, /^Published pages/);
  await openOutput(user);
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  const all = ['Work', 'Changes', 'redraw_test.go', 'redraw.go', 'Published pages', OUTPUT];
  expect(tabs()).toEqual(all);
  resize(1000);
  const sheet = async (name: string) => within(await screen.findByRole('dialog', { name }));
  const open = async (name: string) => {
    const changes = await sheet('Changes');
    await user.click(await changedRow(name));
    await user.click(await changes.findByRole('button', { name: `Open ${name}` }));
    return sheet(`Preview ${name.split('/').pop()}`);
  };
  const ci = '.github/workflows/ci.yml';
  await user.click(await (await open(ci)).findByRole('button', { name: 'Back to Changes' }));
  const again = await open(ci);
  await user.click(again.getByRole('button', { name: 'Close preview' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  resize();
  await waitFor(() => expect(tabs()).toEqual(all));
});

test('on a phone one Back closes the panel that shows, with nothing in its place and no entry left in the history', async () => {
  wide(390);
  const entries = () => (history.state as { ndPopups?: { depth: number } } | null)?.ndPopups?.depth ?? 0;
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query.includes('pointer: coarse')
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : media(query),
  );
  // happy-dom goes nowhere in its history. A browser lands a little later.
  vi.spyOn(history, 'go').mockImplementation((by = 0) => {
    setTimeout(() => {
      const left = entries() + by;
      history.replaceState(left > 0 ? { ndPopups: { depth: left, href: location.href, scroll: 'auto' } } : null, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '');
  });
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('dialog', { name: 'Changes' });
  await user.click(await changedRow(path));
  // The sheet, and the step back to its list.
  await waitFor(() => expect(entries()).toBe(2));
  await user.click(await screen.findByRole('button', { name: `Open ${path}` }));
  await screen.findByRole('dialog', { name: 'Preview redraw_test.go' });
  await waitFor(() => expect(entries()).toBe(1));
  const thread = window.location.hash;
  act(() => history.go(-1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(entries()).toBe(0));
  expect(window.location.hash).toBe(thread);
});

test('Close all tabs of a file that was opened inside another panel leaves the focus on the conversation', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await user.click(panel().getByRole('button', { name: 'Close all tabs' }));
  expect(document.activeElement?.contains(document.querySelector('[role="log"]'))).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
  await waitFor(() => expect(document.querySelector('aside[aria-label^="Preview"]')).toBeNull());
  await act(async () => {});
  expect(document.activeElement).not.toBe(document.body);
  // Changes that a button of the file opened gives the focus to where it opens from elsewhere, not to that button.
  await openFile(user, path);
  await user.click(await panel().findByRole('button', { name: 'Comment' }));
  await screen.findByRole('complementary', { name: 'Changes' });
  await user.click(panel().getByRole('button', { name: 'Close all tabs' }));
  await waitFor(() => expect(document.querySelector('[data-panels]')).toBeNull());
  await waitFor(() => expect(document.activeElement?.id).toMatch(/^(changes-link|thread-actions)$/));
});

test('an image of the temporary folder opens over the page, asked for by its click, and gives the focus back', async () => {
  wide();
  const shot = '/tmp/shot.png';
  const grant = { id: 'g1', url: '/grant/shot.png', name: 'shot.png', mime: 'image/png', size: 3, expires_at: '' };
  let come = () => {};
  const asked = vi.spyOn(api, 'createFileGrant').mockReturnValue(new Promise((r) => (come = () => r(grant as never))));
  const ended = vi.spyOn(api, 'revokeFileGrant').mockResolvedValue(undefined as never);
  onTestFinished(() => void vi.restoreAllMocks());
  const real = api.meta.bind(api);
  vi.spyOn(api, 'meta').mockImplementation(async (...of) => ({ ...(await real(...of)), temp_root: '/tmp' }));
  const { mock, user } = await openTask('t1');
  await openFile(user, path);
  vi.spyOn(api, 'filePreview').mockResolvedValue({ mime: 'image/png', kind: 'image', size: 3 });
  act(() =>
    mock.broadcast('item', {
      session_id: 't1',
      item: { id: 'shot', kind: 'assistant', time: new Date().toISOString(), text: `See \`${shot}\`.` },
    }),
  );
  const link = await screen.findByRole('button', { name: `Open temporary file ${shot}` });
  expect(asked).not.toHaveBeenCalled();
  await user.click(link);
  const viewer = within(await screen.findByRole('dialog', { name: 'shot.png' }));
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(3);
  await act(async () => come());
  expect((await viewer.findByRole('img', { name: 'shot.png' })).getAttribute('src')).toBe('/grant/shot.png');
  expect(viewer.getByText(/^This file's contents can change\./)).toBeTruthy();
  await user.click(viewer.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(tabs()).toEqual(['Work', 'Changes', 'redraw_test.go']);
  expect(document.activeElement).toBe(link);
  await waitFor(() => expect(ended).toHaveBeenCalledWith('t1', 'g1'));
});

test('a deleted thread takes its tabs with it', async () => {
  wide();
  const { mock, user } = await openTask('t1');
  await openFile(user, path);
  await goTo('t3');
  expect(rememberedTabs.has('t1')).toBe(true);
  act(() => mock.broadcast('session_removed', { session_id: 't1' }));
  await waitFor(() => expect(rememberedTabs.has('t1')).toBe(false));
});

const file = (target: Partial<PreviewTarget>): PanelTab => {
  const full = { name: 'a.go', ...target } as PreviewTarget;
  return { kind: 'file', key: fileKey(full), target: full, opener: null, place: { top: 0 } };
};
/** The row of `open`, the last in front. */
function strip(open: PanelTab[]) {
  const close = vi.fn();
  render(<TabStrip id="t" tabs={open} front={open.at(-1)!.key} changes={null} onShow={() => {}} onClose={close} />);
  return close;
}
/** What the tip of each tab says. */
async function tips() {
  const user = withMouse(userEvent.setup());
  const said: (string | null)[] = [];
  for (const tab of screen.getAllByRole('tab')) said.push(await tipOf(user, tab));
  return said;
}
const output = (id: string): PanelTab => ({
  kind: 'output',
  key: 'output:/context',
  output: { id, name: 'context', text: id, markdown: false },
  place: { top: 0 },
});

test('an open file keeps its place unless the link names a line; a new run of a command shows its own output', () => {
  const first = file({ url: '/f/a.go', path: 'a.go' });
  const one = openTab(openTab(NO_PANELS, output('1')), first);
  expect(openTab(one, file({ url: '/f/a.go', path: 'a.go' })).tabs[1]).toBe(first);
  const line = openTab(one, file({ url: '/f/a.go#L9', path: 'a.go' }));
  expect(line.tabs).toHaveLength(2);
  expect(line.tabs[1]).toMatchObject({ target: { url: '/f/a.go#L9' } });
  expect(openTab(one, output('1')).tabs[0]).toBe(one.tabs[0]);
  expect(openTab(one, output('2')).tabs[0]).toMatchObject({ output: { id: '2' } });
  // It goes there from where the reader is, a temporary file too, which names its line apart.
  const temp = { url: undefined, tempPath: '/tmp/a.log' };
  const log = openTab(one, file(temp));
  log.tabs[2].place.top = 300;
  expect(openTab(log, file(temp)).tabs[2]).toBe(log.tabs[2]);
  const cited = openTab(log, file({ ...temp, hash: '#L9' }));
  expect(cited.tabs).toHaveLength(3);
  expect(cited.tabs[2]).toMatchObject({ target: { hash: '#L9' }, place: { top: 300, held: false } });
  // The folders are one tab, which goes from one to the next.
  const folder = openTab(one, file({ url: undefined, folder: 'src' }));
  expect(openTab(folder, file({ url: undefined, folder: 'src' })).tabs[2]).toBe(folder.tabs[2]);
  expect(openTab(folder, file({ url: undefined, folder: '' })).tabs[2]).toMatchObject({ target: { folder: '' } });
});

test('two files with one path in two projects are two tabs, told apart by the project', async () => {
  const own = file({ url: '/f/README.md', path: 'README.md', name: 'README.md', description: 'README.md' });
  const url = '/f/README.md?project=shop';
  const other = file({ url, name: 'README.md', description: 'README.md', badge: 'Shop', alone: true });
  const state = openTab(openTab(NO_PANELS, own), other);
  expect(openTab(state, file({ url: `${url}#L4`, name: 'README.md', badge: 'Shop' })).tabs).toHaveLength(2);
  strip(state.tabs);
  expect(tabs()).toEqual(['README.md', 'Shop/README.md']);
  expect(await tips()).toEqual(['README.md', 'Shop/README.md']);
});

test('files with one name show the shortest end of their paths that tells them apart; the tip has the whole path', async () => {
  const at = (path: string) => file({ path, name: path.split('/').pop(), description: path });
  const paths = ['src/components/Button/index.tsx', 'src/components/Card/index.tsx', 'src/components/Card/card.tsx'];
  strip(paths.map(at));
  expect(tabs()).toEqual(['Button/index.tsx', 'Card/index.tsx', 'card.tsx']);
  expect(await tips()).toEqual(paths);
});

test('the row is a list of tabs and nothing else to a screen reader; a tab says how it is closed', () => {
  const close = strip([file({ path: 'a.go', name: 'a.go' }), file({ path: 'b.go', name: 'b.go' })]);
  const list = within(screen.getByRole('tablist', { name: 'Open panels' }));
  expect(list.getAllByRole('tab')).toHaveLength(2);
  expect(list.queryAllByRole('button')).toEqual([]);
  const [first] = list.getAllByRole('tab');
  const said = document.getElementById(first.getAttribute('aria-describedby') ?? '');
  expect(said?.textContent).toBe('Delete closes this tab');
  fireEvent.click(tabClose('b.go')!);
  expect(close).toHaveBeenCalledExactlyOnceWith('file:b.go');
});

test('a closed panel takes no more changes, and what opens next starts its own row', () => {
  const open = openTab(openTab(NO_PANELS, output('1')), file({ path: 'a.go' }));
  const closed = closeTabs(open);
  expect(closeTabs(closed)).toBe(closed);
  expect(closeTab(closed, 'file:a.go')).toBe(closed);
  expect(showTab(closed, 'file:a.go')).toBe(closed);
  expect(closeTab(open, 'file:gone')).toBe(open);
  expect(openTab(closed, file({ path: 'b.go' })).tabs).toHaveLength(1);
  // Set aside, they stay for what opens next, and one that goes meanwhile leaves the rest there.
  const aside = setAside(open);
  expect(aside.active).toBeNull();
  expect(setAside(aside)).toBe(aside);
  expect(openTab(aside, file({ path: 'b.go' })).tabs).toHaveLength(3);
  expect(bringBack(closeTab(aside, 'file:a.go'))).toMatchObject({ active: 'output:/context', aside: false });
  expect(closeTab(closeTab(aside, 'file:a.go'), 'output:/context')).toBe(NO_PANELS);
  expect(bringBack(open)).toBe(open);
  expect(showTab(open, WORK)).toMatchObject({ active: null, aside: true, focus: 'tab' });
  expect(showTab(aside, 'file:a.go')).toMatchObject({ active: 'file:a.go', aside: false });
  expect(closeTab(open, WORK)).toBe(open);
  expect(closeTabs(aside)).toBe(NO_PANELS);
  // The last tab at the right gives way to the one before it.
  expect(closeTab(open, 'file:a.go').active).toBe('output:/context');
});

test('the tabs of a thread are kept without the page elements that opened them, and those of 32 threads at most', () => {
  const opened = openTab(NO_PANELS, { ...file({ path: 'a.go' }), opener: document.createElement('a') } as PanelTab);
  for (let i = 0; i < 40; i++) rememberTabs(`t${i}`, opened);
  expect([...rememberedTabs.keys()]).toEqual(Array.from({ length: 32 }, (_, i) => `t${i + 8}`));
  expect(recallTabs('t39').tabs[0]).toMatchObject({ key: 'file:a.go', opener: null });
  // A closed panel leaves nothing to keep.
  rememberTabs('t39', closeTabs(opened));
  expect(rememberedTabs.has('t39')).toBe(false);
});

test('what a wide window had stands behind what shows in a narrow one, the tabs looked at last while there is room', () => {
  const paths = ['a', 'b', 'c', 'd', 'e'];
  const was = showTab(
    paths.reduce((p, name) => openTab(p, file({ path: name })), NO_PANELS),
    'file:a',
  );
  // Only what shows: a sheet that another one replaced is gone.
  const now = [output('1'), file({ path: 'c' })].reduce(openTab, NO_PANELS);
  const joined = joinTabs(now, was);
  expect(joined.tabs.map((t) => t.key)).toEqual(['file:a', 'file:b', 'file:c', 'file:d', 'file:e']);
  expect(joined).toMatchObject({ active: 'file:c', seen: ['file:b', 'file:d', 'file:e', 'file:a', 'file:c'] });
  // A sixth takes the place of the one not looked at for the longest time, as ever.
  const sixth = joinTabs(openTab(now, output('1')), was).tabs.map((t) => t.key);
  expect(sixth).toEqual(['file:a', 'file:c', 'file:d', 'file:e', 'output:/context']);
  expect(joinTabs(NO_PANELS, was)).toBe(was);
});
