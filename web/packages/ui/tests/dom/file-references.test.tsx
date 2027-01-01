import { Activity, useState, type ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import type { Changes, Item, SessionDetail } from '../../src/api';
import { FileReferencesProvider } from '../../src/components/FileReferences';
import { Markdown, PlainText, SessionContext, WorkdirContext } from '../../src/components/common';
import { FilePreview } from '../../src/components/FilePreview';
import { FilesTab } from '../../src/components/panel/FilesTab';
import { Transcript } from '../../src/components/Transcript';
import { ToolRow } from '../../src/components/transcript/toolStep';
import { PanelWidth, PreviewBeside } from './panelWidth';
import {
  PlaceContext,
  newPanel,
  openFile,
  openFolder,
  showOpened,
  type FileTarget,
  type PanelPlace,
} from '../../src/lib/threadPanel';
import { PreviewContext, TempRootContext, type OpenPreview, type PreviewTarget } from '../../src/lib/previewContext';
import { stepName } from './details';
import { isBehind } from './look';
import { checked, wide } from './render';

const path = 'CODE-REVIEW-2026-10-05.md';
const items: Item[] = [
  {
    id: 'call',
    kind: 'tool',
    time: '2026-10-05T10:00:00Z',
    tool: {
      name: 'uam_show_file',
      status: 'completed',
      file_paths: [`/repo/${path}`],
      declaration: { artifact_id: 'report', path: `/repo/${path}`, title: 'Code review' },
    },
  },
  { id: 'reply', kind: 'assistant', time: '2026-10-05T10:00:01Z', text: `Written to \`${path}\`.` },
];
const text = '# Code review\n\nThe report contents are available.';

const session = { id: 'task', workdir: '/repo' } as SessionDetail;
const none = () => {};

/** The conversation with the tab Files beside it. `behind`: that is behind another tab. */
function Conversation({
  entries = items,
  working = false,
  behind = false,
  changes = null,
}: {
  entries?: Item[];
  working?: boolean;
  behind?: boolean;
  changes?: Changes | null;
}) {
  const [panel, setPanel] = useState(newPanel);
  const [image, setImage] = useState<{ target: FileTarget; from?: HTMLElement } | null>(null);
  const open: OpenPreview = (target, from) => {
    if (target.folder !== undefined) setPanel((p) => openFolder(p, target.folder));
    else if (target.image) setImage({ target, from });
    else setPanel((p) => openFile(p, { target, opener: null }));
  };
  const shown = panel.files.docs.find(({ key }) => key === panel.files.shown);
  return (
    <FileReferencesProvider sessionId="task" workdir="/repo" generation="history" active items={entries}>
      <PreviewContext.Provider value={open}>
        <PreviewBeside
          name={panel.front && (shown?.target.name ?? 'files')}
          onClose={() => setPanel(newPanel())}
          file={
            panel.front && (
              <Activity mode={behind ? 'hidden' : 'visible'}>
                <FilesTab
                  session={session}
                  panel={panel}
                  shown={!behind}
                  active
                  inline
                  changes={changes}
                  onShow={(key) => setPanel((p) => ({ ...p, files: showOpened(p.files, key) }))}
                  onOpen={open}
                  onClose={() => setPanel(newPanel())}
                  onChanges={none}
                  onComment={none}
                  onReverted={none}
                />
              </Activity>
            )
          }
        >
          <Transcript
            sessionId="task"
            workdir="/repo"
            items={entries}
            interactions={[]}
            subagents={[]}
            live={working}
            working={working}
          />
        </PreviewBeside>
        {image && (
          <FilePreview
            target={image.target}
            open
            session={session}
            inline
            onClose={() => {
              setImage(null);
              image.from?.focus();
            }}
          />
        )}
      </PreviewContext.Provider>
    </FileReferencesProvider>
  );
}

beforeEach(() => {
  // The panel stands beside the conversation.
  wide();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [{ target, isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    new DOMRect(0, 0, 100, 20),
  ] as unknown as DOMRectList);
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.closest('.nd-listing') ? measure.call(this) : new DOMRect(0, 0, 100, 20);
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path, exists: true, kind: 'file' }] });
    if (url.endsWith(`/files/view/${path}`))
      return new Response(init?.method === 'HEAD' ? null : text, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': String(new TextEncoder().encode(text).length),
        },
      });
    throw new Error(`Unexpected request: ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** An entry of the menu of the open file. */
async function action(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'File actions' }));
  return screen.findByRole('menuitem', { name });
}

/** The number of the line that the view marks and goes to. */
const marked = (root: ParentNode = document) =>
  root.querySelector('[aria-current="location"] [data-nd-new]')?.getAttribute('data-nd-new');

test('keeps the inline file preview without a declaration card', async () => {
  render(<Conversation />);
  const link = await screen.findByRole('link', { name: `Open ${path}` });
  expect(screen.queryByRole('group', { name: /^Declared file/ })).toBeNull();
  expect(screen.getAllByRole('link', { name: `Open ${path}` })).toHaveLength(1);
  fireEvent.click(link);
  expect(await screen.findByText('The report contents are available.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  await waitFor(() => expect(screen.queryByText('The report contents are available.')).toBeNull());
});

test('Esc closes the inline preview from inside it, not from a field outside it', async () => {
  render(<Conversation />);
  fireEvent.click(await screen.findByRole('link', { name: `Open ${path}` }));
  expect(await screen.findByText('The report contents are available.')).toBeTruthy();
  const field = document.body.appendChild(document.createElement('textarea'));
  onTestFinished(() => field.remove());
  field.focus();
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.getByText('The report contents are available.')).toBeTruthy();
  const close = screen.getByRole('button', { name: 'Close preview' });
  close.focus();
  fireEvent.keyDown(close, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByText('The report contents are available.')).toBeNull());
});

test('an inline file link stays a link while it is rechecked after expiry', async () => {
  const resolves = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/files/resolve')).length;
  const view = render(<Conversation />);
  await screen.findByRole('link', { name: `Open ${path}` });
  const before = resolves();
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 30_001);
  view.rerender(<Conversation entries={[items[0], { ...items[1], text: `${items[1].text} Still here.` }]} />);
  // No drop back to plain code while the answer is rechecked.
  expect(screen.getByRole('link', { name: `Open ${path}` })).toBeTruthy();
  await waitFor(() => expect(resolves()).toBe(before + 1));
  expect(screen.getByRole('link', { name: `Open ${path}` })).toBeTruthy();
});

test('a path with a cited line links to the file and marks the line in the preview', async () => {
  const code = 'src/a.go';
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path: code, exists: true, kind: 'file' }] });
    return new Response(init?.method === 'HEAD' ? null : 'package a\n\nfunc A() {}\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '26' },
    });
  });
  render(<Conversation entries={[{ ...items[1], text: `See \`${code}:3\`.` }]} />);
  const link = await screen.findByRole('link', { name: `Open ${code} at line 3` });
  expect(link.getAttribute('href')).toMatch(/\/files\/view\/src\/a\.go#L3$/);
  expect(link.textContent).toBe('a.go:3');
  fireEvent.click(link);
  await screen.findByRole('button', { name: 'Close preview' });
  await waitFor(() => expect(marked()).toBe('3'));
});

test('a bare name opens the one file the server says it means', async () => {
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve'))
      return Response.json({
        files: [
          { path: 'gen.py', exists: false, kind: 'file', target: 'tools/gen.py' },
          { path: 'none.txt', exists: false, kind: 'unavailable' },
        ],
      });
    return new Response(init?.method === 'HEAD' ? null : 'print(1)\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '9' },
    });
  });
  render(<Conversation entries={[{ ...items[1], text: 'Ran `gen.py:1` and `none.txt`.' }]} />);
  const link = await screen.findByRole('link', { name: 'Open tools/gen.py at line 1' });
  expect(link.getAttribute('href')).toMatch(/\/files\/view\/tools\/gen\.py#L1$/);
  expect(link.textContent).toBe('gen.py:1');
  expect(screen.getByText('none.txt').tagName).toBe('CODE');
});

