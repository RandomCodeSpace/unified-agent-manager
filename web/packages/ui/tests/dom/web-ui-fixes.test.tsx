import { ViewerPlace } from '@nodaic/ui';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { ImageThumbs } from '../../src/components/Attachments';
import { Button } from '../../src/components/ui/button';
import * as data from '../../src/mock/data';
import {
  composer,
  findNewThread,
  log,
  modelButton,
  openTask,
  projectRow,
  renderApp,
  rowAction,
  sidebar,
} from './render';

afterEach(() => vi.restoreAllMocks());

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

describe('sidebar shelves', () => {
  test("Settled sits under the Task list's scroller and scrolls on its own within 40% of the screen; there is no Done section", async () => {
    const { user } = renderApp();
    const side = await sidebar();
    // Each list scrolls in its own box, and a settled row is quiet by colour, not opacity (css.test.ts).
    const tasks = document.querySelector('ul[aria-label="Unsettled threads"]')!.parentElement!;
    const settled = side.getByRole('button', { name: /^Settled/ });
    expect(tasks.contains(settled)).toBe(false);
    expect(side.queryByRole('button', { name: /^Done/ })).toBeNull();
    await user.click(settled);
    expect(side.getByRole('list', { name: 'Settled threads' }).querySelector('[data-key="t11"]')).not.toBeNull();
  });
});

describe('buttons', () => {
  test('a loading button keeps its name: the label turns transparent, not hidden', () => {
    // What Tailwind compiles `invisible` and `opacity-0` to; happy-dom applies it when it names the button.
    const style = document.createElement('style');
    style.textContent = '.invisible { visibility: hidden } .opacity-0 { opacity: 0 }';
    document.head.append(style);
    try {
      render(<Button loading>Save token prices</Button>);
      expect(screen.getByRole('button', { name: 'Save token prices' }).getAttribute('aria-busy')).toBe('true');
    } finally {
      style.remove();
    }
  });
});

describe('tooltips', () => {
  test('a tip never takes the pointer: the tip of the model button over the message box lets a press through to it', async () => {
    const { user } = await openTask('t3');
    await user.hover(await modelButton());
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).not.toBeNull());
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tip.textContent).toContain('Permissions: Safe');
    expect(tip.closest('[data-by]')!.getAttribute('data-by')).toBe('pointer');
    // The design system's style sheet lets a press through a tip that the pointer opened.
    const css = readFileSync(createRequire(import.meta.url).resolve('@nodaic/ui/css/tooltip.css'), 'utf8');
    expect(css).toMatch(
      /\.nd-tooltip-place:not\(\[data-by=['"]?press['"]?\](,\s*\[data-explains\])?\)\s*\{\s*pointer-events:\s*none/,
    );
    // Only the text behind an info mark can be reached with the pointer.
    expect(tip.closest('[data-explains]')).toBeNull();
  });
});

describe('log out', () => {
  test('the sign-in screen has the plain title and no Settings fragment', async () => {
    vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
    vi.spyOn(api, 'logout').mockResolvedValue(undefined);
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Features' });
    await waitFor(() => expect(document.title).toMatch(/UAM · 4 working - Settings$/));
    await user.click(await screen.findByRole('link', { name: 'Access' }));
    await user.click(await screen.findByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('UAM'));
    expect(window.location.hash).toBe('');
  });

  test('a session that ends under an open view shows the sign-in screen with the plain title', async () => {
    renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Features' });
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Settings'));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 401 }));
    await api.listDirs().catch(() => {});
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('UAM'));
  });
});

