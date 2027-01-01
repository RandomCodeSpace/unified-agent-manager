// The files of a draft that is not stored whole: they stay while another thread shows, an upload goes on meanwhile, and
// after a reload their chips say that they are gone.
import { act, createEvent, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type Attachment } from '../../src/api';
import { filesWait } from '../../src/lib/filesAway';
import { seed } from '../../src/mock/data';
import { composer, findNewThread, openTask, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

const PASTE = 'a line of the log\n'.repeat(1000);
const NEW = 'uam.draft.new.p3';
const T3 = 'uam.draft.t3';

async function goTo(hash: string, title: string) {
  act(() => void (window.location.hash = hash));
  await waitFor(() => expect(document.querySelector('main h1')?.textContent).toBe(title), { timeout: 4000 });
}
const away = () => goTo('#task=t4', 'Bump GitHub Actions pins');
async function toNew() {
  act(() => void (window.location.hash = '#new=p3'));
  await findNewThread('notes-site');
}
const toT3 = () => goTo('#task=t3', 'Doctor: add terminal line');

function paste(text: string) {
  const event = createEvent.paste(composer(), {
    clipboardData: { files: [], types: ['text/plain'], getData: () => text },
  });
  fireEvent(composer(), event);
}
const remove = (name: string) => screen.queryByRole('button', { name: `Remove ${name}` });

/** A new thread's draft with a paste that became a file. */
async function pasted() {
  const view = renderApp('#new=p3');
  await findNewThread('notes-site');
  await view.user.type(composer(), 'Look at this');
  paste(PASTE);
  await screen.findByRole('button', { name: 'Remove pasted-text.txt' });
  return view;
}

/** Uploads that end when the test says so. */
function slowUploads() {
  const ups: {
    file: File;
    progress: (n: number) => void;
    end: (a: Partial<Attachment>) => void;
    fail: (e: Error) => void;
  }[] = [];
  const abort = vi.fn();
  vi.spyOn(api, 'upload').mockImplementation((_id, file, progress) => {
    const { promise, resolve, reject } = Promise.withResolvers<Attachment & { id: string }>();
    ups.push({
      file,
      progress,
      end: (a) => resolve({ name: file.name, mime: 'text/plain', ...a } as never),
      fail: reject,
    });
    return { done: promise, abort };
  });
  return { ups, abort };
}
test('Queue it waits for the upload that finishes while a question has the field', async () => {
  const { mock, user, up } = await uploading();
  await user.type(composer(), 'Check the log');
  composer().blur();
  const interaction = seed().tasks.find((t) => t.id === 't17')!.interactions[0];
  act(() => mock.broadcast('interaction', { session_id: 't3', interaction }));
  const queue = await screen.findByRole('button', { name: /^Queue it/ });
  await user.click(queue);
  expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);
  await act(async () => up.end({ id: 'log-file' }));
  await user.click(queue);
  await waitFor(() =>
    expect(mock.received.find((r) => r.route === 'prompt')?.body).toMatchObject({
      text: 'Check the log',
      mode: 'queue',
      attachments: ['log-file'],
    }),
  );
});

/** Thread t3 with an upload under way. */
async function uploading() {
  const { ups, abort } = slowUploads();
  const view = await openTask('t3');
  await view.user.upload(
    document.querySelector<HTMLInputElement>('form input[type="file"]')!,
    new File(['hello\n'], 'build.log', { type: 'text/plain' }),
  );
  await screen.findByText('Uploading…');
  return { ...view, up: ups[0], abort };
}