test('a name that several files have offers them, and the chosen one opens at the cited line', async () => {
  const matches = ['a/dup.txt', 'b/dup.txt'];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).endsWith('/files/resolve'))
      return Response.json({
        files: [
          { path: 'dup.txt', exists: false, kind: 'unavailable', matches },
          { path: 'many.ts', exists: false, kind: 'unavailable', matches: ['a/many.ts', 'b/many.ts'], more: true },
        ],
      });
    return new Response(init?.method === 'HEAD' ? null : 'one\ntwo\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '8' },
    });
  });
  render(<Conversation entries={[{ ...items[1], text: 'See `dup.txt:2`, [the same](dup.txt) and `many.ts`.' }]} />);
  const [chip, worded] = await screen.findAllByRole('button', { name: /[Oo]pen dup\.txt, one of 2 files$/ });
  // The words that show come first in what a screen reader says.
  expect(worded.getAttribute('aria-label')).toBe('the same, open dup.txt, one of 2 files');
  expect([chip.textContent, worded.textContent, chip.title]).toEqual([
    'dup.txt:2',
    'the same',
    '2 files have this name',
  ]);
  expect(screen.getByRole('button', { name: 'Open many.ts, one of more than 2 files' })).toBeTruthy();
  // The menu listens as soon as its effect ran.
  await act(async () => {});
  fireEvent.click(chip);
  const menu = await screen.findByRole('menu');
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent),
  ).toEqual(matches);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'b/dup.txt' }));
  const panel = await screen.findByRole('complementary', { name: 'Preview dup.txt' });
  expect(within(panel).getByRole('heading').title).toBe('b/dup.txt');
  await waitFor(() => expect(marked(panel)).toBe('2'));
});

test("a mention has its link's box while its answer is to come; then it is the link, or code that stays code", async () => {
  let answer = () => {};
  let files = [
    { path: 'src/wait.go', exists: true, kind: 'file' },
    { path: 'docs/late.md', exists: false, kind: 'unavailable' },
    { path: 'origin/main', exists: false, kind: 'unavailable' },
  ];
  const resolves = vi.fn();
  vi.mocked(fetch).mockImplementation(async () => {
    resolves();
    await new Promise<void>((resolve) => (answer = resolve));
    return Response.json({ files });
  });
  const reply = { ...items[1], text: 'See `src/wait.go:3`, `docs/late.md` and `origin/main`.' };
  const view = render(<Conversation entries={[reply]} />);
  await waitFor(() => expect(resolves).toHaveBeenCalledTimes(1));
  const waiting = screen.getByTitle('src/wait.go:3');
  expect(waiting.tagName).toBe('SPAN');
  const before = [waiting.textContent, waiting.querySelectorAll('svg').length];
  // The name and its icon, in the size of the link.
  expect(before).toEqual(['wait.go:3', 1]);
  expect(screen.getByTitle('docs/late.md').textContent).toBe('late.md');
  // What may well be no file reads as the code it is.
  expect(screen.getByText('origin/main').tagName).toBe('CODE');
  answer();
  const link = await screen.findByRole('link', { name: 'Open src/wait.go at line 3' });
  expect([link.textContent, link.children.length]).toEqual(before);
  expect(link.querySelector('svg')).toBeTruthy();
  await waitFor(() => expect(screen.getByText('docs/late.md').tagName).toBe('CODE'));

  // The file comes later: the mention that shows stays code, a new one links.
  files = [{ path: 'docs/late.md', exists: true, kind: 'file' }];
  const made: Item = {
    id: 'made',
    kind: 'tool',
    time: '2026-10-05T10:00:02Z',
    tool: { name: 'create', status: 'completed', file_paths: ['/repo/docs/late.md'] },
  };
  view.rerender(<Conversation entries={[reply, made, { ...reply, id: 'next', text: 'Wrote `docs/late.md`.' }]} />);
  await waitFor(() => expect(resolves).toHaveBeenCalledTimes(2));
  answer();
  expect(await screen.findByRole('link', { name: 'Open docs/late.md' })).toBeTruthy();
  expect(screen.getByText('docs/late.md').tagName).toBe('CODE');
});

test("a mention that is still arriving has its link's box and is not asked for", async () => {
  render(
    <Conversation
      entries={[{ ...items[1], text: `Written to \`docs/${path}\` and more`, partial: true } as Item]}
      working
    />,
  );
  expect((await screen.findByTitle(`docs/${path}`)).textContent).toBe(path);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/files/resolve'))).toBe(false);
});

test("the panel and the tooltip name the place of a file of the project's folder, and why it comes from there", async () => {
  const why: Record<string, string> = { 'src/old.go': 'removed', 'src/lost.go': 'missing', 'shots/old.png': 'removed' };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/files/resolve'))
      return Response.json({
        files: [
          ...Object.entries(why).map(([path, from_project]) => ({ path, exists: true, kind: 'file', from_project })),
          { path: 'legacy', exists: false, kind: 'directory', from_project: 'removed' },
        ],
      });
    if (url.pathname.endsWith('/files/tree'))
      return Response.json({ files: [{ path: 'legacy/a.go', type: 'file' }], reason: '', from_project: 'removed' });
    const file = Object.keys(why).find((path) => url.pathname.endsWith(path))!;
    return new Response(init?.method === 'HEAD' ? null : 'package old\n', {
      headers: {
        'Content-Type': file.endsWith('.png') ? 'image/png' : 'text/plain',
        'Content-Length': '12',
        'Uam-From-Project': why[file],
      },
    });
  });
  const text = 'See `src/old.go`, `src/lost.go`, `shots/old.png` and `legacy/`.';
  render(<Conversation entries={[{ ...items[1], text }]} />);
  const link = await screen.findByRole('link', { name: "Open src/old.go, from the project's folder" });
  expect(link.title).toBe("src/old.go\nIn the project's folder");
  fireEvent.click(link);
  const removed = "From the project's folder. The thread's worktree was removed.";
  expect(await screen.findByText(removed)).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: "Open src/lost.go, from the project's folder" }));
  expect(
    await screen.findByText("From the project's folder. The thread's worktree does not have this file."),
  ).toBeTruthy();
  const folder = screen.getByRole('button', { name: "Open folder legacy, from the project's folder" });
  expect(folder.title).toBe("legacy\nIn the project's folder");
  fireEvent.click(folder);
  expect(await screen.findByText(removed)).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: "Open shots/old.png, from the project's folder" }));
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByText(removed)).toBeTruthy());
});

test('an absolute path into another project links to that file, named with its project; any other stays code', async () => {
  const asked: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/files/resolve')) {
      const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
      asked.push(...paths);
      const project = { id: 'p 2', name: 'Shop' };
      return Response.json({
        files: paths.map((path) =>
          path.startsWith('/shop/')
            ? { path, exists: false, kind: 'file', target: path.slice('/shop/'.length), project }
            : { path, exists: false, kind: 'unavailable' },
        ),
      });
    }
    return new Response(init?.method === 'HEAD' ? null : '<h1>Shop</h1>', {
      headers: { 'Content-Type': 'text/html', 'Content-Length': '13' },
    });
  });
  const text = 'See `/shop/web/page.html:4`, [the logo](/shop/logo.png), `/etc/hosts.txt` and `/shop/../x.go`.';
  render(<Conversation entries={[{ ...items[1], text }]} />);
  const link = await screen.findByRole('link', { name: 'Open web/page.html at line 4 of the project Shop' });
  expect(link.getAttribute('href')).toBe('/api/sessions/task/files/view/web/page.html?project=p%202#L4');
  expect(link.title).toBe('web/page.html:4\nIn the project Shop');
  expect(screen.getByRole('link', { name: 'the logo, open logo.png of the project Shop' }).textContent).toBe(
    'the logo',
  );
  expect(screen.getByText('/etc/hosts.txt').tagName).toBe('CODE');
  expect(asked).toEqual(['/shop/web/page.html', '/shop/logo.png', '/etc/hosts.txt']);
  fireEvent.click(link);
  const panel = await screen.findByRole('complementary', { name: 'Preview page.html' });
  expect(within(panel).getByRole('heading').textContent).toBe('page.htmlweb/page.html');
  expect(within(panel).getByText('Shop')).toBeTruthy();
  expect(await within(panel).findByText(/^Only this file is open\./)).toBeTruthy();
});