describe('composer attachments', () => {
  test('a text file named .png is the type the service stored: Text, no thumbnail', async () => {
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['not really a png\n'], 'fake.png', { type: 'image/png' }));
    const chip = () => screen.getByRole('button', { name: 'Remove fake.png' }).parentElement!;
    await waitFor(() => expect(within(chip()).getByText('17 B · Text')).toBeTruthy(), { timeout: 3000 });
    expect(chip().querySelector('img')).toBeNull();
  });

  test('a thumbnail read after the upload came back as text stays off the chip', async () => {
    let thumbnail: (() => void) | undefined;
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      thumbnail = () => {
        Object.defineProperty(this, 'result', {
          configurable: true,
          value: 'data:image/png;base64,bm90IHJlYWxseSBhIHBuZwo=',
        });
        this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
      };
    });
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['not really a png\n'], 'fake.png', { type: 'image/png' }));
    const chip = () => screen.getByRole('button', { name: 'Remove fake.png' }).parentElement!;
    await waitFor(() => expect(within(chip()).getByText('17 B · Text')).toBeTruthy(), { timeout: 3000 });
    act(() => thumbnail!());
    expect(chip().querySelector('img')).toBeNull();
  });

  test('an image the name did not reveal shows its stored copy once the service has it', async () => {
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    // No extension and no browser type: the composer guesses text, the service sniffs a PNG.
    await user.upload(input, new File([new Uint8Array(PNG)], 'screenshot', { type: '' }));
    const chip = () => screen.getByRole('button', { name: 'Remove screenshot' }).parentElement!;
    await waitFor(() => expect(within(chip()).getByText('12 B · Image')).toBeTruthy(), { timeout: 3000 });
    expect(chip().querySelector('img')?.getAttribute('src')).toMatch(/\/api\/sessions\/t3\/attachments\/.+/);
  });

  test("a new Task's first message that fails keeps a text file named .png as Text in its draft", async () => {
    vi.spyOn(api, 'prompt').mockRejectedValue(new Error('the service is busy'));
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['not really a png\n'], 'fake.png', { type: 'image/png' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(await screen.findByText(/its first message was not sent/)).toBeTruthy();
    const chip = (await screen.findByRole('button', { name: 'Remove fake.png' })).parentElement!;
    expect(within(chip).getByText('17 B · Text')).toBeTruthy();
    expect(chip.querySelector('img')).toBeNull();
  });

  test("a new Thread's first-message notice clears once a later message from that Thread is accepted", async () => {
    vi.spyOn(api, 'prompt').mockRejectedValueOnce(new ApiError(413, 'prompt is too large'));
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    await user.type(composer(), 'Summarize the build log');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(await screen.findByText(/its first message was not sent: prompt is too large/)).toBeTruthy();
    // The message is back in the composer; sent again, the service takes it.
    await waitFor(() => expect(composer().value).toBe('Summarize the build log'));
    await user.click(composer());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByText(/its first message was not sent/)).toBeNull());
  });

  test('a message the Thread takes leaves a notice about something else', async () => {
    const { user } = await openTask('t10');
    vi.spyOn(api, 'stage').mockRejectedValueOnce(new ApiError(409, 'stop the turn first'));
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    expect(await screen.findByText(/Could not settle the thread: stop the turn first/)).toBeTruthy();
    await user.type(composer(), 'Run the build again');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(composer().value).toBe(''));
    expect(screen.getByText(/Could not settle the thread: stop the turn first/)).toBeTruthy();
  });
});

describe('diagrams', () => {
  test('the large view of a diagram in a Task shows the drawing scaled up to fill the lightbox', async () => {
    const state = data.seed();
    const t3 = state.tasks.find((t) => t.id === 't3')!;
    t3.items = [
      ...t3.items,
      {
        id: 'i-diagram',
        kind: 'assistant',
        time: new Date().toISOString(),
        text: '```mermaid\ngraph TD; A[Start]-->B[Done]\n```',
      },
    ];
    vi.spyOn(data, 'seed').mockReturnValue(state);
    // Nodaic draws a diagram that is near the view, and happy-dom reports no place: all of the page is near.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly tell: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
        observe(target: Element) {
          this.tell([{ target, isIntersecting: true }]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const { user } = await openTask('t3');
    const large = await log().findByRole('button', { name: 'Large view' });
    await waitFor(() =>
      expect(large.hasAttribute('disabled') || large.getAttribute('aria-disabled') === 'true').toBe(false),
    );
    await user.click(large);
    // The drawing opens in the content and keeps the controls that change its scale.
    const viewer = await screen.findByRole('dialog', { name: 'Flowchart' });
    await waitFor(() => expect(viewer.querySelector('.nd-graph-picture svg')).not.toBeNull());
    expect(viewer.closest('.nd-viewer-place')).toBeTruthy();
    expect(within(viewer).getByRole('button', { name: 'Zoom in' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(large));
  });
});

test('one picture alone shows larger than some in a row', () => {
  const images = ['a', 'b'].map((id) => ({ id, mime: 'image/png', name: `${id}.png` }));
  const sizes = () => screen.getAllByRole('button').map((picture) => picture.getAttribute('data-size'));
  const { rerender } = render(<ImageThumbs sessionId="s" images={images} />);
  expect(sizes()).toEqual(['strip', 'strip']);
  rerender(<ImageThumbs sessionId="s" images={images.slice(1)} />);
  expect(sizes()).toEqual([null]);
  expect(screen.getByRole('button', { name: 'Open b.png' })).toBeTruthy();
});

test('a group opens at the pressed picture, and returns to the last picture that was read', async () => {
  const user = userEvent.setup();
  const images = ['a', 'b'].map((id) => ({ id, mime: 'image/png', name: `${id}.png` }));
  render(
    <ViewerPlace>
      <ImageThumbs sessionId="s" images={images} />
    </ViewerPlace>,
  );
  const first = screen.getByRole('button', { name: 'a.png' });
  await user.click(screen.getByRole('button', { name: 'b.png' }));
  const viewer = await screen.findByRole('dialog', { name: 'b.png' });
  expect(within(viewer).getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('b.png');
  await user.keyboard('{ArrowLeft}');
  await screen.findByRole('dialog', { name: 'a.png' });
  expect(within(viewer).getByRole('link', { name: 'Open original' }).getAttribute('href')).toBe(
    api.attachmentUrl('s', 'a'),
  );
  await user.click(within(viewer).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(document.activeElement).toBe(first));
});
