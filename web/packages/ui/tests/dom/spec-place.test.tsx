// A new thread that builds a spec starts where the spec files are: in the Project folder, while origin does not have them.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { composer, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

async function draft(localOnly: boolean) {
  history.replaceState(null, '', '/?spec=offer#new=p1');
  onTestFinished(() => history.replaceState(null, '', '/'));
  const real = api.projectSpec.bind(api);
  vi.spyOn(api, 'projectSpec').mockImplementation(async (id, signal) => ({
    ...(await real(id, signal)),
    ...(localOnly && { local_only: true }),
  }));
  const rendered = renderApp();
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const at = (name: string) => screen.getByRole('radio', { name }).getAttribute('aria-checked');

test('the first step starts in the Project folder while the spec files are only there', async () => {
  const create = vi.spyOn(api, 'createSession');
  const { user } = await draft(true);
  // An ordinary message starts from origin, as in each Project.
  expect(at('New worktree')).toBe('true');
  await user.click(await screen.findByRole('button', { name: 'Use Spec Kit' }));
  await waitFor(() => expect(at('Project folder')).toBe('true'));
  await user.type(composer()!, 'Export to CSV');
  await user.click(await screen.findByRole('button', { name: /^Run / }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0].place).toBeUndefined();
});

test('the owner’s own choice of a place stays, and files that origin has change nothing', async () => {
  const first = await draft(true);
  await first.user.click(screen.getByRole('radio', { name: 'Project folder' }));
  await first.user.click(screen.getByRole('radio', { name: 'New worktree' }));
  await first.user.click(await screen.findByRole('button', { name: 'Use Spec Kit' }));
  await screen.findByRole('button', { name: /^Run / });
  expect(at('New worktree')).toBe('true');
  first.unmount();
  vi.restoreAllMocks();

  const { user } = await draft(false);
  await user.click(await screen.findByRole('button', { name: 'Use Spec Kit' }));
  await screen.findByRole('button', { name: /^Run / });
  expect(at('New worktree')).toBe('true');
});