test("a path in plain text links when that exact file exists, with no search; the owner's own words do not", async () => {
  const bodies: unknown[] = [];
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { paths: string[] };
    bodies.push(body);
    return Response.json({
      files: body.paths.map((path) =>
        path === 'src/plain.go'
          ? { path, exists: true, kind: 'file' }
          : { path, exists: false, kind: 'unavailable', search: true },
      ),
    });
  });
  const text =
    'Changed src/plain.go:7 and lib/part.py, but not **out/none.md**, see [src/plain.go](https://a.example/x).';
  const own: Item = { id: 'own', kind: 'user', time: '2026-10-05T09:59:00Z', text: 'Look at src/plain.go please' };
  render(<Conversation entries={[own, { ...items[1], text }]} />);
  const link = await screen.findByRole('link', { name: 'Open src/plain.go at line 7' });
  expect(link.textContent).toBe('plain.go:7');
  const line = link.closest('p')!;
  await waitFor(() =>
    expect(line.textContent).toBe('Changed plain.go:7 and lib/part.py, but not out/none.md, see src/plain.go.'),
  );
  expect(
    within(line)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href')),
  ).toEqual(['/api/sessions/task/files/view/src/plain.go#L7', 'https://a.example/x']);
  expect(line.querySelector('code')).toBeNull();
  expect(screen.getByText('Look at src/plain.go please')).toBeTruthy();
  expect(bodies).toEqual([{ paths: ['src/plain.go', 'lib/part.py', 'out/none.md'] }]);
});

test("a file from the project's folder shows no change marks and no Revert of the worktree's own file, and a page stands alone", async () => {
  const why: Record<string, string> = { 'src/marks.go': '', 'src/moved.go': 'removed', 'web/moved.html': 'removed' };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/files/resolve'))
      return Response.json({ files: Object.keys(why).map((path) => ({ path, exists: true, kind: 'file' })) });
    if (url.pathname.includes('/changes')) {
      const patch = '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n';
      return Response.json({ path: 'x', patch, binary: false, truncated: false });
    }
    const file = Object.keys(why).find((path) => url.pathname.endsWith(path))!;
    return new Response(init?.method === 'HEAD' ? null : 'new\n', {
      headers: {
        'Content-Type': file.endsWith('.html') ? 'text/html' : 'text/plain',
        'Content-Length': '4',
        ...(why[file] ? { 'Uam-From-Project': why[file] } : {}),
      },
    });
  });
  const files = Object.keys(why).map((path) => ({
    path,
    status: 'modified',
    additions: 1,
    deletions: 1,
    digest: path,
  }));
  const changes = { supported: true, prefix: '', files } as unknown as Changes;
  const text = Object.keys(why)
    .map((path) => `\`${path}\``)
    .join(' and ');
  render(<Conversation entries={[{ ...items[1], text }]} changes={changes} />);
  fireEvent.click(await screen.findByRole('link', { name: 'Open src/marks.go' }));
  expect(await screen.findByRole('button', { name: 'Revert' })).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'Open src/moved.go' }));
  expect(await screen.findByText(/^From the project's folder\./)).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Open web/moved.html' }));
  expect(await screen.findByText(/^Only this file is open\./)).toBeTruthy();
});

test('a long name is cut between its letters, and one from right to left is not cut in two', async () => {
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const names = [
    `a-very-long-file-name-${family}.md`,
    'שם-קובץ-ארוך-מאוד-בעברית-כאן.md',
    'a-plain-long-component-name.test.tsx',
  ];
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
    return Response.json({ files: paths.map((path) => ({ path, exists: true, kind: 'file' })) });
  });
  render(<Conversation entries={[{ ...items[1], text: names.map((name) => `\`${name}\``).join(' ') }]} />);
  const parts = async (name: string) => {
    const link = await screen.findByRole('link', { name: `Open ${name}` });
    expect(link.textContent).toBe(name);
    // Nodaic's `FileLink` draws a long name in two parts, which only CSS shows; the text of the link stays whole.
    const drawn = link.querySelector<HTMLElement>('[data-start]');
    // The drawn parts have word joiners, so that a line never breaks at a hyphen.
    return drawn
      ? [drawn.dataset.start, drawn.dataset.end].filter(Boolean).map((part) => part!.replaceAll('\u2060', ''))
      : [link.textContent];
  };
  expect(await parts(names[0])).toEqual(['a-very-long-file-name-', `${family}.md`]);
  expect(await parts(names[1])).toEqual([names[1]]);
  expect(await parts(names[2])).toEqual([names[2].slice(0, -12), names[2].slice(-12)]);
});

test('two files of one other project are told apart by its folders, and its name stands before each', async () => {
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
    const project = { id: 'p2', name: 'Shop' };
    return Response.json({
      files: paths.map((path) =>
        path.startsWith('/shop/')
          ? { path, exists: false, kind: 'file', target: path.slice('/shop/'.length), project }
          : { path, exists: true, kind: 'file' },
      ),
    });
  });
  const text = 'See `/shop/a/twin.md`, `/shop/b/twin.md`, `/shop/GUIDE.md` and `GUIDE.md`.\n\n```\nold/GUIDE.md\n```';
  render(<Conversation entries={[{ ...items[1], text }]} />);
  await screen.findByRole('link', { name: 'Open b/twin.md of the project Shop' });
  await screen.findByRole('link', { name: 'Open GUIDE.md' });
  const shown = screen.getAllByRole('link').map((link) => link.textContent);
  expect(shown).toEqual(['Shop/a/twin.md', 'Shop/b/twin.md', 'Shop/GUIDE.md', 'GUIDE.md']);
});

for (const [gone, role, name] of [
  [path, 'complementary', `Preview ${path}`],
  // An image is over the page, so it is there that it is missed.
  ['shots/view.png', 'dialog', 'view.png'],
] as const)
  test(`one sentence says that ${gone} is gone, and the link stays`, async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (String(input).endsWith('/files/resolve'))
        return Response.json({ files: [{ path: gone, exists: true, kind: 'file' }] });
      return Response.json({ error: 'file not found' }, { status: 404 });
    });
    render(<Conversation entries={[{ ...items[1], text: `See \`${gone}\`.` }]} />);
    fireEvent.click(await screen.findByRole('link', { name: `Open ${gone}` }));
    // The answer can replace the picture with the reason it is gone.
    const panel = await waitFor(() => {
      const shown = screen.getByRole(role, { name });
      expect(within(shown).getByText('This file is no longer available.')).toBeTruthy();
      return shown;
    });
    const panels = [...screen.queryAllByRole('complementary'), ...screen.queryAllByRole('dialog')];
    expect(panels.filter((el) => !isBehind(el))).toEqual([panel]);
    // Nothing is offered for a file that is not there.
    expect(within(panel).queryByRole('link')).toBeNull();
    expect(screen.getByRole('link', { name: `Open ${gone}`, hidden: true })).toBeTruthy();
  });

test('in a table a file is the same chip, never cut; one that is gone is code with its folder muted', async () => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/files/resolve'))
      return Response.json({
        files: [
          { path: 'fixtures/README.md', exists: true, kind: 'file' },
          { path: 'README.md', exists: true, kind: 'file' },
          { path: 'docs/gone.md', exists: false, kind: 'unavailable' },
        ],
      });
    throw new Error(`Unexpected request: ${url}`);
  });
  const table =
    '| File | Change |\n| --- | --- |\n| `fixtures/README.md` | edited |\n| `README.md` | edited |\n| `docs/gone.md` | deleted |\n| `fixtures/README.md` | again |';
  render(<Conversation entries={[{ ...items[1], text: `${table}\n\nSee \`README.md\`.` }]} />);
  // The complete table takes the place of the plain one when its code is there.
  await screen.findByRole('button', { name: 'Sort and filter: File' });
  const cells = within(screen.getByRole('table'));
  const nested = (await cells.findAllByRole('link', { name: 'Open fixtures/README.md' }))[0];
  const root = cells.getByRole('link', { name: 'Open README.md' });
  expect([nested.textContent, root.textContent]).toEqual(['fixtures/README.md', 'README.md']);
  for (const link of [nested, root]) expect(link.querySelector('svg')).toBeTruthy();
  await waitFor(() => expect(cells.getByText('docs/').closest('code')?.textContent).toBe('docs/gone.md'));
  const gone = cells.getByText('docs/').closest('code')!;
  expect(gone.closest('a')).toBeNull();
  expect(within(gone).getByText('docs/').className).toContain('text-muted');
  // A line breaks only after a "/", never inside a name ("review-" / "1201"): each piece is one unbreakable box.
  expect(gone.querySelector('wbr')).toBeTruthy();
  expect(within(gone).getByText('gone.md').className).toBe('whitespace-nowrap');
  const prose = screen.getAllByRole('link', { name: 'Open README.md' }).find((link) => !link.closest('table'))!;
  expect(prose.textContent).toBe('README.md');
});

