// The panel Changes by itself: its files and their diffs are given, and the service only answers what a test says.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type ChangeFile, type Changes, type FileDiff, type Meta, type SessionSummary } from '../../src/api';
import { ChangesSheet } from '../../src/components/Changes';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { clearKept } from '../../src/lib/kept';
import type { PanelPlace } from '../../src/lib/threadPanel';

export const changed = (path: string, more: Partial<ChangeFile> = {}): ChangeFile => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  digest: '1',
  ...more,
});
/** A diff of one file with these hunks. */
export const diffOf = (path: string, hunks: string, more: Partial<FileDiff> = {}): FileDiff => ({
  path,
  additions: 1,
  deletions: 1,
  patch: `--- a/${path}\n+++ b/${path}\n${hunks}\n`,
  ...more,
});
export const listing = (files: ChangeFile[], more: Partial<Changes> = {}): Changes => ({
  scope: 'task',
  label: '',
  supported: true,
  files,
  ...more,
});

/** `started`: when the service started, as the page read it last. */
type Over = Partial<Parameters<typeof ChangesSheet>[0]> & { started?: string };

export function renderChanges(files: ChangeFile[], diffs: Record<string, FileDiff>, over: Over = {}) {
  const client = {
    ...api,
    changeFile: vi.fn((_id: string, _scope: string, path: string, _signal?: AbortSignal) =>
      Promise.resolve(diffs[path] ?? diffOf(path, '@@ -1 +1 @@\n-a\n+b')),
    ),
    revertChange: vi.fn<typeof api.revertChange>(() => Promise.resolve({ ok: true })),
    undoRevert: vi.fn<typeof api.undoRevert>(() => Promise.resolve()),
    prompt: vi.fn<typeof api.prompt>(() => Promise.resolve({ request_id: 'r', status: 'queued', time: '' })),
  };
  const memory: PanelPlace = { top: 0 };
  const onRefresh = vi.fn();
  const onOpenFile = vi.fn();
  const sheet = ({ started, ...more }: Over = {}) => (
    <ApiContext.Provider value={client as typeof api}>
      <AppProvider value={{ meta: { started } as Meta } as AppContextValue}>
        <ChangesSheet
          session={{ id: 'own', state: 'idle' } as SessionSummary}
          changes={listing(files)}
          changesError={null}
          inline
          onRefresh={onRefresh}
          onOpenFile={onOpenFile}
          memory={memory}
          {...over}
          {...more}
        />
      </AppProvider>
    </ApiContext.Provider>
  );
  // As a page just loaded.
  clearKept();
  const page = render(sheet({ started: over.started }));
  let { rerender, unmount } = page;
  return {
    ...page,
    client,
    onRefresh,
    onOpenFile,
    user: userEvent.setup(),
    again: (more: Over) => rerender(sheet(more)),
    /** Changes was closed, and opens again. */
    reopen: (more: Over = {}) => {
      unmount();
      ({ rerender, unmount } = render(sheet(more)));
    },
  };
}

/** A changed file: its head, its lines, and what stands at them. */
export const changedFile = async (path: string) =>
  within(await screen.findByRole('group', { name: (name) => name === path || name === `${path}, Committed` }));
export const bars = () => [...document.querySelectorAll<HTMLElement>('.nd-listing-bar')];
/** The bar of a hunk, by what it says. */
export const bar = (says: RegExp) =>
  waitFor(() => {
    const found = bars().find((b) => says.test(b.textContent));
    expect(found).toBeTruthy();
    return within(found!);
  });
/** A file in the page; the group that it is in stands before its path. */
const at = (path: string) => `[data-nd-file$="${path}"]`;
/** The lines that show, each with its sign, which a style draws. */
const SIGN: Record<string, string> = { added: '+', removed: '-', context: ' ' };
export const codeOf = (row: Element) =>
  `${SIGN[row.getAttribute('data-nd-kind') ?? 'context']}${row.querySelector('.nd-listing-text')!.textContent}`;
export const linesOf = (path?: string) =>
  [...document.querySelectorAll(`${path ? at(path) : '.nd-listing'} .nd-listing-line`)].map(codeOf);
/** The line at the place of a part that somebody reverted. */
export const revertedAt = (path: string) =>
  document.querySelector<HTMLElement>(`${at(path)} [data-nd-reverted], ${at(path)}[data-nd-reverted]`)!;
/** The files in the order of the page. */
export const filesShown = () =>
  [...document.querySelectorAll('[data-nd-file]')]
    .map((el) => el.getAttribute('data-nd-file')!.replace(/^ \S+ /, ''))
    .filter((path, i, all) => all.indexOf(path) === i);
