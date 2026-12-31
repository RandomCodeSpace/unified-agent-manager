import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { ApiError, api } from '../../src/api';
import { nameGroups } from '../../src/components/panel/FilesTab';
import {
  beforeWork,
  closePanel,
  drop,
  fileKey,
  leavePanel,
  newPanel,
  openFile as withFile,
  openFolder,
  openOutput as withOutput,
  recallPanel,
  rememberPanel,
  rememberedPanels,
  showOpened,
  showTab,
  type FileTarget,
  type ThreadPanel,
} from '../../src/lib/threadPanel';
import * as mockData from '../../src/mock/data';
import {
  COUNT,
  composer,
  menuWords,
  openChanges,
  openFromColumn,
  openFromMenu,
  openMenu,
  openTask,
  openWhole,
  openWork,
  tabLabel,
  tipOf,
  wide,
  workColumn,
  type User,
} from './render';

const TABS = ['Work', 'Changes', 'Files', 'Terminal'];
const tabs = () => screen.queryAllByRole('tab').map(tabLabel);
const tab = (name: string) => screen.getAllByRole('tab').find((one) => tabLabel(one) === name)!;
const front = () => tabLabel(screen.getByRole('tab', { selected: true }));
/** What the panel shows; a tab behind it is still there, not drawn. */
const panel = () => within(screen.getByRole('tabpanel'));
const closed = () => waitFor(() => expect(document.querySelector('[data-panels]')).toBeNull());
/** The name at the top of Files or Terminal. */
const shownName = () =>
  (['.nd-cut-text-all', '.nd-cut-text'] as const)
    .map((part) => panel().getByRole('heading', { level: 2 }).querySelector(part)?.textContent)
    .find(Boolean);

function withPages(id = 't1') {
  const state = mockData.seed();
  state.tasks.find((t) => t.id === id)!.artifacts = 2;
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
}

/** Opens the output of a background command from its row in the work column. */
const openOutput = async (user: User) => {
  await openFromColumn(user, /^Repeat the redraw tests .*background command/);
  await user.click(workColumn().getByRole('button', { name: 'Show the output' }));
};
const OUTPUT = 'Repeat the redraw tests';
const path = 'internal/vterm/redraw_test.go';
const other = 'internal/vterm/redraw.go';

