import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Artifact, SessionDetail } from '../../src/api';
import { ArtifactCard } from '../../src/components/Artifacts';
import { FileIndex } from '../../src/components/panel/FileIndex';
import { PublishedBar } from '../../src/components/PublishedBar';
import { LinksSection } from '../../src/components/workColumn/links';
import { ArtifactsRevisionContext, PreviewContext, type PreviewTarget } from '../../src/lib/previewContext';
import { checked } from './render';

const version = (n: number, call: string) => ({
  version: n,
  at: '2026-11-26T10:00:00Z',
  entry: 'index.html',
  files: 3,
  bytes: 2048,
  call_id: call,
});
/** The card of any version. */
const PUBLISHED = /^Published: Demo site, version \d$/;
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
    if (init?.method === 'HEAD' || /\/v\/\d+\/$/.test(url))
      return new Response(null, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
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
  const card = await screen.findByRole('region', { name: PUBLISHED });
  expect(card.querySelector('header')!.textContent).toBe('Demo siteversion 2Open');
  expect(within(card).getAllByRole('button')).toHaveLength(1);
  fireEvent.click(within(card).getByRole('button', { name: 'Open Demo site, version 2' }));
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
  await screen.findByRole('region', { name: PUBLISHED });
  expect(view.container.querySelector('iframe')).toBeNull();
  see(true);
  const frame = screen.getByTitle<HTMLIFrameElement>('Start of Demo site, version 2');
  expect(frame.getAttribute('src')).toBe('/api/sessions/task/artifacts/0123456789abcdef/v/2/');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('name')).toBe('uam-inline light paper');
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
          origin: 'null',
          data: { type: 'uam:page-height', height },
        }),
      );
    });
  };
  const first = render(<ArtifactCard sessionId="task" callId="call-2" />);
  await screen.findByRole('region', { name: PUBLISHED });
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
  // Its placeholder, with the head of 44px and the edge of 1px on each side, is as high.
  expect((next.container.firstChild as HTMLElement).style.maxHeight).toBe('166px');
  await screen.findByRole('region', { name: PUBLISHED });
  expect(slot().style.maxHeight).toBe('120px');
});

test('an older version and a file that is no page are one row', async () => {
  const old = render(<ArtifactCard sessionId="task" callId="call-1" />);
  const row = await screen.findByRole('region', { name: PUBLISHED });
  expect(row.textContent).toBe('Demo siteversion 1Open');
  expect(row.querySelector('[role="presentation"]')).toBeNull();
  old.unmount();
  // The next time its placeholder is one row as well.
  const again = render(<ArtifactCard sessionId="task" callId="call-1" />);
  expect((again.container.firstChild as HTMLElement).style.maxHeight).toBe('46px');
  await screen.findByRole('region', { name: PUBLISHED });
  again.unmount();
  artifacts[0].versions[1].entry = 'report.pdf';
  render(<ArtifactCard sessionId="task" callId="call-2" />);
  expect((await screen.findByRole('region', { name: PUBLISHED })).textContent).toBe('Demo siteversion 2Open');
  expect(document.querySelector('[role="presentation"]')).toBeNull();
});

test('a deleted version says it is gone', async () => {
  render(<ArtifactCard sessionId="task" callId="call-gone" />);
  expect(await screen.findByText('This published version is no longer kept.')).toBeTruthy();
});

/** The line above version 2 in the panel, with what it was asked to do. */
function showBar() {
  const opened: PreviewTarget[] = [];
  const asked = { reload: vi.fn(), source: vi.fn(), phone: vi.fn(), close: vi.fn() };
  const Bar = ({ version = 2, open = true }: { version?: number; open?: boolean }) => {
    return (
      <PublishedBar
        sessionId="task"
        target={{ url: `/api/sessions/task/artifacts/0123456789abcdef/v/${version}/`, name: 'Demo site' }}
        published={{ artifact: '0123456789abcdef', version }}
        open={open}
        onReload={asked.reload}
        source={false}
        onSource={asked.source}
        phone={false}
        onPhone={asked.phone}
        onClose={asked.close}
      />
    );
  };
  const head = (now: { version?: number; open?: boolean }) => (
    <PreviewContext.Provider value={(target) => opened.push(target)}>
      <Bar {...now} />
    </PreviewContext.Provider>
  );
  const view = render(head({}));
  return { opened, asked, now: (state: { version?: number; open?: boolean }) => view.rerender(head(state)) };
}