test('a path in the plain text of a table that does not link keeps the break points of the other cells', async () => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/files/resolve'))
      return Response.json({ files: [{ path: 'gone/docs/report.md', exists: false, kind: 'unavailable' }] });
    throw new Error(`Unexpected request: ${url}`);
  });
  render(
    <Conversation
      entries={[
        {
          ...items[1],
          text: '| File | Added |\n| --- | --- |\n| gone/docs/report.md | +42 |\n\nSee gone/docs/report.md.',
        },
      ]}
    />,
  );
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  // The first cell of a sortable table names its row.
  const cell = (await screen.findByRole('rowheader')) as HTMLElement;
  expect(cell.textContent).toBe('gone/docs/report.md');
  expect(cell.querySelectorAll('.path-break > wbr')).toHaveLength(2);
  // In prose the words stay whole text.
  expect(document.querySelectorAll('.path-break')).toHaveLength(2);
});

test('two files under one name in a reply show the shortest tail that tells them apart', async () => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/files/resolve'))
      return Response.json({
        files: [
          { path: 'review-1201/README.md', exists: true, kind: 'file' },
          { path: 'README.md', exists: true, kind: 'file' },
          { path: 'inventory.py', exists: true, kind: 'file' },
        ],
      });
    throw new Error(`Unexpected request: ${url}`);
  });
  const reply =
    '- `review-1201/README.md`: the fixture guide\n- `README.md`: the root guide\n\nSee `inventory.py`, then.';
  render(<Conversation entries={[{ ...items[1], text: reply }]} />);
  const nested = await screen.findByRole('link', { name: 'Open review-1201/README.md' });
  const root = await screen.findByRole('link', { name: 'Open README.md' });
  // The folder stands before the name; the root file keeps the bare name.
  expect([nested.textContent, root.textContent]).toEqual(['review-1201/README.md', 'README.md']);
  // A file named once keeps its short chip.
  const single = await screen.findByRole('link', { name: 'Open inventory.py' });
  expect(single.textContent).toBe('inventory.py');
});

test("the owner's own message renders as written: no outline, no formula, no file chip", async () => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/files/resolve'))
      return Response.json({ files: [{ path: 'inventory.py', exists: true, kind: 'file' }] });
    throw new Error(`Unexpected request: ${url}`);
  });
  const typed =
    '# Specimen report\n\n## Callouts\n\nFix `inventory.py` first.\n\n## Math\n\n$$a^2$$ and $x$\n\n## Files\n\nDone.';
  render(<Conversation entries={[{ id: 'mine', kind: 'user', time: '2026-10-05T10:00:00Z', text: typed }]} />);
  const code = await screen.findByText('inventory.py');
  expect(code.tagName).toBe('CODE');
  expect(code.closest('a')).toBeNull();
  expect(document.querySelector('[data-outline], .katex, [data-math="block"]')).toBeNull();
  expect(screen.getByText(/\$\$a\^2\$\$ and \$x\$/)).toBeTruthy();
});

test('a bare dotfile name in prose is code, not a file chip, until a tool of the Thread names it', async () => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path: '.env', exists: true, kind: 'file' }] });
    throw new Error(`Unexpected request: ${url}`);
  });
  render(<Conversation entries={[{ ...items[1], text: 'These include `.env` files and build outputs.' }]} />);
  const code = await screen.findByText('.env');
  expect(code.tagName).toBe('CODE');
  expect(code.closest('a')).toBeNull();
});

test('a link keeps its own words on the chip', async () => {
  render(<Conversation entries={[items[0], { ...items[1], text: `See [the review](${path}).` }]} />);
  const link = await screen.findByRole('link', { name: `the review, open ${path}` });
  expect(link.textContent).toBe('the review');
});

test('a link to a file whose name holds a bad percent escape renders as written', async () => {
  const odd = 'coverage-50%off.md';
  vi.mocked(fetch).mockImplementation(async (input) => {
    if (String(input).endsWith('/files/resolve'))
      return Response.json({ files: [{ path: odd, exists: true, kind: 'file' }] });
    throw new Error(`Unexpected request: ${String(input)}`);
  });
  render(<Conversation entries={[{ ...items[1], text: `See [Results](${odd}).` }]} />);
  const link = await screen.findByRole('link', { name: `Results, open ${odd}` });
  expect(link.textContent).toBe('Results');
});

test('an open preview reloads when a tool in the Thread changes its file', async () => {
  let body = 'first version';
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path, exists: true, kind: 'file' }] });
    return new Response(init?.method === 'HEAD' ? null : body, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(body.length) },
    });
  });
  const view = render(<Conversation />);
  fireEvent.click(await screen.findByRole('link', { name: `Open ${path}` }));
  expect(await screen.findByText('first version')).toBeTruthy();
  body = 'second version';
  const edit: Item = {
    id: 'edit',
    kind: 'tool',
    time: '2026-10-05T10:00:02Z',
    tool: { name: 'edit', status: 'completed', file_paths: [`/repo/${path}`] },
  };
  view.rerender(<Conversation entries={[...items, edit]} />);
  expect(await screen.findByText('second version')).toBeTruthy();
  body = 'third version';
  fireEvent.click(await action('Read again'));
  expect(await screen.findByText('third version')).toBeTruthy();
});

test('a file behind another tab is not read; back in front it shows what anything changed meanwhile, or that it is gone', async () => {
  let body: string | null = 'first version';
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path, exists: true, kind: 'file' }] });
    if (body === null) return Response.json({ error: 'gone' }, { status: 404 });
    return new Response(init?.method === 'HEAD' ? null : body, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(body.length) },
    });
  });
  const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/files/view/')).length;
  const edit: Item = {
    id: 'one',
    kind: 'tool',
    time: '2026-10-05T10:00:02Z',
    tool: { name: 'edit', status: 'completed', file_paths: [`/repo/${path}`] },
  };
  const view = render(<Conversation />);
  fireEvent.click(await screen.findByRole('link', { name: `Open ${path}` }));
  expect(await screen.findByText('first version')).toBeTruthy();
  const before = reads();
  view.rerender(<Conversation behind />);
  view.rerender(<Conversation behind entries={[...items, edit]} />);
  expect(reads()).toBe(before);
  // A shell command changed it, which no item of the conversation tells.
  body = 'second version';
  view.rerender(<Conversation entries={[...items, edit]} />);
  // It is there at once, and stays until the new text is.
  expect(screen.getByText('first version')).toBeTruthy();
  expect(await screen.findByText('second version')).toBeTruthy();
  view.rerender(<Conversation behind entries={[...items, edit]} />);
  body = null;
  view.rerender(<Conversation entries={[...items, edit]} />);
  expect(await screen.findByText('This file is no longer available.')).toBeTruthy();
});

/** One open file, as its tab holds it. */
function OpenFile({
  target,
  behind = false,
  ...props
}: Partial<ComponentProps<typeof FilePreview>> & { target: FileTarget; behind?: boolean }) {
  return (
    <PanelWidth>
      <Activity mode={behind ? 'hidden' : 'visible'}>
        <FilePreview open session={session} inline onClose={none} target={target} {...props} />
      </Activity>
    </PanelWidth>
  );
}

/** Answers every file with what `now` says of it, once `ready` does. */
function serveFile(now: { body: string; type?: string; etag?: string; ready?: Promise<void>; down?: boolean }) {
  vi.mocked(fetch).mockImplementation(async (_, init) => {
    if (init?.method !== 'HEAD') await now.ready;
    if (now.down) throw new TypeError('offline');
    return new Response(init?.method === 'HEAD' ? null : now.body, {
      headers: {
        'Content-Type': `${now.type ?? 'text/plain'}; charset=utf-8`,
        'Content-Length': String(now.body.length),
        ...(now.etag && { ETag: now.etag }),
      },
    });
  });
  return () => vi.mocked(fetch).mock.calls.length;
}