/** Opens a changed file whole, from Changes. */
async function openFile(user: User, path: string) {
  if (!tabs().length || front() !== 'Changes') await openFromMenu(user, /^Changes/);
  await openWhole(user, path);
  await waitFor(() => expect(front()).toBe('Files'));
  await waitFor(() => expect(shownName()).toBe(path.split('/').pop()));
}
/** What the menu of the name at the top of the tab offers, with the marked one. */
async function names(user: User) {
  const menu = await openMenu(user, /, choose another/);
  const items = menu.getAllByRole('menuitemradio');
  const all = items.map(menuWords);
  const marked = items.filter((item) => item.getAttribute('aria-checked') === 'true').map(menuWords);
  await user.keyboard('{Escape}');
  return { all, marked };
}
async function pick(user: User, name: RegExp) {
  await user.click((await openMenu(user, /, choose another/)).getByRole('menuitemradio', { name }));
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

test('an open panel has its four tabs, which are always there, and each comes back as it was', async () => {
  wide();
  const { user } = await openTask('t1');
  expect(screen.queryByRole('tablist')).toBeNull();
  await openChanges(user, /^Changes 3 files\b.*Show them$/);
  await screen.findByRole('tabpanel', { name: /^Changes/ });
  expect(tabs()).toEqual(TABS);
  expect(front()).toBe('Changes');
  const list = within(screen.getByRole('tablist', { name: 'Details of the thread' }));
  expect(list.queryAllByRole('button')).toEqual([]);
  // None of them closes.
  for (const one of list.getAllByRole('tab')) {
    expect(one.getAttribute('aria-keyshortcuts')).toBeNull();
    expect(one.querySelector('.nd-document-tab-close')).toBeNull();
  }
  await openFile(user, path);
  expect(tabs()).toEqual(TABS);
  expect(tab('Changes').textContent).toBe('Changes 17 added, 1 removed+17−1');
  await user.click(tab('Changes'));
  expect(document.activeElement).toBe(tab('Changes'));
  expect(panel().getByRole('group', { name: `${path}, Committed` })).toBeTruthy();
  // A comment that is not written to its end stays, too.
  await user.click((await panel().findAllByRole('button', { name: /^Comment on line/ }))[0]);
  await user.type(panel().getByRole('textbox', { name: /^Comment on line/ }), 'Why twice?');
  await user.click(tab('Files'));
  expect(shownName()).toBe('redraw_test.go');
  await user.click(tab('Changes'));
  expect(panel().getByRole<HTMLTextAreaElement>('textbox', { name: /^Comment on line/ }).value).toBe('Why twice?');
  // The full width is the panel's, whichever tab shows.
  await user.click(screen.getByRole('button', { name: 'Full width' }));
  expect(document.querySelector('[inert] .task-chat, .task-chat[inert]')).not.toBeNull();
  await user.click(tab('Terminal'));
  await user.click(screen.getByRole('button', { name: 'Show beside the thread, Esc' }));
  expect(document.querySelector('[inert] .task-chat, .task-chat[inert]')).toBeNull();
  expect(front()).toBe('Terminal');
});

test('the arrow keys go through the tabs; Delete closes none, the X closes the panel, and it comes back with what was open', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await user.click(tab('Files'));
  await user.keyboard('{ArrowRight}');
  expect(front()).toBe('Terminal');
  await user.keyboard('{ArrowRight}');
  expect(front()).toBe('Work');
  await user.keyboard('{ArrowRight}{Delete}');
  expect(front()).toBe('Changes');
  await user.keyboard('{End}{ArrowLeft}');
  expect(front()).toBe('Files');
  expect(document.activeElement).toBe(tab('Files'));
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  expect(tabs()).toEqual([]);
  await closed();
  await openChanges(user);
  await user.click(tab('Files'));
  expect(shownName()).toBe('redraw_test.go');
});

test('the menu of the name has the open files and pages; a sixth takes the place of the one not looked at for the longest', async () => {
  wide();
  withPages();
  const { user } = await openTask('t1');
  await openFile(user, path);
  // Alone, its name is only a name.
  expect(panel().queryByRole('button', { name: /, choose another/ })).toBeNull();
  await openFile(user, other);
  await openFile(user, '.github/workflows/ci.yml');
  await openFile(user, path);
  expect(await names(user)).toEqual({
    all: [`redraw_test.go ${path}`, `redraw.go ${other}`, 'ci.yml .github/workflows/ci.yml'],
    marked: [`redraw_test.go ${path}`],
  });
  await pick(user, /^redraw\.go/);
  expect(shownName()).toBe('redraw.go');
  // The list of the files, and the pages in it.
  await user.click(panel().getByRole('button', { name: 'Back to Changes' }));
  expect(front()).toBe('Changes');
  await openFromMenu(user, /^Files/);
  for (const page of ['Replay order report', 'Timing table']) {
    await user.click(await panel().findByRole('button', { name: page }));
    await waitFor(() => expect(shownName()).toBe(page));
    await user.click(panel().getByRole('button', { name: 'All files' }));
  }
  await user.click(await panel().findByRole('button', { name: /^go\.mod/ }));
  await waitFor(() => expect(shownName()).toBe('go.mod'));
  // Of six ci.yml was seen first.
  expect((await names(user)).all).toEqual([
    `redraw_test.go ${path}`,
    `redraw.go ${other}`,
    'go.mod go.mod',
    'Replay order report Version 2',
    'Timing table Version 1',
  ]);
});