test("the page's line opens another version and has the rare actions in its menu", async () => {
  const user = userEvent.setup();
  const { opened, asked, now } = showBar();
  expect(screen.getByRole('link', { name: 'Open in new tab' }).getAttribute('href')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/',
  );
  await user.click(await screen.findByRole('button', { name: 'Version 2, choose another' }));
  const versions = await screen.findAllByRole('menuitemradio');
  expect(versions.map((v) => v.textContent?.slice(0, 9))).toEqual(['Version 2', 'Version 1']);
  expect(checked(versions[0])).toBe('true');
  await user.click(versions[1]);
  expect(opened.map((t) => t.published)).toEqual([{ artifact: '0123456789abcdef', version: 1 }]);
  // The keyboard stays at the menu of the versions.
  now({ version: 1 });
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Version 1, choose another' })),
  );
  now({});

  await user.click(screen.getByRole('button', { name: 'Page actions' }));
  expect((await screen.findByRole('menuitem', { name: 'Download' })).getAttribute('href')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/?download=1',
  );
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Source' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Phone width' }));
  await user.click(screen.getByRole('menuitem', { name: 'Read again' }));
  expect([asked.source, asked.phone, asked.reload].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  expect(asked.source.mock.calls[0][0]).toBe(true);
});

test('deleting a version asks first, then shows the newest one that is left, or closes', async () => {
  const user = userEvent.setup();
  const { opened, asked } = showBar();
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
  const only = showBar();
  await remove();
  await waitFor(() => expect(only.asked.close).toHaveBeenCalledOnce());
  expect(only.opened).toEqual([]);
});

test('a deletion that ends late does nothing to a panel that shows another version or is closed', async () => {
  const user = userEvent.setup();
  let answer: (() => void)[] = [];
  const plain = vi.mocked(fetch).getMockImplementation()!;
  let refuse = false;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method !== 'DELETE') return plain(input, init);
    await new Promise<void>((done) => answer.push(done));
    return refuse ? Response.json({ error: 'no' }, { status: 500 }) : plain(input, init);
  });
  const { opened, asked, now } = showBar();
  const remove = async () => {
    await screen.findByRole('button', { name: 'Version 2, choose another' });
    await user.click(screen.getByRole('button', { name: 'Page actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete this version' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete version 2?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(answer).toHaveLength(1));
  };
  const end = () =>
    act(async () => {
      answer.forEach((done) => done());
      answer = [];
      await new Promise((done) => setTimeout(done, 20));
    });
  for (const elsewhere of [{ version: 1 }, { open: false }]) {
    now({});
    await remove();
    now(elsewhere);
    await end();
    expect(opened).toEqual([]);
    expect(asked.close).not.toHaveBeenCalled();
  }
  // A failure belongs to the version that it is about.
  refuse = true;
  now({});
  await remove();
  now({ version: 1 });
  await end();
  expect(screen.queryByRole('alert')).toBeNull();
  now({});
  await remove();
  await end();
  expect(screen.getByRole('alert').textContent).toMatch(/^Could not delete/);
  now({ version: 1 });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a version that was deleted elsewhere says so, and the others are still there', async () => {
  const user = userEvent.setup();
  artifacts[0].versions.pop();
  const { opened } = showBar();
  expect(await screen.findByText('This version is no longer kept.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Page actions' }));
  await screen.findByRole('menuitem', { name: 'Read again' });
  expect(screen.queryByRole('menuitem', { name: 'Delete this version' })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Version 2, choose another' }));
  await user.click(await screen.findByRole('menuitemradio', { name: /^Version 1/ }));
  expect(opened.map((t) => t.published?.version)).toEqual([1]);
});

/** The start of the tab Files of a Thread that published pages. */
const index = (opened: PreviewTarget[] = [], revision = 1) => (
  <FileIndex
    session={{ id: 'task', workdir: '/w/shop', artifacts: 2, artifacts_revision: revision } as unknown as SessionDetail}
    dir=""
    open={[]}
    onShow={() => {}}
    onOpen={(target) => opened.push(target)}
  />
);