const listed = (...files: { path: string; digest: string }[]) =>
  ({ supported: true, files: files.map((f) => ({ status: 'modified', additions: 1, deletions: 0, ...f })) }) as Changes;

test('an open file is read again when Changes says that it is another one, not for another file; its old text stays meanwhile', async () => {
  const now: Parameters<typeof serveFile>[0] = { body: 'edited' };
  const reads = serveFile(now);
  const target: PreviewTarget = { url: '/f/a.txt', name: 'a.txt', path: 'a.txt' };
  const view = render(<OpenFile target={target} changes={null} />);
  expect(await screen.findByText('edited')).toBeTruthy();
  const first = reads();
  // The list comes later than the file, and other files change.
  view.rerender(<OpenFile target={target} changes={listed()} />);
  view.rerender(<OpenFile target={target} changes={listed({ path: 'b.txt', digest: '1' })} />);
  expect(reads()).toBe(first);
  let answer = () => {};
  now.ready = new Promise((resolve) => (answer = resolve));
  now.body = 'by a command';
  view.rerender(<OpenFile target={target} changes={listed({ path: 'a.txt', digest: '1' })} />);
  await waitFor(() => expect(reads()).toBeGreaterThan(first));
  expect(screen.getByText('edited')).toBeTruthy();
  await act(async () => answer());
  expect(await screen.findByText('by a command')).toBeTruthy();
  // A revert takes it off the list.
  now.body = 'as it was';
  view.rerender(<OpenFile target={target} changes={listed()} />);
  expect(await screen.findByText('as it was')).toBeTruthy();
});

test('a page that did not change keeps its frame as its tab comes back, and one that did loads again', async () => {
  const now = { body: '<h1>Site</h1>', type: 'text/html', etag: '"1"' };
  const reads = serveFile(now);
  const target: PreviewTarget = { url: '/f/index.html', name: 'index.html', path: 'index.html', frameable: true };
  const view = render(<OpenFile target={target} />);
  const frame = await screen.findByTitle<HTMLIFrameElement>('Preview index.html');
  window.dispatchEvent(
    new MessageEvent('message', { source: frame.contentWindow, origin: 'null', data: { type: 'uam:page-ready' } }),
  );
  const back = async () => {
    const before = reads();
    view.rerender(<OpenFile target={target} behind />);
    view.rerender(<OpenFile target={target} />);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await act(async () => {});
  };
  await back();
  expect(screen.getByTitle('Preview index.html')).toBe(frame);
  now.etag = '"2"';
  await back();
  await waitFor(() => expect(screen.getByTitle('Preview index.html')).not.toBe(frame));
});

test('while the server cannot be reached a file keeps its text, unless the reader asks to read it again', async () => {
  const now: Parameters<typeof serveFile>[0] = { body: 'still here' };
  const reads = serveFile(now);
  const target: PreviewTarget = { url: '/f/a.txt', name: 'a.txt', path: 'a.txt' };
  const view = render(<OpenFile target={target} />);
  expect(await screen.findByText('still here')).toBeTruthy();
  const before = reads();
  now.down = true;
  view.rerender(<OpenFile target={target} behind />);
  view.rerender(<OpenFile target={target} />);
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  await act(async () => {});
  expect(screen.getByText('still here')).toBeTruthy();
  fireEvent.click(await action('Read again'));
  expect(await screen.findByText('Could not reach the server')).toBeTruthy();
});

test('a link to another line of the open file goes there and reads nothing, also to the same line again', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  const reads = serveFile({ body: Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n') });
  const at = (line: number): PreviewTarget => ({ url: `/f/a.txt#L${line}`, name: 'a.txt', path: 'a.txt' });
  const drawn = (line: number, place: PanelPlace) => (
    <PlaceContext value={place}>
      <OpenFile target={at(line)} />
    </PlaceContext>
  );
  const box = () => screen.getByRole('group', { name: 'File text' });
  const view = render(drawn(9, { top: 0 }));
  await waitFor(() => expect(marked()).toBe('9'));
  await act(async () => {});
  const at9 = box().scrollTop;
  expect(at9).toBeGreaterThan(0);
  const before = reads();
  view.rerender(drawn(30, { top: 40 }));
  await waitFor(() => expect(marked()).toBe('30'));
  const at30 = box().scrollTop;
  expect(at30).toBeGreaterThan(at9);
  box().scrollTop = 80;
  view.rerender(drawn(30, { top: 80 }));
  await waitFor(() => expect(box().scrollTop).toBe(at30));
  expect(reads()).toBe(before);
});

test('a cited line shows before the changes of its file, and no new version takes the reader from their place', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  const text = (first: string) => [first, ...Array.from({ length: 49 }, (_, i) => `line ${i + 2}`)].join('\n');
  const now = { body: text('one'), lines: [5, 30] };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).includes('/changes')) {
      const hunks = now.lines.map((n) => `@@ -${n} +${n} @@\n-old\n+line ${n}\n`).join('');
      return Response.json({ path: 'a.txt', patch: `--- a/a.txt\n+++ b/a.txt\n${hunks}` });
    }
    return new Response(init?.method === 'HEAD' ? null : now.body, {
      headers: { 'Content-Type': 'text/plain', 'Content-Length': String(now.body.length) },
    });
  });
  const place: PanelPlace = { top: 0 };
  const drawn = (digest: string, at = place) => (
    <PlaceContext value={at}>
      <OpenFile
        target={{ url: '/f/a.txt#L20', name: 'a.txt', path: 'a.txt' }}
        changes={listed({ path: 'a.txt', digest })}
      />
    </PlaceContext>
  );
  const box = () => screen.getByRole('group', { name: 'File text' });
  const view = render(drawn('1'));
  // The bar has the change next to that line.
  expect(await screen.findByText('2 of 2')).toBeTruthy();
  await waitFor(() => expect(marked()).toBe('20'));
  await act(async () => {});
  const at20 = box().scrollTop;
  expect(at20).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Previous change' }));
  expect(screen.getByText('1 of 2')).toBeTruthy();
  await waitFor(() => expect(marked()).toBe('5'));
  expect(box().scrollTop).toBeLessThan(at20);
  // The reader is elsewhere as the agent moves that change.
  box().scrollTop = 400;
  fireEvent.scroll(box());
  expect(place.top).toBe(400);
  Object.assign(now, { body: text('new'), lines: [8, 33, 40] });
  view.rerender(drawn('2'));
  expect(await screen.findByText('1 of 3')).toBeTruthy();
  await act(async () => {});
  expect(box().scrollTop).toBe(400);
  // The link again.
  view.rerender(drawn('2', { top: 400 }));
  await waitFor(() => expect(marked()).toBe('20'));
  expect(box().scrollTop).toBe(at20);
});

test('back in front, a changed file has its marks at once and asks for its diff again only for another version', async () => {
  let diffs = 0;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).includes('/changes')) {
      diffs++;
      return Response.json({ path: 'a.txt', patch: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n' });
    }
    return new Response(init?.method === 'HEAD' ? null : 'new\n', {
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '4' },
    });
  });
  const target: PreviewTarget = { url: '/f/a.txt', name: 'a.txt', path: 'a.txt' };
  const drawn = (behind: boolean, digest = '1') => (
    <OpenFile target={target} behind={behind} changes={listed({ path: 'a.txt', digest })} />
  );
  const view = render(drawn(false));
  await screen.findByText('1 of 1');
  view.rerender(drawn(true));
  view.rerender(drawn(false));
  expect(screen.getByText('1 of 1')).toBeTruthy();
  await act(async () => {});
  expect(diffs).toBe(1);
  view.rerender(drawn(false, '2'));
  await waitFor(() => expect(diffs).toBe(2));
});

test('a line is one of the source: a link to it shows that of Markdown and of a page', async () => {
  const drawn = (url: string) => (
    <PlaceContext value={{ top: 0 }}>
      <OpenFile target={{ url, name: url.slice(3, 9), path: url.slice(3, 7), frameable: true }} />
    </PlaceContext>
  );
  serveFile({ body: '# Title\n\nText' });
  const view = render(drawn('/f/a.md#L3'));
  await waitFor(() => expect(marked()).toBe('3'));
  expect(checked(screen.getByRole('radio', { name: 'Source' }))).toBe('true');
  view.rerender(drawn('/f/a.md'));
  expect(await screen.findByRole('heading', { name: 'Title' })).toBeTruthy();
  view.unmount();

  const reads = serveFile({ body: '<h1>\nSite\n</h1>', type: 'text/html' });
  const page = render(drawn('/f/a.htm#L2'));
  await waitFor(() => expect(marked()).toBe('2'));
  const before = reads();
  page.rerender(drawn('/f/a.htm#L3'));
  await waitFor(() => expect(marked()).toBe('3'));
  await act(async () => {});
  expect(reads()).toBe(before);
});

