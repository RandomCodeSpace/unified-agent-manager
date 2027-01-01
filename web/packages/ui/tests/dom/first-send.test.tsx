// The first Send of a new thread: the message goes only to a thread that is as it was asked for, and its text is always
// somewhere that the page can name.
import { act, screen, waitFor, within } from '@testing-library/react';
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
async function start(change?: (state: ReturnType<typeof data.seed>) => void) {
  const state = data.seed();
  state.settings.task_defaults = {
    provider: 'copilot',
    model: 'gpt-5-mini',
    effort: '',
    context_size: 'default',
    mode: 'yolo',
  };
  change?.(state);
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
  return () => spy.mockRestore();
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
    await waitFor(() => expect(localStorage.getItem(DRAFT) ?? '').toContain('Add a sitemap'));
    await press(user);
    await opened();
    const [first, second, third] = create.mock.calls.map(([body]) => body.request_id);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(sent(mock)).toHaveLength(1);
    const made = (await api.sessions()).find((s) => `#task=${s.id}` === window.location.hash)!;
    expect(made.mode).toBe('safe');
  });

  test('with Autopilot turned off meanwhile, the message does not go to the thread of the first try', async () => {
    const { user, mock } = await start((state) => {
      state.settings.autopilot = true;
      state.settings.task_defaults!.mode = 'safe';
      const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
      copilot.capabilities = { ...copilot.capabilities, execution_modes: true };
    });
    const create = loseAnswer();
    const toggle = async () => {
      await user.click((await openModels(user)).getByRole('switch', { name: /^Autopilot/ }));
      await closeModels(user);
    };
    await toggle();
    await fill(user, composer(), 'Add a sitemap');
    await press(user);
    expect(await alert()).toContain('Could not reach the server');
    await toggle();
    await press(user);
    await waitFor(async () =>
      expect(await alert()).toBe(
        'The thread was created, but your message was not sent: UAM may have started it with Autopilot, not as you chose. Send again to start a new one.',
      ),
    );
    expect(sent(mock)).toHaveLength(0);
    expect(composer().value).toBe('Add a sitemap');
    await press(user);
    await opened();
    expect(create.mock.calls.map(([body]) => !!body.autopilot)).toEqual([true, false, false]);
    expect(create.mock.calls[2]![0].request_id).not.toBe(create.mock.calls[0]![0].request_id);
    expect(sent(mock)).toHaveLength(1);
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

  type Choices = { place?: ThreadPlace; startAfter?: string; settings?: Partial<FirstMessage['settings']> };
  const first = ({ settings: own, ...asked }: Choices): FirstMessage => ({
    text: 'Hi',
    files: [],
    uploads: [],
    ...asked,
    settings: { ...settings, ...own },
  });
  const after = (...tried: Choices[]): Creating => new Map([['p', { id: 'r', busy: false, tried: tried.map(first) }]]);

  async function send(
    asked: Choices,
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
      first(asked),
      issue,
    ).catch((e: Error) => e.message);
    expect(prompt).toHaveBeenCalledTimes(why ? 0 : 1);
    return why;
  }
  const other = (how: string) =>
    `The thread was created, but your message was not sent: UAM started it ${how}, not as you chose. Send again to start a new one.`;

  test.each<[string, Choices, object, string]>([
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
    const tried = after({});
    expect(await send({ settings: { mode: 'assisted' } }, {}, tried)).toBe(other('with Safe'));
    expect(tried.has('p')).toBe(false);
  });

  test('a new branch that the first try made is the one that was asked for', async () => {
    const tried = (mode: 'branch' | 'switch') => after({ place: { mode } });
    expect(await send({ place: { mode: 'branch' } }, {}, tried('branch'))).toBe('');
    expect(await send({ place: { mode: 'branch' } }, {}, tried('switch'))).toBe(other('in another place'));
  });

  const may = (how: string) => other(how).replace('UAM started', 'UAM may have started');
  const tree = (remote?: true): Choices => ({ place: { mode: 'worktree', base: 'main', ...(remote && { remote }) } });
  const inTree = worktree('uam/a', { base: 'main' });
  const auto: Choices = { settings: { autopilot: true } };
  const runs = (mode: string) => ({ execution: { known: true, mode } });
  const budget = (credits: number) => ({ budget: { credits, quota_percent: 0 } });

  test.each<[string, Choices[], Choices, object, string]>([
    ['the same choices', [{ ...tree(true), startAfter: 'x' }], { ...tree(true), startAfter: 'x' }, inTree, ''],
    ['Autopilot off', [auto], {}, runs('autopilot'), other('with Autopilot')],
    ['Autopilot off, and the answer does not say it', [auto], {}, {}, may('with Autopilot')],
    ['Autopilot off, while the service turns it on', [auto], {}, runs('interactive'), may('with Autopilot')],
    ['Autopilot on', [{}], auto, {}, may('without Autopilot')],
    ['Autopilot on, which this try did', [{}], auto, runs('autopilot'), ''],
    ['Autopilot that the service could not turn on', [auto], auto, runs('interactive'), other('without Autopilot')],
    ['a budget', [{}], { settings: budget(5) }, {}, other('with another budget')],
    ['a budget, which this try gave', [{}], { settings: budget(5) }, { budget: { credits: 5, spent: 0 } }, ''],
    ['no budget', [{ settings: budget(5) }], {}, { budget: { credits: 5, spent: 0 } }, other('with another budget')],
    ['a thread to wait for', [{}], { startAfter: 'x' }, {}, may('with another start')],
    ['no thread to wait for', [{ startAfter: 'x' }], {}, {}, may('with another start')],
    ['the worktree from the remote', [tree()], tree(true), inTree, may('in another place')],
    ['the worktree from the folder', [tree(true)], tree(), inTree, may('in another place')],
    ['a worktree, which the first try cannot have made', [{}], tree(), inTree, ''],
    ['another effort', [{ settings: { effort: 'low' } }], {}, { effort: 'low' }, may('with another effort')],
    ['another context size', [{}], { settings: { context_size: 'long' } }, {}, other('with another context size')],
    ['another agent', [{ settings: { agent: 'a' } }], {}, { agent: 'a' }, other('with another agent')],
    [
      'the output style of the project',
      [{ settings: { output_style: 'Short' } }],
      {},
      { output_style: 'Short' },
      may('with another output style'),
    ],
    [
      'the output style of the project, which this try took',
      [{ settings: { output_style: 'Short' } }],
      {},
      { output_style: 'Copilot' },
      '',
    ],
    ['other skills', [{}], { settings: { skills: ['b', 'a'] } }, { skills: ['a'] }, other('with other skills')],
    ['other skills, which this try gave', [{}], { settings: { skills: ['b', 'a'] } }, { skills: ['a', 'b'] }, ''],
    ['what the second of two tries had', [auto, {}], auto, {}, may('without Autopilot')],
    [
      'the output style left open again, which this try took',
      [{ settings: { output_style: 'Short' } }],
      { settings: { output_style: '' } },
      { output_style: 'Copilot' },
      '',
    ],
    [
      'all of a first try that the answer shows cannot have made it',
      [{ startAfter: 'x', settings: { ...budget(5), autopilot: true } }],
      {},
      {},
      '',
    ],
    [
      'all of a first try that can have made it',
      [{ startAfter: 'x', settings: { autopilot: true } }],
      {},
      {},
      may('with Autopilot and with another start'),
    ],
  ])('chosen since an unanswered try: %s', async (_, tried, asked, answer, why) =>
    expect(await send(asked, answer, after(...tried))).toBe(why),
  );
});

