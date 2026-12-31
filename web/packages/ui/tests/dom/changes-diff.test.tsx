import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { FileDiff, SessionSummary } from '../../src/api';
import { FileView } from '../../src/components/changes/fileView';
import { filePatch } from '../../src/components/changes/patch';
import { useReview } from '../../src/components/changes/useReview';

afterEach(() => {
  localStorage.clear();
});

const LINES = 20;
/** A change of every tenth line, in one hunk. */
const long: FileDiff = {
  path: 'f.txt',
  additions: 2,
  deletions: 2,
  patch: `--- a/f.txt\n+++ b/f.txt\n@@ -1,${LINES} +1,${LINES} @@\n${Array.from({ length: LINES }, (_, i) =>
    i % 10 === 5 ? `-old line ${i + 1}\n+new line ${i + 1}` : ` line ${i + 1}`,
  ).join('\n')}\n`,
};

const of = (file: FileDiff) => ({ path: file.path, status: 'modified', file, patch: filePatch(file) });

test('what is written of a comment does not move to another line that is asked for', async () => {
  function Reviewed({ line }: Readonly<{ line: number }>) {
    const { drafts } = useReview({ id: 'asked' } as SessionSummary);
    return <FileView {...of(long)} error={null} drafts={drafts} onComment={() => {}} draftLine={line} />;
  }
  const view = (line: number) => <Reviewed line={line} />;
  const page = render(view(1));
  fireEvent.change(screen.getByRole('textbox', { name: 'Comment on line 1' }), { target: { value: 'For line 1' } });
  page.rerender(view(2));
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 2' });
  expect(box.value).toBe('');
  await waitFor(() => expect(document.activeElement).toBe(box));
  // Nor is it lost: that line keeps its box.
  const first = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 1' });
  expect(first.value).toBe('For line 1');
});

test('an added comment goes to its line, with the text of that line', () => {
  const saved = vi.fn();
  function Reviewed() {
    const { drafts } = useReview({ id: 't' } as SessionSummary);
    return <FileView {...of(long)} error={null} drafts={drafts} onComment={saved} />;
  }
  render(<Reviewed />);
  fireEvent.click(screen.getByRole('button', { name: 'Comment on removed line 6' }));
  const box = screen.getByRole('textbox', { name: 'Comment on removed line 6' });
  fireEvent.change(box, { target: { value: ' Keep this line. ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  expect(saved.mock.calls).toEqual([
    [{ path: 'f.txt', side: 'old', line: 6, code: 'old line 6', body: 'Keep this line.' }],
  ]);
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('a comment that waits in the review says that it is not sent yet', () => {
  const comment = {
    id: 'c',
    path: 'f.txt',
    side: 'old' as const,
    line: 6,
    code: 'old line 6',
    body: 'Keep this line.',
  };
  render(<FileView {...of(long)} error={null} comments={[comment]} />);
  expect(screen.getByText('Keep this line.')).toBeTruthy();
  expect(screen.getByText('Not sent yet')).toBeTruthy();
});

test('a renamed file names the path it came from', () => {
  const edited: FileDiff = {
    path: 'docs/new.md',
    old_path: 'docs/old.md',
    additions: 1,
    deletions: 0,
    patch:
      'diff --git a/docs/old.md b/docs/new.md\nsimilarity index 80%\nrename from docs/old.md\nrename to docs/new.md\n--- a/docs/old.md\n+++ b/docs/new.md\n@@ -1 +1,2 @@\n a\n+b\n',
  };
  const { unmount } = render(<FileView {...of(edited)} status="renamed" error={null} />);
  expect(document.querySelector('.nd-listing-path')?.textContent).toMatch(/^docs\/old\.md.*docs\/new\.md/);
  unmount();
  const pure: FileDiff = {
    path: 'docs/new.md',
    old_path: 'docs/old.md',
    additions: 0,
    deletions: 0,
    patch:
      'diff --git a/docs/old.md b/docs/new.md\nsimilarity index 100%\nrename from docs/old.md\nrename to docs/new.md\n',
  };
  render(<FileView {...of(pure)} status="renamed" error={null} />);
  expect(screen.getByText(/Renamed from docs\/old\.md/)).toBeTruthy();
});

test('a letter in a comment draws the file alone, and stays when the file is opened again', () => {
  let panel = 0;
  function Reviewed({ open = true }: Readonly<{ open?: boolean }>) {
    const { drafts } = useReview({ id: 'letters' } as SessionSummary);
    panel++;
    return open && <FileView {...of(long)} error={null} drafts={drafts} onComment={() => {}} draftLine={1} />;
  }
  const page = render(<Reviewed />);
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 1' });
  // The first letter tells the panel that this file has a comment that is not sent.
  fireEvent.change(box(), { target: { value: 'K' } });
  const before = panel;
  fireEvent.change(box(), { target: { value: 'Ke' } });
  fireEvent.change(box(), { target: { value: 'Keep' } });
  expect(box().value).toBe('Keep');
  expect(panel).toBe(before);
  page.rerender(<Reviewed open={false} />);
  page.rerender(<Reviewed />);
  expect(box().value).toBe('Keep');
});

test('an error leaves what the view says of the file; a line asked for of a file without lines is answered', () => {
  const picture: FileDiff = { path: 'a.png', additions: 0, deletions: 0, binary: true } as FileDiff;
  const asked = vi.fn();
  const said = (error: string | null) => (
    <FileView path="a.png" status="modified" file={picture} patch={null} error={error} draftLine={4} onAsked={asked} />
  );
  const page = render(said(null));
  expect(screen.getByText(/^Binary file/)).toBeTruthy();
  page.rerender(said('No connection.'));
  expect(screen.getByText(/^No connection\. Binary file/)).toBeTruthy();
  const same: FileDiff = { path: 'b.txt', additions: 0, deletions: 0, patch: '' };
  page.rerender(<FileView {...of(same)} error={null} draftLine={4} onAsked={asked} />);
  expect(asked).toHaveBeenCalled();
});