test('the place kept of a file is that of the box that scrolls: the code, or the panel around rendered Markdown', async () => {
  serveFile({ body: '# Title\n\nText' });
  const place: PanelPlace = { top: 0 };
  render(
    <PlaceContext value={place}>
      <OpenFile target={{ url: '/f/a.md', name: 'a.md', path: 'a.md' }} />
    </PlaceContext>,
  );
  const outer = (await screen.findByRole('heading', { name: 'Title' })).closest<HTMLElement>('.overflow-y-auto')!;
  const scroll = (el: HTMLElement, top: number) => {
    el.scrollTop = top;
    fireEvent.scroll(el);
  };
  scroll(outer, 30);
  expect(place.top).toBe(30);
  fireEvent.click(screen.getByRole('radio', { name: 'Source' }));
  const code = screen.getByRole('group', { name: 'File text' });
  expect(place.top).toBe(0);
  scroll(code, 70);
  scroll(outer, 5);
  expect(place.top).toBe(70);
});

test("a temporary file's access ends behind another tab and starts again in front", async () => {
  const temp = '/tmp/work/notes.txt';
  const calls: string[] = [];
  let grants = 0;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.endsWith('/file-grants') && method === 'POST') {
      grants++;
      calls.push(`grant ${grants}`);
      const id = `g${grants}`;
      return Response.json({ id, url: `/api/file-grants/${id}`, name: 'notes.txt', mime: 'text/plain', size: 4 });
    }
    if (method === 'DELETE') calls.push(`revoke ${url.slice(url.lastIndexOf('/') + 1)}`);
    return new Response('temp', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '4' } });
  });
  const target: PreviewTarget = { tempPath: temp, name: 'notes.txt' };
  const draw = (behind: boolean) => <OpenFile target={target} behind={behind} />;
  const view = render(draw(false));
  expect(await screen.findByText('temp')).toBeTruthy();
  expect(
    screen.getByText(/expires after five minutes, or when this preview closes or goes behind something else/),
  ).toBeTruthy();
  view.rerender(draw(true));
  await waitFor(() => expect(calls).toEqual(['grant 1', 'revoke g1']));
  view.rerender(draw(false));
  expect(screen.getByText('temp')).toBeTruthy();
  await waitFor(() => expect(calls).toEqual(['grant 1', 'revoke g1', 'grant 2']));
  expect((await action('Open in new tab')).getAttribute('href')).toContain('g2');
});

test('a PDF opens in place', async () => {
  const pdf = 'out/report.pdf';
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path: pdf, exists: true, kind: 'file' }] });
    return new Response(null, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': '10' } });
  });
  render(<Conversation entries={[{ ...items[1], text: `Report: \`${pdf}\`` }]} />);
  fireEvent.click(await screen.findByRole('link', { name: `Open ${pdf}` }));
  expect((await screen.findByTitle('Preview report.pdf')).tagName).toBe('IFRAME');
});

test('a whole message too large for Markdown still links its files', async () => {
  render(
    <FileReferencesProvider sessionId="task" workdir="/repo" generation="history" active items={items}>
      <SessionContext.Provider value="task">
        <WorkdirContext.Provider value="/repo">
          <PlainText text={`Long text naming \`${path}\` and [it again](${path}).`} />
        </WorkdirContext.Provider>
      </SessionContext.Provider>
    </FileReferencesProvider>,
  );
  expect(await screen.findByRole('link', { name: `Open ${path}` })).toBeTruthy();
  const worded = screen.getByRole('link', { name: `it again, open ${path}` });
  expect(worded).toBeTruthy();
  expect(screen.getByText(/Long text naming/)).toBeTruthy();
  // A link's own words stay on it, as in Markdown.
  expect(worded.textContent).toBe('it again');
});

test('a finished step names its file with the same chip: a click on it opens the file, one beside it the details', async () => {
  const answer = { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '10' } };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes('/files/view/')) return new Response(init?.method === 'HEAD' ? null : 'package a\n', answer);
    return Response.json({ files: [] });
  });
  const step = (id: string, name: string, path: string, status = 'completed') =>
    ({
      id,
      kind: 'tool',
      time: '2026-10-05T10:00:00Z',
      tool: { name, status, file_paths: [`/repo/${path}`], input: JSON.stringify({ path: `/repo/${path}` }) },
    }) as Item;
  const user = { id: 'ask', kind: 'user', time: '2026-10-05T09:59:00Z', text: 'Go' } as Item;
  const steps = [step('made', 'create', 'src/step.go'), step('none', 'view', 'src/none.go', 'failed')];
  render(<Conversation entries={[user, ...steps, { ...items[1], text: 'Done.' }]} />);
  fireEvent.click(screen.getByRole('button', { name: /this turn's details$/ }));
  const row = await screen.findByRole('button', { name: stepName(/^Created/) });
  // The file stands beside the step's button, as a button of its own.
  const chip = within(row.closest('li')!).getByRole('link', { name: 'Open src/step.go' });
  expect([chip.title, within(chip).getByText('step.go').textContent]).toEqual(['src/step.go', 'step.go']);
  // A call that failed names no file that is known to be there.
  expect(screen.getAllByRole('link', { name: /^Open .*\.go$/ })).toHaveLength(1);
  fireEvent.click(chip);
  expect(await screen.findByRole('complementary', { name: 'Preview step.go' })).toBeTruthy();
  expect(row.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
});

test("the row's menu opens each file with a recorded edit, which has no key of its own", async () => {
  const edits = ['src/one/a.go', 'src/two/a.go', 'src/b.go'].map((path) => ({
    path: `/repo/${path}`,
    kind: 'modified',
    diff_status: 'missing',
  }));
  const call = {
    id: 'shell',
    kind: 'tool',
    time: '2026-10-05T10:00:00Z',
    tool: { name: 'bash', status: 'completed', input: '{"command":"make"}', edit_event_id: 'e1', file_edits: edits },
  } as unknown as Item;
  const user = { id: 'ask', kind: 'user', time: '2026-10-05T09:59:00Z', text: 'Go' } as Item;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).includes('/files/view/')
      ? new Response(init?.method === 'HEAD' ? null : 'x\n', {
          headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
        })
      : Response.json({ files: [] }),
  );
  render(<Conversation entries={[user, call, { ...items[1], text: 'Done.' }]} />);
  fireEvent.click(screen.getByRole('button', { name: /this turn's details$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Actions for bash/ }));
  const menu = await screen.findByRole('menu');
  const opens = within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent)
    .filter((label) => label?.startsWith('Open '));
  expect(opens).toEqual(['Open one/a.go', 'Open two/a.go', 'Open b.go']);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open two/a.go' }));
  const panel = await screen.findByRole('complementary', { name: 'Preview a.go' });
  expect(within(panel).getByRole('heading').title).toBe('src/two/a.go');
});

/** A reply of a Thread whose temporary folder is `/tmp`. */
const Reply = ({ text, opened }: { text: string; opened: PreviewOpener | null }) => (
  <FileReferencesProvider sessionId="task" workdir="/repo" generation="history" active items={items}>
    <PreviewContext.Provider value={opened}>
      <TempRootContext.Provider value={{ temp_root: '/tmp' }}>
        <SessionContext.Provider value="task">
          <WorkdirContext.Provider value="/repo">
            <Markdown text={text} />
          </WorkdirContext.Provider>
        </SessionContext.Provider>
      </TempRootContext.Provider>
    </PreviewContext.Provider>
  </FileReferencesProvider>
);
type PreviewOpener = NonNullable<ComponentProps<typeof PreviewContext.Provider>['value']>;
/** The service has each file that it is asked for. */
const everyFile = () =>
  vi.mocked(fetch).mockImplementation(async (_, init) => {
    const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
    return Response.json({ files: paths.map((p) => ({ path: p, exists: true, kind: 'file' })) });
  });
/** Every path the page asked the service for. */
const asked = () =>
  vi
    .mocked(fetch)
    .mock.calls.flatMap(([url, init]) =>
      String(url).endsWith('/files/resolve') ? (JSON.parse(String(init?.body)) as { paths: string[] }).paths : [],
    );

test('a temporary file is asked for by a click alone, in plain text and with a line too', async () => {
  everyFile();
  const path = 'src/never-named.go';
  const opened = vi.fn();
  const text = `Log in /tmp/run.log, \`/tmp/x.log:12\` and [there](/tmp/y.log:3), not \`${path}\`.`;
  const { rerender } = render(<Reply text={text} opened={opened} />);
  await waitFor(() => expect(asked()).toEqual([path]));
  await screen.findByRole('link', { name: `Open ${path}` });
  const chips = screen.getAllByRole('button', { name: /open temporary file/i });
  expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
    'Open temporary file /tmp/run.log',
    'Open temporary file /tmp/x.log',
    'there, open temporary file /tmp/y.log',
  ]);
  for (const chip of chips) fireEvent.click(chip);
  expect(opened.mock.calls.map(([target]) => [target.tempPath, target.hash])).toEqual([
    ['/tmp/run.log', ''],
    ['/tmp/x.log', '#L12'],
    ['/tmp/y.log', '#L3'],
  ]);
  // Where nothing opens one, its path is what it is.
  rerender(<Reply text={text} opened={null} />);
  expect(screen.queryAllByRole('button')).toEqual([]);
  expect(document.querySelector('[data-markdown]')?.textContent).toBe(
    `Log in /tmp/run.log, /tmp/x.log:12 and there, not ${path.split('/').pop()}.`,
  );
  expect(asked()).toEqual([path]);
});

