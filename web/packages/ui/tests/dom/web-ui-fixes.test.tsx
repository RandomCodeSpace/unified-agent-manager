import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { Lightbox } from '../../src/components/Attachments';
import { Button } from '../../src/components/ui/button';
import * as data from '../../src/mock/data';
import { composer, log, openTask, renderApp, sidebar } from './render';

// The sandboxed diagram frame does not run here: every block draws as Mermaid draws A --> B, 110 by 160.
vi.mock('../../src/lib/diagram', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/diagram')>()),
  renderDiagram: async () => ({
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="110" height="160"></svg>',
    width: 110,
    height: 160,
  }),
}));

afterEach(() => vi.restoreAllMocks());

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

describe('sidebar shelves', () => {
  test("Settled sits under the Task list's scroller and scrolls on its own within 40% of the screen; there is no Done section", async () => {
    renderApp();
    const side = await sidebar();
    // Each list scrolls in its own box, and a settled row is quiet by colour, not opacity (css.test.ts).
    const tasks = document.querySelector('ul[aria-label="Unsettled threads"]')!.parentElement!;
    expect(tasks.contains(side.getByRole('button', { name: /^Settled/ }))).toBe(false);
    expect(side.queryByRole('button', { name: /^Done/ })).toBeNull();
    expect(document.querySelector('nav[aria-label="Threads"] [data-task-row="t11"] button')).not.toBeNull();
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
    await user.hover(screen.getByRole('button', { name: /^Settings:/ }));
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).not.toBeNull());
    const tip = document.querySelector<HTMLElement>('[data-popup="tooltip"]')!;
    expect(tip.textContent).toContain('Effort, permissions and context');
    expect(tip.closest('.pointer-events-none')).not.toBeNull();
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
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - Settings'));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 401 }));
    await api.listDirs().catch(() => {});
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('UAM'));
  });
});

describe('composer attachments', () => {
  test('a text file named .png is the type the service stored: Text, no thumbnail, and no image slot', async () => {
    const state = data.seed();
    // One image per prompt, as on GPT-6 Luna.
    state.meta.providers[0].models = state.meta.providers[0].models.map((m) =>
      m.id === 'auto' ? { ...m, media: { images: true, pdf: true, max_images: 1 } } : m,
    );
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = await openTask('t3');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['not really a png\n'], 'fake.png', { type: 'image/png' }));
    const chip = () => screen.getByRole('button', { name: 'Remove fake.png' }).parentElement!;
    await waitFor(() => expect(within(chip()).getByText('17 B · Text')).toBeTruthy(), { timeout: 3000 });
    expect(chip().querySelector('img')).toBeNull();
    await user.upload(input, new File([new Uint8Array(PNG)], 'pic.png', { type: 'image/png' }));
    expect(await screen.findByRole('button', { name: 'Remove pic.png' })).toBeTruthy();
    expect(screen.queryByText(/accepts at most 1 image/)).toBeNull();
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
    await user.click((await sidebar()).getByRole('button', { name: 'Settle Bump dependencies' }));
    expect(await screen.findByText(/Could not settle the thread: stop the turn first/)).toBeTruthy();
    await user.type(composer(), 'Run the build again');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(composer().value).toBe(''));
    expect(screen.getByText(/Could not settle the thread: stop the turn first/)).toBeTruthy();
  });
});

describe('diagrams', () => {
  test('Open diagram in a Task shows the drawing scaled up to fill the lightbox', async () => {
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
    const { user } = await openTask('t3');
    // A flowchart opens in React Flow; the lightbox belongs to the Mermaid view.
    await user.click(await log().findByRole('button', { name: 'Static' }));
    await user.click(await log().findByRole('button', { name: 'Open diagram' }));
    const image = within(await screen.findByRole('dialog')).getByRole('img', { name: 'Diagram' });
    expect(image.style.getPropertyValue('--fit')).toBe('53.625dvh');
  });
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
    // As wide as the room allows, and no wider than 78dvh tall at its aspect ratio.
    const image = screen.getByRole('img', { name: 'Diagram' });
    // The box's width follows --fit, and a short window squeezes its height first, keeping the shape (css.test.ts).
    expect(image.style.getPropertyValue('--fit')).toBe('53.625dvh');
  });

  test('a picture without a size shows at most at its own size, so it never blurs', () => {
    render(<Lightbox open onOpenChange={() => {}} title="shot.png" src="/shot.png" alt="shot.png" />);
    const image = screen.getByRole('img', { name: 'shot.png' });
    // No --fit: its own width (css.test.ts).
    expect(image.style.getPropertyValue('--fit')).toBe('');
  });
});
