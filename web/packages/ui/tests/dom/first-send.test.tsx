// The first Send of a new thread: the message goes only to a thread that is as it was asked for, and its text is always
// somewhere that the page can name.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type SessionSummary, type ThreadPlace } from '../../src/api';
import type { FirstMessage } from '../../src/components/Composer';
import { createThread, type Creating } from '../../src/lib/createThread';
import * as data from '../../src/mock/data';
import { closeModels, composer, fill, findNewThread, openModels, renderApp, type User } from './render';

afterEach(() => vi.restoreAllMocks());

const DRAFT = 'uam.draft.new.p3';
const alert = async () => (await screen.findByRole('alert')).textContent;
const press = (user: User) => user.click(screen.getByRole('button', { name: 'Send' }));
const sent = (mock: ReturnType<typeof renderApp>['mock']) => mock.received.filter((r) => r.route === 'prompt');
const opened = () => waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));

/** The page of a new thread of notes-site, with new threads in Allow all. */
async function start() {
  const state = data.seed();
  state.settings.task_defaults = {
    provider: 'copilot',
    model: 'gpt-5-mini',
    effort: '',
    context_size: 'default',
    mode: 'yolo',
  };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const rendered = renderApp('#new=p3');
  await findNewThread('notes-site');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

/** The service makes the thread, and its answer is lost. */
function loseAnswer() {
  const real = api.createSession;
  return vi.spyOn(api, 'createSession').mockImplementationOnce(async (body) => {
    await real(body);
    throw new ApiError(0, 'Could not reach the server');
  });
}

/** No write for a thread that exists succeeds. */
function fullStorage() {
  const write = localStorage.setItem.bind(localStorage);
  const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (/^uam\.draft\.t\d/.test(key)) throw new DOMException('Storage full', 'QuotaExceededError');
    write(key, value);
  });
  onTestFinished(() => spy.mockRestore());
}

describe('a second try after a lost answer', () => {
  test('with other permissions, the message stays and the next Send makes a new thread for it', async () => {
    const { user, mock } = await start();
    const create = loseAnswer();
    await fill(user, composer(), 'Add a sitemap');
    await press(user);
    expect(await alert()).toContain('Could not reach the server');
    await user.click((await openModels(user)).getByRole('radio', { name: 'Safe' }));
    await closeModels(user);
    await press(user);
    await waitFor(async () =>
      expect(await alert()).toBe(
        'The thread was created, but your message was not sent: UAM started it with Allow all, not as you chose. Send again to start a new one.',
      ),
    );
    expect(sent(mock)).toHaveLength(0);
    expect(composer().value).toBe('Add a sitemap');
    expect(localStorage.getItem(DRAFT)).toContain('Add a sitemap');
    await press(user);
    await opened();
    const [first, second, third] = create.mock.calls.map(([body]) => body.request_id);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(sent(mock)).toHaveLength(1);
    const made = (await api.sessions()).find((s) => `#task=${s.id}` === window.location.hash)!;
    expect(made.mode).toBe('safe');
  });

  test('with the same choices, the message goes to the thread that is there', async () => {
    const { user, mock } = await start();
    const create = loseAnswer();
    const before = (await api.sessions()).length;
    await fill(user, composer(), 'Add a sitemap');
    await press(user);
    await alert();
    await press(user);
    await opened();
    expect(new Set(create.mock.calls.map(([body]) => body.request_id)).size).toBe(1);
    expect(sent(mock)).toHaveLength(1);
    expect(await api.sessions()).toHaveLength(before + 1);
  });
});