test('a file named in the words of a web link stays a word of that link', async () => {
  render(<Reply text={`[\`${path}\` on the web](https://a.example/) and \`${path}\``} opened={vi.fn()} />);
  await screen.findByRole('link', { name: `Open ${path}` });
  const web = document.querySelector('a[href="https://a.example/"]')!;
  expect(web.querySelector('a, button')).toBeNull();
  expect(web.querySelector('code')?.textContent).toBe(path);
  expect(document.querySelectorAll('a')).toHaveLength(2);
});

test('the row of a command says the command, whatever it changed, and that of Show file names the file once', () => {
  const row = (tool: object) => {
    const item = {
      id: 'call',
      kind: 'tool',
      time: '2026-10-05T10:00:00Z',
      tool: { status: 'completed', ...tool },
    } as Item;
    const { container, unmount } = render(
      <PreviewContext.Provider value={vi.fn()}>
        <SessionContext.Provider value="task">
          <WorkdirContext.Provider value="/repo">
            <ToolRow item={item} live={false} sessionId="task" />
          </WorkdirContext.Provider>
        </SessionContext.Provider>
      </PreviewContext.Provider>,
    );
    const button = container.querySelector<HTMLElement>('button[aria-expanded]')!;
    const said = [button.textContent, container.querySelector('a[aria-label^="Open "]')?.getAttribute('title')];
    unmount();
    return said;
  };
  const file_edits = [{ path: '/repo/dist/app.js', kind: 'modified', diff_status: 'missing' }];
  expect(row({ name: 'bash', input: '{"command":"npm run build"}', file_edits })).toEqual([
    expect.stringContaining('npm run build'),
    undefined,
  ]);
  const made = { input: '{"path":"/repo/dist/app.js"}', file_paths: ['/repo/dist/app.js'] };
  expect(row({ name: 'create', ...made, file_edits })[1]).toBe('dist/app.js');

  const show = {
    id: 'show',
    kind: 'tool',
    time: '2026-10-05T10:00:00Z',
    tool: {
      name: 'uam_show_file',
      status: 'completed',
      input: '{"path":"report.md"}',
      file_paths: ['/repo/report.md'],
      declaration: { artifact_id: 'r', path: '/repo/report.md', title: 'Report' },
    },
  } as Item;
  const ask = { id: 'ask', kind: 'user', time: '2026-10-05T09:59:00Z', text: 'Go' } as Item;
  render(<Conversation entries={[ask, show, { ...items[1], text: 'Done.' }]} />);
  fireEvent.click(screen.getByRole('button', { name: /this turn's details$/ }));
  // The step's line: its words, and the file beside them.
  const seen = screen
    .getByRole('button', { name: /Show file/ })
    .closest('.nd-work-line')!
    .cloneNode(true) as HTMLElement;
  for (const hidden of seen.querySelectorAll('.sr-only, .nd-hidden, .nd-turn-press')) hidden.remove();
  expect(seen.textContent?.match(/report\.md/g)).toHaveLength(1);
});

test('two files under one name in other folders show the folders that tell them apart', async () => {
  const [one, two] = ['folder/of/one/kind/run.go', 'folder/of/two/kind/run.go'];
  everyFile();
  render(<Reply text={`\`${one}\` and \`${two}\``} opened={vi.fn()} />);
  const link = await screen.findByRole('link', { name: `Open ${one}` });
  // What tells the two apart; Nodaic's `FileLink` cuts the folder first.
  expect(link.textContent).toBe('one/kind/run.go');
});

test('an image that links to a file stands beside its link, and a web link holds no button', async () => {
  const opened = vi.fn();
  const text = `[![shot](/tmp/owned.png)](${path}) and \`/tmp/run.log\` and [![web](/tmp/web.png)![local](shots/a.png)](https://a.example/)`;
  render(<Reply text={text} opened={opened} />);
  await waitFor(() => expect(document.querySelector(`a[href$="${path}"]`)).toBeTruthy());
  const image = screen.getByRole('button', { name: 'shot, open temporary file /tmp/owned.png' });
  expect(image.textContent).toBe('shot temporary');
  expect(image.closest('a')).toBeNull();
  fireEvent.click(image);
  const temp = (tempPath: string) => ({ tempPath, hash: '', name: tempPath.split('/').pop(), description: tempPath });
  expect(opened.mock.calls).toEqual([[temp('/tmp/owned.png'), image]]);
  const log = screen.getByRole('button', { name: 'Open temporary file /tmp/run.log' });
  expect(log.textContent).toBe('run.log temporary');
  fireEvent.click(log);
  expect(opened).toHaveBeenLastCalledWith(temp('/tmp/run.log'), log);
  const web = document.querySelector('a[href="https://a.example/"]')!;
  expect(web.querySelector('button')).toBeNull();
  expect(web.querySelector('img')?.getAttribute('src')).toContain('shots%2Fa.png');
  expect(web.textContent).toContain('web');
});

test('a reply that stops streaming with its text unchanged still asks for its references', async () => {
  const code = 'src/app.go';
  vi.mocked(fetch).mockImplementation(async (input) => {
    if (String(input).endsWith('/files/resolve'))
      return Response.json({ files: [{ path: code, exists: true, kind: 'file' }] });
    throw new Error(`Unexpected request: ${String(input)}`);
  });
  // The last delta and the end of streaming arrive in separate renders: only the second shows references.
  const reply = (streaming: boolean) => (
    <FileReferencesProvider sessionId="task" workdir="/repo" generation="history" active items={[]}>
      <SessionContext.Provider value="task">
        <WorkdirContext.Provider value="/repo">
          <Markdown text={`See \`${code}\`.`} streaming={streaming} />
        </WorkdirContext.Provider>
      </SessionContext.Provider>
    </FileReferencesProvider>
  );
  const view = render(reply(true));
  expect(screen.getByTitle(code).tagName).toBe('SPAN');
  // The lookup's first scan, while streaming, finds nothing to ask.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  view.rerender(reply(false));
  expect(await screen.findByRole('link', { name: `Open ${code}` })).toBeTruthy();
});

test('streamed deltas scan for no references; the end of streaming scans once', async () => {
  const reply = (body: string, streaming: boolean) => (
    <FileReferencesProvider sessionId="task" workdir="/repo" generation="history" active items={[]}>
      <SessionContext.Provider value="task">
        <WorkdirContext.Provider value="/repo">
          <Markdown text={body} streaming={streaming} />
        </WorkdirContext.Provider>
      </SessionContext.Provider>
    </FileReferencesProvider>
  );
  const view = render(reply('Reading', true));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const scans = vi.spyOn(Element.prototype, 'querySelectorAll');
  const scanned = () => scans.mock.calls.filter(([selector]) => selector === '[data-file-reference]').length;
  for (const body of ['Reading the', 'Reading the file', `Reading the file \`${path}\`.`]) {
    view.rerender(reply(body, true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  }
  expect(scanned()).toBe(0);
  view.rerender(reply(`Reading the file \`${path}\`.`, false));
  expect(await screen.findByRole('link', { name: `Open ${path}` })).toBeTruthy();
  expect(scanned()).toBeGreaterThan(0);
});

test('a cited line range links the file and marks its first line', async () => {
  const code = 'src/a.go';
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path: code, exists: true, kind: 'file' }] });
    return new Response(init?.method === 'HEAD' ? null : 'package a\n\nfunc A() {}\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '26' },
    });
  });
  render(<Conversation entries={[{ ...items[1], text: `See \`${code}:2-3\` and [the range](${code}#L2-L3).` }]} />);
  const links = await screen.findAllByRole('link', { name: /open src\/a\.go at line 2$/i });
  expect(links).toHaveLength(2);
  // The chip shows the whole range it cites.
  expect(links.map((link) => link.textContent)).toEqual(['a.go:2-3', 'the range']);
  expect(links[0].getAttribute('title')).toBe(`${code}:2-3`);
  fireEvent.click(links[1]);
  await screen.findByRole('button', { name: 'Close preview' });
  await waitFor(() => expect(marked()).toBe('2'));
});

