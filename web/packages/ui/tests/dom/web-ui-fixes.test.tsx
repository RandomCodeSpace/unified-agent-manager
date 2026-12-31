import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { ImageThumbs, Lightbox } from '../../src/components/Attachments';
import { Button } from '../../src/components/ui/button';
import * as data from '../../src/mock/data';
import { composer, log, openTask, renderApp, rowAction, sidebar } from './render';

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
  test('a tip never takes the pointer: the permissions tip over the message box lets a press through to it', async () => {
    const { user } = await openTask('t3');
    await user.hover(screen.getByRole('button', { name: /^Permissions:/ }));
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).not.toBeNull());
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tip.textContent).toContain('Permissions: Safe');
    expect(tip.closest('[data-by]')!.getAttribute('data-by')).toBe('pointer');
    // The design system's style sheet lets a press through a tip that the pointer opened.
    const css = readFileSync(createRequire(import.meta.url).resolve('@nodaic/ui/css/tooltip.css'), 'utf8');
    expect(css).toMatch(/\.nd-tooltip-place:not\(\[data-by=['"]?press['"]?\]\)\s*\{\s*pointer-events:\s*none/);
  });
});

describe('log out', () => {
  test('the sign-in screen has the plain title and no Settings fragment', async () => {
    vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
    vi.spyOn(api, 'logout').mockResolvedValue(undefined);
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await waitFor(() => expect(document.title).toMatch(/UAM · 4 working - Settings$/));
    await user.click(await screen.findByRole('button', { name: 'UAM and access', exact: true }));
    await user.click(await screen.findByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('UAM'));
    expect(window.location.hash).toBe('');
  });

  test('a session that ends under an open view shows the sign-in screen with the plain title', async () => {
    renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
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
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^New thread in /));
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
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^New thread in /));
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
    // The window is as large as the screen, and the picture fits itself in it, with zoom (Nodaic).
    const viewer = await screen.findByRole('dialog', { name: 'Flowchart' });
    await waitFor(() => expect(viewer.querySelector('.nd-graph-picture svg')).not.toBeNull());
    expect(viewer.closest('[data-size]')?.getAttribute('data-size')).toBe('full');
  });
});

test('one picture alone shows larger than some in a row', () => {
  const images = ['a', 'b'].map((id) => ({ id, mime: 'image/png', name: `${id}.png` }));
  const sizes = () => screen.getAllByRole('button').map((picture) => picture.getAttribute('data-size'));
  const { rerender } = render(<ImageThumbs sessionId="s" images={images} />);
  expect(sizes()).toEqual(['small', 'small']);
  rerender(<ImageThumbs sessionId="s" images={images.slice(1)} />);
  expect(sizes()).toEqual([null]);
  expect(screen.getByRole('button', { name: 'Open b.png' })).toBeTruthy();
});

describe('lightbox', () => {
  const svg =
    'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22110%22%20height%3D%22160%22%2F%3E';

  test('a drawing with its own size scales up to fill the room, keeping its shape', () => {
    render(
      <Lightbox
        open
        onOpenChange={() => {}}
        title="Diagram"
        src={svg}
        alt="Diagram"
        size={{ width: 110, height: 160 }}
      />,
    );
    // It takes the whole room of the viewer, larger than its own size, and keeps its shape in it.
    const image = screen.getByRole('img', { name: 'Diagram' });
    expect(image.classList).toContain('size-full');
    expect(image.classList).toContain('object-contain');
  });

  test('a picture without a size shows at most at its own size, so it never blurs, in a window as large as it', () => {
    render(<Lightbox open onOpenChange={() => {}} title="shot.png" src="/shot.png" alt="shot.png" />);
    const image = screen.getByRole('img', { name: 'shot.png' });
    expect(image.classList).not.toContain('size-full');
    // The window takes its size from the picture, and holds it within the screen (Nodaic).
    expect(screen.getByRole('dialog').closest('[data-size]')?.getAttribute('data-size')).toBe('content');
  });
});