describe('the answer of the service and what was asked', () => {
  const settings = { provider: 'copilot', model: 'm', effort: '', context_size: 'default', mode: 'safe' } as const;
  const thread = { id: 't', project_id: 'p', provider: 'copilot', model: 'm', mode: 'safe', branch: 'main' };
  const worktree = (branch: string, more = {}) => ({ worktree: { path: '/w', branch, ...more }, branch });

  async function send(
    asked: { place?: ThreadPlace; settings?: Partial<FirstMessage['settings']> },
    answer: object,
    creating: Creating = new Map(),
    issue?: Parameters<typeof createThread>[3],
  ) {
    const prompt = vi.fn(async () => ({ status: 'accepted' }));
    const client = {
      createSession: async () => ({ ...thread, ...answer }) as SessionSummary,
      readIssue: async () => ({ name: 'Issue', text: 'Fix it.\n\n## Issue #1', issue: { iid: 1, url: 'u' } }),
      prompt,
    };
    const none = () => {};
    const why = await createThread(
      {
        api: client as unknown as typeof api,
        meta: null,
        refreshMeta: none,
        dispatch: none,
        select: none,
        setNotice: none,
        setFirstSendNotice: none,
        creating,
        folder: 'main',
      },
      'p',
      { text: 'Hi', files: [], uploads: [], place: asked.place, settings: { ...settings, ...asked.settings } },
      issue,
    ).catch((e: Error) => e.message);
    expect(prompt).toHaveBeenCalledTimes(why ? 0 : 1);
    return why;
  }
  const other = (how: string) =>
    `The thread was created, but your message was not sent: UAM started it ${how}, not as you chose. Send again to start a new one.`;

  test.each<[string, { place?: ThreadPlace; settings?: Partial<FirstMessage['settings']> }, object, string]>([
    ['the same', {}, {}, ''],
    ['no model named', { settings: { model: '' } }, { model: 'any' }, ''],
    ['Assisted that the CLI refuses', { settings: { mode: 'assisted' } }, {}, ''],
    ['more permissions', {}, { mode: 'yolo' }, 'with Allow all'],
    ['another model', {}, { model: 'n' }, 'on another model'],
    ['another project', {}, { project_id: 'q' }, 'in another project'],
    ['a worktree for the folder', {}, worktree('uam/a'), 'in another place'],
    ['the folder for a worktree', { place: { mode: 'worktree', base: 'main' } }, {}, 'in another place'],
    ['a worktree', { place: { mode: 'worktree', base: 'main' } }, worktree('uam/a', { base: 'main' }), ''],
    [
      'a worktree of the remote',
      { place: { mode: 'worktree', base: 'origin/main', remote: true } },
      worktree('uam/a', { base: 'main' }),
      '',
    ],
    ['a worktree of HEAD', { place: { mode: 'worktree', base: 'HEAD' } }, worktree('uam/a', { base: 'main' }), ''],
    [
      'a worktree from another branch',
      { place: { mode: 'worktree', base: 'next' } },
      worktree('uam/a', { base: 'main' }),
      'in another place',
    ],
    [
      'a branch that exists',
      { place: { mode: 'worktree', branch: 'origin/fix/a', remote: true } },
      worktree('fix/a', { existing: true }),
      '',
    ],
    [
      'another branch that exists',
      { place: { mode: 'worktree', branch: 'fix/a' } },
      worktree('fix/b', { existing: true }),
      'in another place',
    ],
    ['the folder on a branch', { place: { mode: 'switch', branch: 'next' } }, { branch: 'next' }, ''],
    ['the folder on another branch', { place: { mode: 'switch', branch: 'next' } }, {}, 'in another place'],
    ['a new branch', { place: { mode: 'branch' } }, { branch: 'uam/a' }, ''],
    ['the old branch for a new one', { place: { mode: 'branch' } }, {}, 'in another place'],
    ['two differences', { place: { mode: 'worktree' } }, { mode: 'yolo' }, 'with Allow all and in another place'],
  ])('%s', async (_, asked, answer, how) => expect(await send(asked, answer)).toBe(how && other(how)));

  test('an issue has one thread, so its message waits there', async () => {
    const why = await send({}, { mode: 'yolo' }, undefined, { number: 1, url: 'u', stay: true });
    expect(why).toBe('UAM started it with Allow all, not as you chose');
    expect(JSON.parse(localStorage.getItem('uam.draft.t')!).text).toContain('## Issue #1');
  });

  test('a thread in Safe is no refused Assisted when the first try asked for Safe', async () => {
    const tried: Creating = new Map([['p', { id: 'r', busy: false, tried: { mode: 'safe' } }]]);
    expect(await send({ settings: { mode: 'assisted' } }, {}, tried)).toBe(other('with Safe'));
    expect(tried.has('p')).toBe(false);
  });

  test('a new branch that the first try made is the one that was asked for', async () => {
    const tried = (mode: 'branch' | 'switch'): Creating =>
      new Map([['p', { id: 'r', busy: false, tried: { mode: 'safe', place: { mode } } }]]);
    expect(await send({ place: { mode: 'branch' } }, {}, tried('branch'))).toBe('');
    expect(await send({ place: { mode: 'branch' } }, {}, tried('switch'))).toBe(other('in another place'));
  });
});

describe('a first message that was not sent, with a full storage', () => {
  test('stays on the page of the new thread, which says so, and goes to the same thread at the next Send', async () => {
    const { user, mock } = await start();
    const create = vi.spyOn(api, 'createSession');
    const prompt = vi.spyOn(api, 'prompt').mockRejectedValueOnce(new Error('the connection was lost'));
    await fill(user, composer(), 'Add a sitemap');
    await waitFor(() => expect(localStorage.getItem(DRAFT)).toContain('Add a sitemap'));
    fullStorage();
    await press(user);
    expect(await alert()).toBe(
      'The thread was created, but its first message was not sent: the connection was lost. This browser could not keep it there, so it stays here. Send again to give it to that thread.',
    );
    expect(window.location.hash).toBe('#new=p3');
    expect(composer().value).toBe('Add a sitemap');
    expect(localStorage.getItem(DRAFT)).toContain('Add a sitemap');
    expect(document.body.textContent).not.toContain('The message is in its composer');
    await press(user);
    await opened();
    expect(new Set(create.mock.calls.map(([body]) => body.request_id)).size).toBe(1);
    // It can have arrived the first time: the service does one request ID once.
    expect(prompt.mock.calls[1]!.slice(0, 3)).toEqual(prompt.mock.calls[0]!.slice(0, 3));
    expect(sent(mock)).toHaveLength(1);
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  test('from an issue, the words for it stay too', async () => {
    history.replaceState(null, '', '/?openissues=1#new=p1');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await waitFor(() => expect(composer()?.disabled).toBe(false));
    vi.spyOn(api, 'prompt').mockRejectedValueOnce(new Error('the service restarts'));
    fullStorage();
    await user.click(await screen.findByRole('checkbox', { name: /^#412 / }));
    await fill(user, composer(), 'Fix this.');
    await user.click(screen.getByRole('button', { name: 'Start thread' }));
    const failed = within(await screen.findByRole('alert'));
    expect(
      failed.getByText(
        '#412 started, but its first message was not sent: the service restarts. This browser could not keep it there. Your text stays here.',
      ),
    ).toBeTruthy();
    expect(window.location.hash).toBe('#new=p1');
    expect(composer().value).toBe('Fix this.');
  });
});