test("a file row draws one file icon, its chip's, with the note against it", async () => {
  render(<Conversation entries={[{ ...items[1], text: `- \`${path}\` — 12 lines\n- \`src/other.go\`` }]} />);
  const link = await screen.findByRole('link', { name: `Open ${path}` });
  const row = link.closest('li')!;
  expect(link.parentElement?.dataset.fileReference).toBe(path);
  expect(row.querySelectorAll('svg')).toHaveLength(1);
  expect(row.querySelector('[data-note]')?.textContent).toBe('12 lines');
});

test('a message the owner wrote shows as typed: no rich blocks, no reordering', () => {
  const user = {
    id: 'mine',
    kind: 'user',
    time: '2026-10-05T10:00:02Z',
    text: '- ❌ deploy failed\n- ✅ cloned the repo',
  } as Item;
  const { container } = render(<Conversation entries={[user]} />);
  expect(container.querySelector('[data-rich="status"]')).toBeNull();
  expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    '❌ deploy failed',
    '✅ cloned the repo',
  ]);
});

test('a page reloads when a file in its folder changes, and shows its source or a phone width', async () => {
  const page = 'site/index.html';
  const html = '<link rel="stylesheet" href="style.css"><h1>Site</h1>';
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/files/resolve')) return Response.json({ files: [{ path: page, exists: true, kind: 'file' }] });
    return new Response(init?.method === 'HEAD' ? null : html, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(html.length) },
    });
  });
  const entries: Item[] = [{ ...items[1], text: `Built \`${page}\`.` }];
  const view = render(<Conversation entries={entries} />);
  fireEvent.click(await screen.findByRole('link', { name: `Open ${page}` }));
  const frame = await screen.findByTitle('Preview index.html');
  const style: Item = {
    id: 'style',
    kind: 'tool',
    time: '2026-10-05T10:00:02Z',
    tool: { name: 'edit', status: 'completed', file_paths: ['/repo/site/style.css'] },
  };
  view.rerender(<Conversation entries={[...entries, style]} />);
  await waitFor(() => expect(screen.getByTitle('Preview index.html')).not.toBe(frame));
  const elsewhere: Item = {
    id: 'other',
    kind: 'tool',
    time: '2026-10-05T10:00:03Z',
    tool: { name: 'edit', status: 'completed', file_paths: ['/repo/other/a.css'] },
  };
  const reloaded = screen.getByTitle('Preview index.html');
  view.rerender(<Conversation entries={[...entries, style, elsewhere]} />);
  expect(screen.getByTitle('Preview index.html')).toBe(reloaded);

  fireEvent.click(await action('Show at the width of a phone'));
  expect(screen.getByTitle('Preview index.html').className).toContain('w-phone');
  fireEvent.click(await action('Fit the panel'));
  expect(screen.getByTitle('Preview index.html').className).not.toContain('w-phone');
  fireEvent.click(screen.getByRole('radio', { name: 'Source' }));
  expect(await screen.findByText('Site', { exact: false, selector: '.nd-listing-text' })).toBeTruthy();
  expect(screen.queryByTitle('Preview index.html')).toBeNull();
  await action('Read again');
  expect(screen.queryByRole('menuitem', { name: 'Show at the width of a phone' })).toBeNull();
});

test('a folder reference opens its listing in Files: files open, folders list in place, up goes back', async () => {
  const trees: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/files/resolve')) {
      const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
      return Response.json({
        files: paths.map((p) =>
          p === 'src' ? { path: p, exists: false, kind: 'directory' } : { path: p, exists: false, kind: 'unavailable' },
        ),
      });
    }
    if (url.pathname.endsWith('/files/tree')) {
      const dir = url.searchParams.get('dir') ?? '';
      trees.push(dir);
      const files = {
        src: [
          { path: 'src/lib', type: 'directory' },
          { path: 'src/app.go', type: 'file', status: 'modified' },
          { path: 'src/logo.png', type: 'file' },
        ],
        'src/lib': [{ path: 'src/lib/util.go', type: 'file' }],
        '': [{ path: 'src', type: 'directory' }],
      }[dir];
      return Response.json({ files, reason: '' });
    }
    if (url.pathname.endsWith('/files/view/src/logo.png') && init?.method === 'HEAD')
      return new Response(null, { headers: { 'Content-Type': 'image/png' } });
    if (url.pathname.endsWith('/files/view/src/app.go'))
      return new Response(init?.method === 'HEAD' ? null : 'package app\n', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '12' },
      });
    throw new Error(`Unexpected request: ${url}`);
  });
  render(<Conversation entries={[{ ...items[1], text: 'See `src/` and [the sources](src/).' }]} />);
  const chips = await screen.findAllByRole('button', { name: /open folder src$/i });
  expect(chips.map((chip) => chip.textContent)).toEqual(['src/', 'the sources']);
  fireEvent.click(chips[0]);
  const listing = await screen.findByRole('list', { name: 'Files in src' });
  expect(screen.getByRole('complementary', { name: 'Preview files' })).toBeTruthy();
  expect(within(listing).getByRole('button', { name: 'app.go modified' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'lib/' }));
  expect(await screen.findByRole('list', { name: 'Files in src/lib' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Up to src' }));
  await screen.findByRole('list', { name: 'Files in src' });
  fireEvent.click(screen.getByRole('button', { name: 'Up to repo' }));
  await screen.findByRole('list', { name: 'Files in this folder' });
  expect(screen.queryByRole('button', { name: /^Up to/ })).toBeNull();
  expect(trees).toEqual(['src', 'src/lib', 'src', '']);
  fireEvent.click(screen.getByRole('button', { name: 'src/' }));
  // An image opens over the folder, which stays listed beneath it; closing it gives the focus back to its row.
  const logo = within(await screen.findByRole('list', { name: 'Files in src' })).getByRole('button', {
    name: /logo\.png/,
  });
  logo.focus();
  fireEvent.click(logo);
  const lightbox = await screen.findByRole('dialog', { name: 'logo.png' });
  expect(screen.getByRole('list', { name: 'Files in src', hidden: true })).toBeTruthy();
  fireEvent.click(within(lightbox).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('complementary', { name: 'Preview files' })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(logo));
  fireEvent.click(
    within(await screen.findByRole('list', { name: 'Files in src' })).getByRole('button', { name: /app\.go/ }),
  );
  const file = await screen.findByRole('complementary', { name: 'Preview app.go' });
  await waitFor(() => expect(file.textContent).toContain('package app'));
  // A file opened from the list goes back up to that list.
  fireEvent.click(within(file).getByRole('button', { name: 'All files' }));
  expect(await screen.findByRole('list', { name: 'Files in src' })).toBeTruthy();
  expect(screen.getByRole('complementary', { name: 'Preview files' })).toBeTruthy();
});
