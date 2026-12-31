import { waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { gitState } from '../../src/components/settings/git';
import { checked } from './render';
import { lastPatch, openSettings, savedSettings, setting } from './settings-page';

const watch = () => {
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  return fetch;
};

describe('Git and pipelines', () => {
  test('Failed pipelines go back to the thread: off by default, saves on, and shows a stored on', async () => {
    const { user, page, unmount } = await openSettings('Git and pipelines');
    const toggle = page.getByRole('switch', { name: 'Failed pipelines' });
    expect(checked(toggle)).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /At most 2 rounds before your next message/,
    );
    const fetch = watch();
    await user.click(toggle);
    await waitFor(() => expect(lastPatch(fetch)).toBe('{"ci_fix_loop":true}'));
    await waitFor(() => expect(checked(toggle)).toBe('true'));
    unmount();

    savedSettings({ ci_fix_loop: true });
    const again = await openSettings('Git and pipelines');
    expect(checked(again.page.getByRole('switch', { name: 'Failed pipelines' }))).toBe('true');
  });

  test.each([
    ['Git and pipelines', 'Review comments', '{"review_feedback":true}'],
    ['Git and pipelines', 'Ship', '{"ship":true}'],
    ['Git and pipelines', 'Investigate failed GitLab pipelines', '{"gitlab_auto_investigate":true}'],
    ['Features', 'Merge when green', '{"merge_when_green":true}'],
  ])('%s: %s is off by default, saves on alone, and off again', async (name, title, body) => {
    const { user, page } = await openSettings(name);
    const fetch = watch();
    const toggle = page.getByRole('switch', { name: title });
    expect(checked(toggle)).toBe('false');
    await user.click(toggle);
    await waitFor(() => expect(lastPatch(fetch)).toBe(body));
    await waitFor(() => expect(checked(toggle)).toBe('true'));
    await user.click(toggle);
    await waitFor(() => expect(lastPatch(fetch)).toBe(body.replace('true', 'false')));
    await waitFor(() => expect(checked(toggle)).toBe('false'));
  });

  test('Merge when green and Ship say what they never do and what they end', async () => {
    const { user, page } = await openSettings('Features');
    await user.click(within(setting('merge-when-green')).getByRole('button', { name: /^More/ }));
    expect(page.getByText(/never forced, never as an admin, never past a rule/)).toBeTruthy();
    const git = await openSettings('Git and pipelines');
    expect(git.page.getByText(/Turned off, it ends the ones that run/)).toBeTruthy();
  });

  test('Review by a second model is offered only while Ship is on, and is off by default', async () => {
    const { user, page } = await openSettings('Git and pipelines');
    const ship = page.getByRole('switch', { name: 'Ship' });
    const review = () => page.queryByRole('switch', { name: 'Review by a second model' });
    expect(review()).toBeNull();
    await user.click(ship);
    await waitFor(() => expect(checked(review())).toBe('false'));
    const fetch = watch();
    await user.click(review()!);
    await waitFor(() => expect(lastPatch(fetch)).toBe('{"ship_review":true}'));
    await waitFor(() => expect(checked(review())).toBe('true'));
    await user.click(ship);
    await waitFor(() => expect(review()).toBeNull());
    // A phone reads the state in the list: the review is a part of Ship.
    expect(gitState({ ship: true, ship_review: true })).toBe('1 of 4 on');
    expect(gitState({ ship_review: true })).toBe('0 of 4 on');
  });

  test('a change that is refused is taken back and says why at its row; Try again sends it once more', async () => {
    const save = vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('The disk is full.'));
    onTestFinished(() => save.mockRestore());
    const { user, page } = await openSettings('Git and pipelines');
    const toggle = page.getByRole('switch', { name: 'Investigate failed GitLab pipelines' });
    await user.click(toggle);
    const row = within(setting('gitlab-auto'));
    expect(await row.findByText('Not saved. The disk is full.')).toBeTruthy();
    expect(checked(toggle)).toBe('false');
    await user.click(row.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(checked(toggle)).toBe('true'));
    expect(row.queryByText(/The disk is full/)).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
  });

  test('a saved change offers Undo at its place, which puts the setting back', async () => {
    const { user, page } = await openSettings('Git and pipelines');
    const toggle = page.getByRole('switch', { name: 'Review comments' });
    await user.click(toggle);
    await waitFor(() => expect(checked(toggle)).toBe('true'));
    await user.click(await within(setting('review-feedback')).findByRole('button', { name: /^Undo/ }));
    await waitFor(() => expect(checked(toggle)).toBe('false'));
  });
});