test('Files keeps one row per page when two pages share a version number and one advances', async () => {
  artifacts.push({ ...artifacts[0], id: '1234567890abcdef', title: 'Second page' });
  const { rerender } = render(index());
  const pages = within(await screen.findByRole('region', { name: 'Published pages' }));
  expect(pages.getAllByRole('listitem')).toHaveLength(2);
  artifacts[0] = { ...artifacts[0], versions: [...artifacts[0].versions, version(3, 'call-3')] };
  rerender(index([], 2));
  await pages.findByRole('button', { name: '3 versions of Demo site' });
  expect(pages.getAllByRole('listitem')).toHaveLength(2);
  expect(pages.getByRole('button', { name: '2 versions of Second page' })).toBeTruthy();
});

test('Files lists the pages with their newest version, the older ones below, and deletes one after a question at its place', async () => {
  const user = userEvent.setup();
  const opened: PreviewTarget[] = [];
  render(index(opened));
  const pages = within(await screen.findByRole('region', { name: 'Published pages' }));
  const rows = () => pages.getAllByRole('listitem').map((li) => within(li).getAllByRole('button')[0].textContent);
  expect(rows()).toEqual(['Demo site']);
  await user.click(pages.getByRole('button', { name: '2 versions of Demo site' }));
  expect(rows()).toEqual(['Demo site', 'Version 1 of Demo site']);
  await user.click(pages.getByRole('button', { name: 'Version 1 of Demo site' }));
  await user.click(pages.getByRole('button', { name: 'Demo site' }));
  expect(opened.map((t) => t.url)).toEqual([
    '/api/sessions/task/artifacts/0123456789abcdef/v/1/',
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/',
  ]);
  const act = async (row: string, item: string) => {
    await user.click(pages.getByRole('button', { name: `Actions for ${row}` }));
    return screen.findByRole('menuitem', { name: item });
  };
  expect((await act('Demo site', 'Open in new tab')).getAttribute('href')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/',
  );
  await user.keyboard('{Escape}');
  await user.click(await act('version 1 of Demo site', 'Delete version 1…'));
  // Nothing goes without the answer.
  await user.click(await screen.findByRole('button', { name: /^Cancel: Delete version 1/ }));
  expect(deleted).toEqual([]);
  await user.click(await act('version 1 of Demo site', 'Delete version 1…'));
  expect(screen.getByText('Delete version 1 of “Demo site”? The other versions stay.')).toBeTruthy();
  await user.click(await screen.findByRole('button', { name: 'Delete version' }));
  await waitFor(() => expect(deleted).toEqual(['/api/sessions/task/artifacts/0123456789abcdef/versions/1']));
  await waitFor(() => expect(rows()).toEqual(['Demo site']));
  // With one version left the page goes as a whole.
  await user.click(await act('Demo site', 'Delete page…'));
  expect(screen.getByText('Delete “Demo site”? The files in the thread folder stay.')).toBeTruthy();
});

test("a card reads the list again when the Thread's artifacts change: a newer version makes it a row", async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const at = (revision: number) => (
    <ArtifactsRevisionContext.Provider value={revision}>
      <ArtifactCard sessionId="task" callId="call-2" />
    </ArtifactsRevisionContext.Provider>
  );
  const view = render(at(1));
  const card = await screen.findByRole('region', { name: PUBLISHED });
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

test('the cards and the list of one Thread share one request per revision', async () => {
  render(
    <ArtifactsRevisionContext.Provider value={7}>
      <ArtifactCard sessionId="task" callId="call-1" />
      <ArtifactCard sessionId="task" callId="call-2" />
      {index([], 7)}
    </ArtifactsRevisionContext.Provider>,
  );
  expect(await screen.findAllByRole('region', { name: PUBLISHED })).toHaveLength(2);
  await screen.findByRole('region', { name: 'Published pages' });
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
        sessionId="task"
        links={{ pages: 7 }}
        actions={{
          openChanges: noop,
          openEvidence: noop,
          openPages: list,
        }}
      />
    </PreviewContext.Provider>,
  );
  const row = await screen.findByRole('button', { name: /^Demo site v2 ?\. Open the page$/ });
  expect(row.textContent!.replace(/\s+/g, ' ').trim()).toBe('Demo site v2. Open the page');
  expect(screen.getAllByRole('button', { name: /\. Open the page$/ })).toHaveLength(5);
  fireEvent.click(row);
  expect(opened.map((t) => t.published)).toEqual([{ artifact: '0123456789abcdef', version: 2 }]);
  fireEvent.click(screen.getByRole('button', { name: 'Published pages 7' }));
  expect(list).toHaveBeenCalledOnce();
});
