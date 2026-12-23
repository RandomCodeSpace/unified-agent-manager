import { screen, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import * as data from '../../src/mock/data';
import { openTask, renderApp, sidebar, wide } from './render';

const row = (id: string) => document.querySelector<HTMLElement>(`nav[aria-label="Threads"] [data-task-row="${id}"]`)!;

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
    const { user } = renderApp();
    await sidebar();
    const button = row(inP1.id).querySelector<HTMLElement>('button[data-nav]')!;
    expect(button.textContent).not.toMatch(/changed/);
    await user.hover(button);
    const tip = await waitFor(() => {
      const text = document.querySelector('[data-popup="tooltip"]')?.textContent;
      expect(text).toBeTruthy();
      return text!;
    });
    expect(tip).toContain(`${mine} ${mine === 1 ? 'file' : 'files'} changed`);
    expect(document.querySelector('nav[aria-label="Threads"]')!.textContent).not.toMatch(/not committed|not pushed/);
  });

  test("the work column's Changes count is the Thread's own changed files", async () => {
    wide();
    await openTask(inP1.id);
    expect(
      await screen.findByRole('button', { name: new RegExp(`^Changes .*\\b${mine} files?\\. Show them$`) }),
    ).toBeTruthy();
  });
});