test('the panel belongs to its thread: another one has its own, and going back finds it', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await goTo('t3');
  await waitFor(() => expect(tabs()).toEqual([]));
  await openFromMenu(user, /^Files/);
  await panel().findByRole('searchbox');
  await goTo('t1');
  await waitFor(() => expect(tabs()).toEqual(TABS));
  await waitFor(() => expect(shownName()).toBe('redraw_test.go'));
  // It came back by itself: the focus is not the panel's.
  expect(document.activeElement?.closest('[role="tabpanel"], [role="tablist"]') ?? null).toBeNull();
  await user.click(tab('Changes'));
  expect(await panel().findByRole('group', { name: `${path}, Committed` })).toBeTruthy();
});

/** The rows of the work column, wherever they stand: in the column, or in the panel under its tab. */
const rows = () => document.querySelector('[data-work-column]');
const columnShown = () => !!rows() && !rows()!.closest('[hidden], [inert]');
/** They stand in the panel. */
const inPanel = () => !!rows()?.closest('[role="tabpanel"]');

test('the button of the work column goes between Work and the tab before it, and closes the column without a panel', async () => {
  wide();
  const { user } = await openTask('t1');
  const button = await screen.findByRole('button', { name: 'Work column' });
  /** A press closes the button's tip: the pointer comes back for it. */
  const tip = async (text: string) => {
    await user.unhover(button);
    await user.hover(button);
    await screen.findByText(text);
  };
  await openChanges(user, /^Changes 3 files\b.*Show them$/);
  await screen.findByRole('tabpanel', { name: /^Changes/ });
  expect(columnShown()).toBe(false);
  await user.click(button);
  expect(front()).toBe('Work');
  expect(columnShown()).toBe(true);
  await tip('Back to Changes');
  await openOutput(user);
  await waitFor(() => expect(front()).toBe('Terminal'));
  await waitFor(() => expect(shownName()).toBe(OUTPUT));
  // What opened it is behind the panel: its tab has the focus, not a button that closes something on Enter.
  await waitFor(() => expect(document.activeElement).toBe(tab('Terminal')));
  await user.keyboard('{Enter}');
  expect(front()).toBe('Terminal');

  await user.click(button);
  expect(front()).toBe('Work');
  await tip('Back to Terminal');
  await user.click(button);
  expect(columnShown()).toBe(false);
  expect(shownName()).toBe(OUTPUT);
  expect(document.activeElement).toBe(button);
  // The count line shows the work too.
  await user.click(await screen.findByRole('button', { name: COUNT.changes }));
  expect(front()).toBe('Work');
  await user.click(workColumn().getByRole('button', { name: /^Changes 3 files\b.*Show them$/ }));
  expect(front()).toBe('Changes');
  // Without the panel the column is back, and its button closes it.
  await user.keyboard('{Escape}');
  await waitFor(() => expect(columnShown()).toBe(true));
  expect(tabs()).toEqual([]);
  await user.click(button);
  expect(columnShown()).toBe(false);
});

test('Work says the count of the todos; its rows go to the panel and back as they are', async () => {
  wide();
  const { user } = await openTask('t8');
  await screen.findByRole('button', { name: 'Work column' });
  expect(inPanel()).toBe(false);
  const done = workColumn().getByRole('button', { name: '3 done' });
  await user.click(done);
  await openChanges(user, /^Changes .*Show them$/);
  await screen.findByRole('tabpanel', { name: /^Changes/ });
  expect(tab('Work').textContent).toBe('Work 3/8');
  expect(await tipOf(user, tab('Work'))).toBe('Todos 3 of 8');
  await user.click(tab('Work'));
  expect(document.activeElement).toBe(tab('Work'));
  expect(inPanel()).toBe(true);
  expect(workColumn().getByRole('button', { name: '3 done' })).toBe(done);
  expect(done.getAttribute('aria-expanded')).toBe('true');
  // A file of its rows shows in Changes.
  await user.click(
    within(workColumn().getByRole('region', { name: 'Changes' })).getByRole('button', { name: /post\.html/ }),
  );
  expect(front()).toBe('Changes');
  expect(await panel().findByRole('group', { name: 'templates/post.html' })).toBeTruthy();
  await user.click(tab('Work'));
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  expect(columnShown()).toBe(true);
  expect(inPanel()).toBe(false);
  expect(workColumn().getByRole('button', { name: '3 done' })).toBe(done);
});

