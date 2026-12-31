import { screen, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import * as data from '../../src/mock/data';
import { openTask, renderApp, sidebar, wide } from './render';

const row = (id: string) => document.querySelector<HTMLElement>(`nav[aria-label="Threads"] [data-key="${id}"]`)!;

describe("a Thread's own changes", () => {
  const st = data.seed();
  const inP1 = st.tasks.find(
    (t) =>
      t.project_id === 'p1' &&
      t.stage !== 'settled' &&
      t.stage !== 'archived' &&
      st.changes.p1.some((f) => f.by?.includes(t.id)),
  )!;
  const mine = st.changes.p1.filter((f) => f.by?.includes(inP1.id)).length;

  test("a row leaves the files its Thread changed to its tip, never its folder's counts", async () => {
    // Beside a thread: on Home the row of a thread with its own worktree says what is not saved there.
    const { user } = renderApp('#task=t10');
    await sidebar();
    const button = row(inP1.id);
    expect(button.textContent).not.toMatch(/changed/);
    await user.hover(button);
    // The facts come with code that the page loads after its start.
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
        `${mine} ${mine === 1 ? 'file' : 'files'} changed`,
      ),
    );
    expect(document.querySelector('nav[aria-label="Threads"]')!.textContent).not.toMatch(/not committed|not pushed/);
  });

  test("the work column's Changes count is the Thread's own changed files", async () => {
    wide();
    await openTask(inP1.id);
    expect(
      await screen.findByRole('button', { name: new RegExp(`^Changes ${mine} files?\\b.*Show them$`) }),
    ).toBeTruthy();
  });
});
