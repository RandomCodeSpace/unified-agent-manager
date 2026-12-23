import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Artifact } from '../../src/api';
import { ArtifactCard, ArtifactsPanel } from '../../src/components/Artifacts';
import { PublishedHead } from '../../src/components/PublishedHead';
import { LinksSection } from '../../src/components/workColumn/links';
import { ArtifactsRevisionContext, PreviewContext, type PreviewTarget } from '../../src/lib/previewContext';

const version = (n: number, call: string) => ({
  version: n,
  at: '2026-11-26T10:00:00Z',
  entry: 'index.html',
  files: 3,
  bytes: 2048,
  call_id: call,
});
let artifacts: Artifact[];
const deleted: string[] = [];

beforeEach(() => {
  artifacts = [
    {
      id: '0123456789abcdef',
      title: 'Demo site',
      source: 'site',
      versions: [version(1, 'call-1'), version(2, 'call-2')],
    },
  ];
  deleted.length = 0;
  localStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (init?.method === 'DELETE') {
      deleted.push(url);
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/api/sessions/task/artifacts')) return Response.json({ artifacts });
    throw new Error(`Unexpected request: ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('the newest version shows the start of the page, and its one button opens it', async () => {
  const opened: PreviewTarget[] = [];
  render(
    <PreviewContext.Provider value={(target) => opened.push(target)}>
      <ArtifactCard sessionId="task" callId="call-2" />
    </PreviewContext.Provider>,
  );
  const card = await screen.findByRole('region', { name: 'Published: Demo site' });
  expect(card.querySelector('header')!.textContent).toBe('Demo siteversion 2Open');
  expect(within(card).getAllByRole('button')).toHaveLength(1);
  fireEvent.click(within(card).getByRole('button', { name: 'Open Demo site' }));
  // A press anywhere on the picture does the same.
  fireEvent.click(card.querySelector('[role="presentation"]')!);
  expect(opened.map((t) => t.url)).toEqual(Array(2).fill('/api/sessions/task/artifacts/0123456789abcdef/v/2/'));
  expect(opened[0]).toMatchObject({ frameable: true, published: { artifact: '0123456789abcdef', version: 2 } });
});

/** An observer whose `see` says whether the page is near the reader. */
function watchNearness() {
  let tell: (items: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(handler: typeof tell) {
        tell = handler;
      }
      observe() {}
      disconnect() {}
    },
  );
  return (near: boolean) => act(() => tell([{ isIntersecting: near }]));
}

test('the page is a still picture that exists only near the reader', async () => {
  const see = watchNearness();
  const view = render(<ArtifactCard sessionId="task" callId="call-2" />);
  await screen.findByRole('region', { name: 'Published: Demo site' });
  expect(view.container.querySelector('iframe')).toBeNull();
  see(true);
  const frame = screen.getByTitle<HTMLIFrameElement>('Start of Demo site, version 2');
  expect(frame.getAttribute('src')).toBe('/api/sessions/task/artifacts/0123456789abcdef/v/2/');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('name')).toBe('uam-inline');
  expect(frame.getAttribute('scrolling')).toBe('no');
  expect(frame.getAttribute('tabindex')).toBe('-1');
  expect(frame.hasAttribute('inert')).toBe(true);
  see(false);
  expect(view.container.querySelector('iframe')).toBeNull();
});

test('the card keeps the height of its first draw; the measured height of a short page counts from the next one', async () => {
  const see = watchNearness();
  const slot = () => document.querySelector<HTMLElement>('[role="presentation"]')!;
  const fade = () => slot().querySelector('.bg-linear-to-t');
  const measure = (height: unknown, source?: Window) => {
    const frame = screen.getByTitle<HTMLIFrameElement>('Start of Demo site, version 2');
    Object.defineProperty(frame, 'clientHeight', { value: 350, configurable: true });
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: source ?? frame.contentWindow!,
          data: { type: 'uam:page-height', height },
        }),
      );
    });
  };
  const first = render(<ArtifactCard sessionId="task" callId="call-2" />);
  await screen.findByRole('region', { name: 'Published: Demo site' });
  see(true);
  expect(fade()).toBeNull();
  measure(900, window);
  measure(-1);
  measure('900');
  expect(fade()).toBeNull();
  measure(900);
  expect(fade()).toBeTruthy();
  measure(120);
  expect(fade()).toBeNull();
  expect(slot().style.maxHeight).toBe('');
  first.unmount();
  const next = render(<ArtifactCard sessionId="task" callId="call-2" />);
  // Its placeholder, with the head of 44px, is as high.
  expect((next.container.firstChild as HTMLElement).style.maxHeight).toBe('164px');
  await screen.findByRole('region', { name: 'Published: Demo site' });
  expect(slot().style.maxHeight).toBe('120px');
});

test('an older version and a file that is no page are one row', async () => {
  const old = render(<ArtifactCard sessionId="task" callId="call-1" />);
  const row = await screen.findByRole('region', { name: 'Published: Demo site' });
  expect(row.textContent).toBe('Demo siteversion 1Open');
  expect(row.querySelector('[role="presentation"]')).toBeNull();
  old.unmount();
  // The next time its placeholder is one row as well.
  const again = render(<ArtifactCard sessionId="task" callId="call-1" />);
  expect((again.container.firstChild as HTMLElement).style.maxHeight).toBe('44px');
  await screen.findByRole('region', { name: 'Published: Demo site' });
  again.unmount();
  artifacts[0].versions[1].entry = 'report.pdf';
  render(<ArtifactCard sessionId="task" callId="call-2" />);
  expect((await screen.findByRole('region', { name: 'Published: Demo site' })).textContent).toBe(
    'Demo siteversion 2Open',
  );
  expect(document.querySelector('[role="presentation"]')).toBeNull();
});

test('a deleted version says it is gone', async () => {
  render(<ArtifactCard sessionId="task" callId="call-gone" />);
  expect(await screen.findByText('This published version is no longer kept.')).toBeTruthy();
});

/** The head of the panel for version 2, with what it was asked to do. */
function showHead(published = { artifact: '0123456789abcdef', version: 2 }) {
  const opened: PreviewTarget[] = [];
  const asked = { reload: vi.fn(), source: vi.fn(), phone: vi.fn(), close: vi.fn() };
  const Head = () => {
    const close = useRef<HTMLButtonElement>(null);
    return (
      <PublishedHead
        sessionId="task"
        target={{ url: '/api/sessions/task/artifacts/0123456789abcdef/v/2/', name: 'Demo site' }}
        published={published}
        onReload={asked.reload}
        source={false}
        onSource={asked.source}
        phone={false}
        onPhone={asked.phone}
        closeButton={close}
        onClose={asked.close}
      />
    );
  };
  render(
    <PreviewContext.Provider value={(target) => opened.push(target)}>
      <Head />
    </PreviewContext.Provider>,
  );
  return { opened, asked };
}

test("the panel's head opens another version and has the rare actions in its menu", async () => {
  const user = userEvent.setup();
  const { opened, asked } = showHead();
  expect(screen.getByRole('link', { name: 'Open in new tab' }).getAttribute('href')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/',
  );
  await user.click(await screen.findByRole('button', { name: 'Version 2, choose another' }));
  const versions = await screen.findAllByRole('menuitemradio');
  expect(versions.map((v) => v.textContent?.slice(0, 9))).toEqual(['Version 2', 'Version 1']);
  expect(versions[0].getAttribute('aria-checked')).toBe('true');
  await user.click(versions[1]);
  expect(opened.map((t) => t.published)).toEqual([{ artifact: '0123456789abcdef', version: 1 }]);

  await user.click(screen.getByRole('button', { name: 'Page actions' }));
  expect((await screen.findByRole('menuitem', { name: 'Download' })).getAttribute('href')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/?download=1',
  );
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Source' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Phone width' }));
  await user.click(screen.getByRole('menuitem', { name: 'Reload' }));
  expect([asked.source, asked.phone, asked.reload].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  expect(asked.source.mock.calls[0][0]).toBe(true);
});

test('deleting a version asks first, then shows the newest one that is left, or closes', async () => {
  const user = userEvent.setup();
  const { opened, asked } = showHead();
  await screen.findByRole('button', { name: 'Version 2, choose another' });
  const remove = async () => {
    await user.click(screen.getByRole('button', { name: 'Page actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete this version' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete version 2?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  };
  await remove();
  await waitFor(() => expect(opened.map((t) => t.published?.version)).toEqual([1]));
  expect(deleted).toEqual(['/api/sessions/task/artifacts/0123456789abcdef/versions/2']);
  expect(asked.close).not.toHaveBeenCalled();
  cleanup();
  artifacts[0].versions.shift();
  const only = showHead();
  await remove();
  await waitFor(() => expect(only.asked.close).toHaveBeenCalledOnce());
  expect(only.opened).toEqual([]);
});

test('the published pages panel lists versions newest first, opens one and deletes one after confirming', async () => {
  const opened: PreviewTarget[] = [];
  render(
    <ArtifactsPanel
      sessionId="task"
      revision={1}
      inline
      open
      onClose={() => {}}
      onClosed={() => {}}
      onOpen={(target) => opened.push(target)}
    />,
  );
  const versions = await screen.findByRole('list', { name: 'Versions of Demo site' });
  expect(
    within(versions)
      .getAllByRole('listitem')
      .map((li) => li.textContent?.slice(0, 9)),
  ).toEqual(['Version 2', 'Version 1']);
  fireEvent.click(screen.getByRole('button', { name: 'Open version 1 of Demo site' }));
  expect(opened[0].url).toBe('/api/sessions/task/artifacts/0123456789abcdef/v/1/');
  expect(screen.getByRole('link', { name: 'Open version 2 of Demo site in a new tab' }).getAttribute('href')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Delete version 1 of Demo site' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Delete version 1?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(deleted).toEqual(['/api/sessions/task/artifacts/0123456789abcdef/versions/1']));
  await waitFor(() => expect(within(versions).getAllByRole('listitem')).toHaveLength(1));
});

test("a card reads the list again when the Thread's artifacts change: a newer version makes it a row", async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const at = (revision: number) => (
    <ArtifactsRevisionContext.Provider value={revision}>
      <ArtifactCard sessionId="task" callId="call-2" />
    </ArtifactsRevisionContext.Provider>
  );
  const view = render(at(1));
  const card = await screen.findByRole('region', { name: 'Published: Demo site' });
  const frame = card.querySelector('iframe');
  expect(frame).toBeTruthy();
  artifacts = [{ ...artifacts[0], versions: artifacts[0].versions.slice(1) }];
  view.rerender(at(2));
  await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2));
  expect(card.querySelector('iframe')).toBe(frame);
  artifacts = [{ ...artifacts[0], versions: [...artifacts[0].versions, version(3, 'call-3')] }];
  view.rerender(at(3));
  await waitFor(() => expect(card.querySelector('iframe')).toBeNull());
  expect(card.textContent).toBe('Demo siteversion 2Open');
  artifacts = [];
  view.rerender(at(4));
  expect(await screen.findByText('This published version is no longer kept.')).toBeTruthy();
});

test('the cards and the panel of one Thread share one list request per revision', async () => {
  render(
    <ArtifactsRevisionContext.Provider value={7}>
      <ArtifactCard sessionId="task" callId="call-1" />
      <ArtifactCard sessionId="task" callId="call-2" />
      <ArtifactsPanel
        sessionId="task"
        revision={7}
        inline
        open
        onClose={() => {}}
        onClosed={() => {}}
        onOpen={() => {}}
      />
    </ArtifactsRevisionContext.Provider>,
  );
  expect(await screen.findAllByRole('region', { name: 'Published: Demo site' })).toHaveLength(2);
  await screen.findByRole('list', { name: 'Versions of Demo site' });
  expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/artifacts'))).toHaveLength(1);
});

test('the work column names the newest five pages with their versions, and a press opens one', async () => {
  artifacts = [
    artifacts[0],
    ...Array.from({ length: 6 }, (_, i) => ({ ...artifacts[0], id: `${i}`.repeat(16), title: `Page ${i}` })),
  ];
  const opened: PreviewTarget[] = [];
  const noop = () => {};
  const list = vi.fn();
  render(
    <PreviewContext.Provider value={(target) => opened.push(target)}>
      <LinksSection
        session={{ id: 'task' } as Parameters<typeof LinksSection>[0]['session']}
        links={{ pages: 7, charts: 0 }}
        actions={{
          openChanges: noop,
          openEvidence: noop,
          toggleArtifacts: list,
          toggleCharts: noop,
          toggleSpec: noop,
        }}
      />
    </PreviewContext.Provider>,
  );
  const row = await screen.findByRole('button', { name: 'Open Demo site, version 2' });
  expect(row.textContent).toBe('Demo sitev2');
  expect(screen.getAllByRole('button', { name: /^Open / })).toHaveLength(5);
  fireEvent.click(row);
  expect(opened.map((t) => t.published)).toEqual([{ artifact: '0123456789abcdef', version: 2 }]);
  fireEvent.click(screen.getByRole('button', { name: 'Published pages, 7' }));
  expect(list).toHaveBeenCalledOnce();
});
