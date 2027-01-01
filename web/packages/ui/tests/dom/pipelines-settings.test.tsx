import { waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { gitState } from '../../src/components/settings/git';
import * as data from '../../src/mock/data';
import { checked } from './render';
import { explains, lastPatch, openSettings, savedSettings, setting, toPage } from './settings-page';

const watch = () => {
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  return fetch;
};

/** The threads that the page starts with, each with the Ship of `ships`, in their order. */
function threadsThatShip(ships: (object | undefined)[]) {
  const state = data.seed();
  state.settings.ship = true;
  ships.forEach((ship, i) => Object.assign(state.tasks[i]!, { ship }));
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
}

describe('Git and pipelines', () => {
  test.each([
    [
      [
        { state: 'checks', base: 'main' },
        { state: 'waiting', base: 'main' },
      ],
      '2 threads ship now. Off ends that.',
    ],
    // One that is merged does not ship any more.
    [
      [
        { state: 'fixing', base: 'main' },
        { state: 'merged', base: 'main' },
      ],
      '1 thread ships now. Off ends that.',
    ],
  ])('Ship says what turning it off ends now, and no more once it is off', async (ships, words) => {
    threadsThatShip(ships);
    const { user } = await openSettings('Git and pipelines');
    const row = within(setting('ship'));
    expect(await row.findByText(words)).toBeTruthy();
    await user.click(row.getByRole('switch', { name: 'Ship' }));
    await waitFor(() => expect(row.queryByText(/Off ends that/)).toBeNull());
  });

  test('Ship says nothing about turning it off while no thread ships', async () => {
    threadsThatShip([{ state: 'merged', base: 'main' }]);
    await openSettings('Git and pipelines');
    const row = within(setting('ship'));
    expect(checked(row.getByRole('switch', { name: 'Ship' }))).toBe('true');
    expect(row.queryByText(/ship now|ships now|Off ends/)).toBeNull();
  });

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
    const { user } = await openSettings('Features');
    expect(await explains(user, 'merge-when-green')).toMatch(/never forced, never as an admin, never past a rule/);
    await toPage(user, 'Git and pipelines');
    expect(await explains(user, 'ship')).toMatch(/Turned off, it ends the ones that run/);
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