test('a closed column is in Work all the same, and stays closed after the panel', async () => {
  wide();
  localStorage.setItem('uam.workColumn', 'false');
  const { user } = await openTask('t1');
  const button = await screen.findByRole('button', { name: 'Work column' });
  expect(columnShown()).toBe(false);
  await openFile(user, path);
  await user.click(button);
  expect(front()).toBe('Work');
  expect(columnShown()).toBe(true);
  await user.click(button);
  expect(front()).toBe('Files');
  await user.click(await screen.findByRole('button', { name: COUNT.changes }));
  expect(front()).toBe('Work');
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  await waitFor(() => expect(rows()).toBeNull());
  expect(localStorage.getItem('uam.workColumn')).toBe('false');
});

test('with nothing to show Work says so, and it fills when something comes', async () => {
  wide();
  const { user, mock } = await openTask('t17');
  await openFromMenu(user, /^Changes/);
  await user.click(await waitFor(() => tab('Work')));
  expect(panel().getByText(/^Nothing yet\./)).toBeTruthy();
  const session = { ...mockData.seed().tasks.find((t) => t.id === 't17')!, artifacts: 1 };
  act(() => mock.broadcast('session', { session }));
  await waitFor(() => expect(inPanel()).toBe(true));
  expect(panel().queryByText(/^Nothing yet\./)).toBeNull();
  expect(document.activeElement).toBe(tab('Work'));
});

test('a thread left at Work comes back at it, and the button goes on to the tab before it', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await user.click(screen.getByRole('button', { name: 'Work column' }));
  await goTo('t3');
  await goTo('t1');
  await waitFor(() => expect(columnShown()).toBe(true));
  expect(front()).toBe('Work');
  await user.click(tab('Files'));
  expect(shownName()).toBe('redraw_test.go');
});

