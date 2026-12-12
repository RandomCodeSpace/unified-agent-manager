import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Artifact } from '../../src/api';
import { ArtifactCard, ArtifactsPanel } from '../../src/components/Artifacts';
import {
  ArtifactsContext,
  ArtifactsRevisionContext,
  PreviewContext,
  type PreviewTarget,
} from '../../src/lib/previewContext';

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

test('the card title opens its snapshot and only the history icon opens versions', async () => {
  const opened: PreviewTarget[] = [];
  const list = vi.fn();
  render(
    <PreviewContext.Provider value={(target) => opened.push(target)}>
      <ArtifactsContext.Provider value={{ openList: list, onToggle: vi.fn() }}>
        <ArtifactCard sessionId="task" callId="call-1" />
      </ArtifactsContext.Provider>
    </PreviewContext.Provider>,
  );
  const card = await screen.findByRole('region', { name: 'Published: Demo site' });
  const header = within(card.querySelector('header')!);
  const history = header.getByRole('button', { name: 'Version history, Version 1 of 2' });
  const version = header.getByText('v1');
  expect(version.closest('button')).toBeNull();
  fireEvent.click(version);
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(header.getByRole('button', { name: 'Open Demo site' }));
  expect(opened.map((t) => t.url)).toEqual(['/api/sessions/task/artifacts/0123456789abcdef/v/1/']);
  expect(opened[0].frameable).toBe(true);
  fireEvent.click(history);
  expect(list).toHaveBeenCalledOnce();
});

test('HTML starts expanded and lazy, and collapsing unloads only the selected snapshot', async () => {
  let enter: () => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(handler: (items: { isIntersecting: boolean }[]) => void) {
        enter = () => handler([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const view = render(<ArtifactCard sessionId="task" callId="call-1" />);
  const toggle = await screen.findByRole('button', { name: 'Hide inline', expanded: true });
  expect(view.container.querySelector('iframe')).toBeNull();
  act(() => enter());
  const frame = screen.getByTitle('Inline preview of Demo site, version 1');
  expect(frame.getAttribute('src')).toBe('/api/sessions/task/artifacts/0123456789abcdef/v/1/');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('name')).toBe('uam-inline');
  const resize = (source: Window, height: number) =>
    window.dispatchEvent(new MessageEvent('message', { source, data: { type: 'uam:page-height', height } }));
  resize(window, 177);
  expect(frame.style.height).toBe('');
  const source = (frame as HTMLIFrameElement).contentWindow!;
  resize(source, 185);
  expect(frame.style.height).toBe('185px');
  resize(source, -1);
  expect(frame.style.height).toBe('185px');
  fireEvent.click(toggle);
  expect(view.container.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show inline', expanded: false }));
  act(() => enter());
  expect(screen.getByTitle('Inline preview of Demo site, version 1')).not.toBe(frame);
  fireEvent.click(toggle);
  view.rerender(<ArtifactCard sessionId="task" callId="call-2" />);
  act(() => enter());
  expect(screen.getByTitle('Inline preview of Demo site, version 2').getAttribute('src')).toBe(
    '/api/sessions/task/artifacts/0123456789abcdef/v/2/',
  );
});

test('a non-HTML publication keeps Open without an inline frame', async () => {
  artifacts[0].versions[0].entry = 'report.pdf';
  render(<ArtifactCard sessionId="task" callId="call-1" />);
  expect(await screen.findByRole('button', { name: 'Open Demo site' })).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show inline' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Hide inline' })).toBeNull();
});

test('a card for the latest version offers no other, and a deleted version says it is gone', async () => {
  const view = render(<ArtifactCard sessionId="task" callId="call-2" />);
  const card = await screen.findByRole('region', { name: 'Published: Demo site' });
  expect(card.textContent).toContain('v2');
  expect(card.textContent).not.toContain('of 2');
  expect(within(card).queryByRole('button', { name: /^Open version/ })).toBeNull();
  view.unmount();
  render(<ArtifactCard sessionId="task" callId="call-gone" />);
  expect(await screen.findByText('This published version is no longer kept.')).toBeTruthy();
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

test("a card reads the list again when the Thread's artifacts change, a version deleted included", async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const view = render(
    <ArtifactsRevisionContext.Provider value={1}>
      <ArtifactCard sessionId="task" callId="call-1" />
    </ArtifactsRevisionContext.Provider>,
  );
  const card = await screen.findByRole('region', { name: 'Published: Demo site' });
  expect(within(card).getByTitle('Version 1 of 2')).toBeTruthy();
  const frame = screen.getByTitle('Inline preview of Demo site, version 1');
  artifacts = [{ ...artifacts[0], versions: [artifacts[0].versions[0]] }];
  view.rerender(
    <ArtifactsRevisionContext.Provider value={2}>
      <ArtifactCard sessionId="task" callId="call-1" />
    </ArtifactsRevisionContext.Provider>,
  );
  expect(await within(card).findByTitle('Version 1')).toBeTruthy();
  expect(card.querySelector('iframe')).toBe(frame);
  artifacts = [];
  view.rerender(
    <ArtifactsRevisionContext.Provider value={3}>
      <ArtifactCard sessionId="task" callId="call-1" />
    </ArtifactsRevisionContext.Provider>,
  );
  expect(await screen.findByText('This published version is no longer kept.')).toBeTruthy();
  expect(view.container.querySelector('iframe')).toBeNull();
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