describe('a first message that was not sent, with a full storage', () => {
  /** A first message with a file, which fails with `answer` the first time. */
  async function withFile(answer: Error) {
    const { user, mock } = await start();
    const upload = vi.spyOn(api, 'upload');
    const prompt = vi.spyOn(api, 'prompt').mockRejectedValueOnce(answer);
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello\n'], 'build.log', { type: 'text/plain' }));
    await fill(user, composer(), 'Look at this');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
    const room = fullStorage();
    await press(user);
    expect(await alert()).toContain('This browser could not keep it there');
    const again = async () => {
      await press(user);
      await opened();
      return prompt.mock.calls;
    };
    return { user, mock, upload, again, room };
  }

  test('with a file, it goes again as the same message, and the file is not sent a second time', async () => {
    const { upload, again } = await withFile(new Error('the connection was lost'));
    const [first, second] = await again();
    expect(first![4]!.attachments).toHaveLength(1);
    expect(second).toEqual(first);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  test('with one more file, only that one is sent, and it is another message', async () => {
    const { user, upload, again } = await withFile(new Error('the connection was lost'));
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['more\n'], 'more.log', { type: 'text/plain' }));
    await screen.findByRole('button', { name: 'Remove more.log' });
    const [first, second] = await again();
    expect(second![4]!.attachments).toEqual([...first![4]!.attachments!, expect.any(String)]);
    expect(second![2]).not.toBe(first![2]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  const pick = (user: User, name: string) =>
    user.upload(
      document.querySelector<HTMLInputElement>('form input[type="file"]')!,
      new File(['x'], name, { type: 'text/plain' }),
    );
  /** One more file, which does not go up, so nothing is sent. */
  async function oneMoreFails(user: User, upload: Awaited<ReturnType<typeof withFile>>['upload']) {
    await pick(user, 'more.log');
    await screen.findByRole('button', { name: 'Remove more.log' });
    upload.mockImplementationOnce(() => ({ done: Promise.reject(new ApiError(507, 'disk full')), abort: () => {} }));
    await press(user);
  }

  test('with one more file that does not go up, and is taken out again, it goes as the same message', async () => {
    const { user, upload, again } = await withFile(new Error('the connection was lost'));
    await oneMoreFails(user, upload);
    await waitFor(async () => expect(await alert()).toContain('more.log did not upload'));
    await user.click(screen.getByRole('button', { name: 'Remove more.log' }));
    const [first, second] = await again();
    expect(second).toEqual(first);
  });

  test('with one more file that does not go up, it is the same message in the composer of its thread too', async () => {
    const { user, upload, again, room } = await withFile(new Error('the connection was lost'));
    room();
    await oneMoreFails(user, upload);
    await opened();
    await waitFor(() => expect(composer()?.value).toBe('Look at this'));
    const [first, second] = await again();
    expect(second!.slice(0, 3)).toEqual(first!.slice(0, 3));
    expect(second![4]!.attachments).toEqual(first![4]!.attachments);
  });

  test('another effort of the thread, from another window, makes it no other message', async () => {
    const { mock, again } = await withFile(new Error('the connection was lost'));
    const [id] = vi.mocked(api.prompt).mock.calls[0]!;
    await act(async () => void (await api.settings(id, { effort: 'high' })));
    const [first, second] = await again();
    expect(second).toEqual(first);
    expect(sent(mock)).toHaveLength(1);
  });

  test('chosen otherwise since, it can be in the first thread: the page says that before it goes to a new one', async () => {
    const { user } = await withFile(new Error('the connection was lost'));
    await user.click((await openModels(user)).getByRole('radio', { name: 'Safe' }));
    await closeModels(user);
    await press(user);
    await waitFor(async () =>
      expect(await alert()).toBe(
        'The thread was created, and can have your message: UAM started it with Allow all, not as you chose. Send again to start a new one.',
      ),
    );
    expect(composer().value).toBe('Look at this');
  });

  test('refused by the service, its file is sent again', async () => {
    const { upload, again } = await withFile(new ApiError(400, 'attachment "a" is not an upload of this thread'));
    const [first, second] = await again();
    expect(second![4]!.attachments).not.toEqual(first![4]!.attachments);
    expect(second![2]).not.toBe(first![2]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  test('leaves the same words that were written again for another thread', async () => {
    const { user } = await start();
    const answer = Promise.withResolvers<void>();
    const real = api.createSession;
    vi.spyOn(api, 'createSession').mockImplementationOnce(async (body) => {
      await answer.promise;
      return real(body);
    });
    const toNew = async () => {
      act(() => void (window.location.hash = '#new=p3'));
      await findNewThread('notes-site');
      await waitFor(() => expect(composer()?.disabled).toBe(false));
    };
    const toThread = async () => {
      act(() => void (window.location.hash = '#task=t4'));
      await waitFor(() => expect(document.querySelector('main h1')?.textContent).toBe('Bump GitHub Actions pins'));
    };
    await fill(user, composer(), 'Go on');
    await press(user);
    await toThread();
    await toNew();
    expect(composer().value).toBe('');
    await fill(user, composer(), 'Go on');
    await toThread();
    await act(async () => answer.resolve());
    await opened();
    await waitFor(() => expect(window.location.hash).not.toBe('#task=t4'));
    await toNew();
    expect(composer().value).toBe('Go on');
  });

  test('comes back with what was written since, also where both together do not fit', async () => {
    const { user } = await start();
    const write = localStorage.setItem.bind(localStorage);
    const limit = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === DRAFT && value.length > 100) throw new DOMException('Storage full', 'QuotaExceededError');
      write(key, value);
    });
    onTestFinished(() => limit.mockRestore());
    const long = `Add a sitemap. ${'And its tests. '.repeat(8)}End.`;
    let refuse: (e: Error) => void = () => {};
    vi.spyOn(api, 'createSession').mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    const toNew = async () => {
      act(() => void (window.location.hash = '#new=p3'));
      await findNewThread('notes-site');
      await waitFor(() => expect(composer()?.disabled).toBe(false));
    };
    const toThread = async () => {
      act(() => void (window.location.hash = '#task=t4'));
      await waitFor(() => expect(document.querySelector('main h1')?.textContent).toBe('Bump GitHub Actions pins'));
    };
    await fill(user, composer(), long);
    await press(user);
    await toThread();
    await toNew();
    expect(composer().value).toBe('');
    await fill(user, composer(), 'Also a feed');
    await toThread();
    expect(localStorage.getItem(DRAFT)).toContain('Also a feed');
    await act(async () => refuse(new ApiError(409, 'the project directory no longer exists')));
    for (let i = 0; i < 2; i++) {
      await toNew();
      expect(composer().value).toBe(`${long}\n\nAlso a feed`);
      await toThread();
    }
    limit.mockRestore();
    await toNew();
    await toThread();
    expect(JSON.parse(localStorage.getItem(DRAFT)!).text).toBe(`${long}\n\nAlso a feed`);
  });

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