test('an image opens over the page, and the panel under it stays', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await user.click(screen.getByRole('button', { name: 'Open attach-flow.png' }));
  const viewer = await screen.findByRole('dialog', { name: /attach-flow\.png/ });
  await user.click(within(viewer).getByRole('button', { name: /^Close/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(shownName()).toBe('redraw_test.go');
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
  await openWhole(user, path);
  const viewer = within(await screen.findByRole('dialog', { name: 'shot.png' }));
  expect(await viewer.findByText(/^From the project's folder\./)).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
  await user.click(viewer.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  read.mockRejectedValue(new ApiError(404, 'It is gone.'));
  await openWhole(user, path);
  const again = within(await screen.findByRole('dialog', { name: 'shot.png' }));
  expect(await again.findByText('It is gone.')).toBeTruthy();
  expect(again.queryByRole('img')).toBeNull();
  await user.click(again.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(front()).toBe('Changes');
});

test('a narrow window has no tabs: the panel is over the page, and shows one of them alone', async () => {
  const { user } = await openTask('t1');
  await openWork(user);
  await screen.findByRole('dialog', { name: 'Work' });
  expect(tabs()).toEqual([]);
  await user.click(await workColumn().findByRole('button', { name: /^Changes 3 files\b.*Show them$/ }));
  await screen.findByRole('dialog', { name: 'Changes' });
  await openWhole(user, '.github/workflows/ci.yml');
  const file = await screen.findByRole('dialog', { name: 'Files' });
  expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull();
  expect(tabs()).toEqual([]);
  await user.click(await within(file).findByRole('button', { name: 'Back to Changes' }));
  const changes = await screen.findByRole('dialog', { name: 'Changes' });
  await user.click(await within(changes).findByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^Comment on line/ });

/** Opens Changes and writes a comment on a line of a file that is not added. */
async function writeComment(user: User) {
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('tabpanel', { name: /^Changes/ });
  const file = within(await panel().findByRole('group', { name: `${path}, Committed` }));
  await user.click((await file.findAllByRole('button', { name: /^Comment on line/ }))[1]);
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

/** t1 has published a page. */
test.each([
  ['beside the conversation', undefined],
  ['over it', 1000],
])('the versions of a published page share one place %s, which gives the focus back to its card', async (_, width) => {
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
  expect(screen.queryByRole('button', { name: /, choose another file/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: /^Close (files|the panel)$/ }));
  await waitFor(() => expect(document.activeElement).toBe(open));
});

test('Esc in the composer leaves the panel open; from inside it closes it', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await openOutput(user);
  await waitFor(() => expect(front()).toBe('Terminal'));
  await user.click(composer());
  await user.keyboard('{Escape}');
  expect(front()).toBe('Terminal');
  await user.click(tab('Terminal'));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(tabs()).toEqual([]));
});

test('what opens from the work column takes the focus, and gives it back to its row as it closes', async () => {
  wide();
  const { user } = await openTask('t1');
  await openOutput(user);
  await waitFor(() => expect(document.activeElement).toBe(tab('Terminal')));
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Show the output'));
  expect(document.activeElement!.closest('li')!.textContent).toMatch(/^Repeat the redraw tests/);
});

test('the tab in front leads to its panel, which has its name', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  for (const name of ['Work', 'Changes', 'Files', 'Terminal']) {
    await user.click(tab(name));
    const shown = await screen.findByRole('tabpanel', { name: new RegExp(`^${name}`) });
    // No other tab names a panel, as that one can be out of the page.
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-controls'))).toEqual(
      TABS.map((label) => (label === name ? shown.id : null)),
    );
  }
});

test('Comment on a change of the open file opens its box in Changes, with what was written there, and only when asked', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  const ask = async () => {
    await user.click(tab('Files'));
    await user.click(await panel().findByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(box()).toBeTruthy());
  };
  await ask();
  await waitFor(() => expect(document.activeElement).toBe(box()));
  await user.type(box(), 'Here');
  await ask();
  expect(box().value).toBe('Here');
  await user.click(screen.getByRole('button', { name: 'Discard' }));
  expect(screen.queryByRole('textbox', { name: /^Comment on/ })).toBeNull();
  // Changes is drawn anew, on the same file.
  await user.click(tab('Files'));
  resize(1000);
  await screen.findByRole('dialog', { name: 'Files' });
  resize();
  await user.click(await waitFor(() => tab('Changes')));
  await panel().findAllByRole('button', { name: /^Comment on line/ });
  expect(screen.queryByRole('textbox', { name: /^Comment on/ })).toBeNull();
});

test('another thread and back: the comment and its file are there, and once it is added there is no draft', async () => {
  wide();
  const { user } = await openTask('t1');
  const line = await writeComment(user);
  await goTo('t3');
  await closed();
  await goTo('t1');
  await screen.findByRole('tabpanel', { name: /^Changes/ });
  await commentBack(line);
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  expect(JSON.parse(localStorage.getItem('uam.review.t1')!)).toMatchObject({
    comments: [{ path, body: 'Why twice?' }],
  });
  expect(localStorage.getItem('uam.review.t1')).not.toContain('draft');
});

test('a window that is narrow for a while keeps what is open, the comment and the places', async () => {
  wide();
  const { user } = await openTask('t1');
  const line = await writeComment(user);
  await openWhole(user, path);
  await waitFor(() => expect(front()).toBe('Files'));
  resize(1000);
  await screen.findByRole('dialog', { name: 'Files' });
  resize();
  await waitFor(() => expect(tabs()).toEqual(TABS));
  expect(shownName()).toBe('redraw_test.go');
  await user.click(tab('Changes'));
  await commentBack(line);
  // A visit in a narrow window shows nothing over the thread. What was open is there again with its tab.
  await goTo('t3');
  resize(1000);
  await goTo('t1');
  expect(screen.queryByRole('dialog')).toBeNull();
  resize();
  await openChanges(user);
  await commentBack(line);
  await user.click(tab('Files'));
  expect(shownName()).toBe('redraw_test.go');
});

test('on a phone one Back closes the list of files, then the panel that shows, with no entry left in the history', async () => {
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
  await user.click(await screen.findByRole('button', { name: '3 files' }));
  // The panel, and the step back to its lines.
  await waitFor(() => expect(entries()).toBe(2));
  act(() => history.go(-1));
  await waitFor(() => expect(screen.queryByRole('list', { name: 'Changed files' })).toBeNull());
  await waitFor(() => expect(entries()).toBe(1));
  await openWhole(user, path);
  await screen.findByRole('dialog', { name: 'Files' });
  await waitFor(() => expect(entries()).toBe(1));
  const thread = window.location.hash;
  act(() => history.go(-1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(entries()).toBe(0));
  expect(window.location.hash).toBe(thread);
});

test('closing the panel at a file that was opened in Changes leaves the focus on the conversation', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFile(user, path);
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  await closed();
  await act(async () => {});
  // What opened the panel is there again, and else the conversation.
  expect(document.activeElement).not.toBe(document.body);
  // Changes that a button of the file opened gives the focus to where it opens from elsewhere, not to that button.
  await openFile(user, path);
  await user.click(await panel().findByRole('button', { name: 'Comment' }));
  await waitFor(() => expect(front()).toBe('Changes'));
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  await closed();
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
  await act(async () => come());
  expect((await viewer.findByRole('img', { name: 'shot.png' })).getAttribute('src')).toBe('/grant/shot.png');
  expect(viewer.getByText(/^This file's contents can change\./)).toBeTruthy();
  await user.click(viewer.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(shownName()).toBe('redraw_test.go');
  expect(document.activeElement).toBe(link);
  await waitFor(() => expect(ended).toHaveBeenCalledWith('t1', 'g1'));
});

test('a deleted thread takes its panel with it', async () => {
  wide();
  const { mock, user } = await openTask('t1');
  await openFile(user, path);
  await goTo('t3');
  expect(rememberedPanels.has('t1')).toBe(true);
  act(() => mock.broadcast('session_removed', { session_id: 't1' }));
  await waitFor(() => expect(rememberedPanels.has('t1')).toBe(false));
});

const file = (target: Partial<FileTarget>) => ({
  target: { name: 'a.go', ...target } as FileTarget,
  opener: null as HTMLElement | null,
});
const output = (id: string) => ({ id, name: 'context', text: id, markdown: false });
const filesOf = (p: ThreadPanel) => p.files.docs;

test('an open file keeps its place unless the link names a line; a new run of a command shows its own output', () => {
  const one = withFile(withOutput(newPanel(), output('1')), file({ url: '/f/a.go', path: 'a.go' }));
  const [first] = filesOf(one);
  expect(one).toMatchObject({ front: 'files', drawn: ['terminal', 'files'], focus: 'panel' });
  expect(filesOf(withFile(one, file({ url: '/f/a.go', path: 'a.go' })))[0]).toMatchObject({
    place: first.place,
    target: first.target,
  });
  const line = withFile(one, file({ url: '/f/a.go#L9', path: 'a.go' }));
  expect(filesOf(line)).toHaveLength(1);
  expect(filesOf(line)[0]).toMatchObject({ target: { url: '/f/a.go#L9' } });
  // The way back leads to where it was opened last.
  const again = filesOf(withFile(one, file({ url: '/f/a.go', path: 'a.go', fromChanges: true })))[0];
  expect(again).toMatchObject({ target: { fromChanges: true } });
  expect(again.place).toBe(first.place);
  expect(withOutput(one, output('1')).outputs.docs[0]).toBe(one.outputs.docs[0]);
  expect(withOutput(one, output('2')).outputs.docs).toMatchObject([{ output: { id: '2' } }]);
  // It goes there from where the reader is, a temporary file too, which names its line apart.
  const temp = { url: undefined, tempPath: '/tmp/a.log' };
  const log = withFile(one, file(temp));
  filesOf(log)[1].place.top = 300;
  expect(filesOf(withFile(log, file(temp)))[1].place).toBe(filesOf(log)[1].place);
  const cited = withFile(log, file({ ...temp, hash: '#L9' }));
  expect(filesOf(cited)).toHaveLength(2);
  expect(filesOf(cited)[1]).toMatchObject({ target: { hash: '#L9' }, place: { top: 300, held: false } });
  // A folder is the list of the files, which goes from one to the next.
  const folder = openFolder(one, 'src');
  expect(folder).toMatchObject({ front: 'files', files: { shown: null }, folder: { dir: 'src' } });
  expect(openFolder(folder, 'src').folder).toBe(folder.folder);
  expect(openFolder(folder, '').folder.dir).toBe('');
});

test('two files with one path in two projects are told apart by the project, and two with one name by the end of their paths', () => {
  const url = '/f/README.md?project=shop';
  const own = file({ url: '/f/README.md', path: 'README.md', name: 'README.md' });
  const theirs = file({ url, name: 'README.md', description: 'README.md', badge: 'Shop', alone: true });
  const both = withFile(withFile(newPanel(), own), theirs);
  expect(filesOf(withFile(both, file({ url: `${url}#L4`, name: 'README.md', badge: 'Shop' })))).toHaveLength(2);
  const labels = (p: ThreadPanel) => nameGroups(p.files.docs)[0].options.map(({ label }) => label);
  expect(labels(both)).toEqual(['README.md', 'Shop/README.md']);
  const paths = ['src/components/Button/index.tsx', 'src/components/Card/index.tsx', 'src/components/Card/card.tsx'];
  const three = paths.reduce((p, path) => withFile(p, file({ path, name: path.split('/').pop() })), newPanel());
  expect(labels(three)).toEqual(['Button/index.tsx', 'Card/index.tsx', 'card.tsx']);
  expect(nameGroups(three.files.docs)[0].options.map(({ detail }) => detail)).toEqual(paths);
});

test('a closed panel shows until it is out of view, and keeps what was open for its tab', () => {
  const open = withFile(withOutput(newPanel(), output('1')), file({ path: 'a.go' }));
  const shut = closePanel(open);
  expect(shut).toMatchObject({ front: null, drawn: ['terminal', 'files'] });
  expect(closePanel(shut)).toBe(shut);
  expect(leavePanel(open)).toBe(open);
  const gone = leavePanel(shut);
  expect(gone).toMatchObject({ front: null, drawn: [] });
  expect(leavePanel(gone)).toBe(gone);
  // Each part is held at its place.
  open.files.docs[0].place.top = 40;
  expect(leavePanel(shut).files.docs[0].place).toMatchObject({ top: 40, held: true });
  expect(showTab(gone, 'files')).toMatchObject({ drawn: ['files'], files: { shown: 'file:a.go' } });
  expect(beforeWork(showTab(open, 'work'))).toBe('files');
  expect(beforeWork(showTab(gone, 'work'))).toBeUndefined();
  expect(drop(open.files, 'file:a.go')).toEqual({ docs: [], shown: null, seen: [] });
  // One that is away by now leads to the start of the tab.
  expect(showOpened(open.files, 'file:gone').shown).toBeNull();
});

test('a panel is kept without the page elements that opened its files, and those of 32 threads at most', () => {
  const opened = withFile(newPanel(), { ...file({ path: 'a.go' }), opener: document.createElement('a') });
  opened.files.docs[0].place.top = 40;
  for (let i = 0; i < 40; i++) rememberPanel(`t${i}`, opened);
  expect([...rememberedPanels.keys()]).toEqual(Array.from({ length: 32 }, (_, i) => `t${i + 8}`));
  const back = recallPanel('t39', true);
  expect(back.files.docs[0]).toMatchObject({
    key: fileKey(file({ path: 'a.go' }).target),
    opener: null,
    place: { top: 40, held: true },
  });
  expect(back).toMatchObject({ front: 'files', drawn: ['files'] });
  // Where it would cover the thread it stays closed.
  expect(recallPanel('t39', false)).toMatchObject({ front: null, drawn: [], files: { shown: 'file:a.go' } });
});