test('a long paste in a new thread is there again after another thread, and goes with the first message', async () => {
  const { user } = await pasted();
  await away();
  await toNew();
  expect(composer().value).toBe('Look at this');
  expect(remove('pasted-text.txt')).not.toBeNull();
  // An update of the page waits for a file that only the page has.
  await away();
  expect(filesWait()).toBe(true);
  await toNew();
  expect(screen.getByRole('button', { name: /^Keep pasted-text\.txt as text/ })).toBeTruthy();
  const { ups } = slowUploads();
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(ups).toHaveLength(1));
  expect(await ups[0].file.text()).toBe(PASTE);
  await act(async () => ups[0].end({ id: 'up-1', size: PASTE.length }));
  await waitFor(() => expect(window.location.hash).toMatch(/^#task=/));
  // It went: the next draft of the project starts without it.
  await toNew();
  expect(composer().value).toBe('');
  expect(remove('pasted-text.txt')).toBeNull();
  expect(filesWait()).toBe(false);
});

test('after a reload the chip says that the file is gone, and the storage never had what is in it', async () => {
  const { unmount } = await pasted();
  await waitFor(() => expect(localStorage.getItem(NEW)).toContain('pasted-text.txt'));
  expect(localStorage.getItem(NEW)).not.toContain('a line of the log');
  unmount();
  // The new page has nothing of the old one but the storage (renderApp).
  const { user } = renderApp('#new=p3');
  expect(await screen.findByText('Not kept: attach the file again')).toBeTruthy();
  expect(composer().value).toBe('Look at this');
  expect(screen.getByRole('button', { name: /^Send/ }).getAttribute('aria-disabled')).toBe('true');
  await user.click(remove('pasted-text.txt')!);
  expect(screen.getByRole('button', { name: /^Send/ }).getAttribute('aria-disabled')).toBeNull();
});

test('a first message that did not go gives its files back, also to a composer that opened since', async () => {
  const { user } = await pasted();
  const create = vi.spyOn(api, 'createSession');
  for (const opened of [false, true]) {
    let refuse: (e: Error) => void = () => {};
    create.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    await user.click(await screen.findByRole('button', { name: 'Send' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(opened ? 2 : 1));
    await away();
    if (opened) {
      await toNew();
      expect(remove('pasted-text.txt')).toBeNull();
    }
    await act(async () => refuse(new Error('the disk is full')));
    if (!opened) await toNew();
    await waitFor(() => expect(remove('pasted-text.txt')).not.toBeNull());
    await waitFor(() => expect(composer().value).toBe('Look at this'));
  }
});

test('an upload goes on while another thread shows, and its file is in the draft then', async () => {
  const { user, up, abort } = await uploading();
  await user.type(composer(), 'See the log');
  await away();
  expect(abort).not.toHaveBeenCalled();
  act(() => up.progress(0.4));
  await toT3();
  expect(await screen.findByText('40%')).toBeTruthy();
  await away();
  await act(async () => up.end({ id: 'up-1', size: 6 }));
  expect(JSON.parse(localStorage.getItem(T3)!)).toEqual({
    text: 'See the log',
    files: [],
    attachments: [{ id: 'up-1', name: 'build.log', size: 6, kind: 'text' }],
    notStored: [],
  });
  expect(filesWait()).toBe(false);
  await toT3();
  const prompt = vi.spyOn(api, 'prompt');
  await waitFor(() => expect(remove('build.log')).not.toBeNull());
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  expect(prompt.mock.calls[0][4]).toMatchObject({ attachments: ['up-1'] });
});

test('an upload that fails while another thread shows says so on its chip', async () => {
  const { up } = await uploading();
  await away();
  await act(async () => up.fail(new Error('the disk is full')));
  await toT3();
  expect(await screen.findByText('The disk is full')).toBeTruthy();
});

test.each(['it shows', 'another thread shows'])(
  'the uploads of a thread that is deleted while %s stop',
  async (when) => {
    const { mock, abort } = await uploading();
    if (when === 'another thread shows') await away();
    act(() => mock.broadcast('session_removed', { session_id: 't3' }));
    await waitFor(() => expect(abort).toHaveBeenCalledOnce());
    expect(filesWait()).toBe(false);
  },
);

test('the files of a new thread go with its project', async () => {
  const { mock } = await pasted();
  await waitFor(() => expect(localStorage.getItem(NEW)).toContain('pasted-text.txt'));
  act(() => mock.broadcast('project_removed', { project_id: 'p3' }));
  await waitFor(() => expect(composer()).toBeNull());
  expect(filesWait()).toBe(false);
  expect(localStorage.getItem(NEW)).toBeNull();
});
