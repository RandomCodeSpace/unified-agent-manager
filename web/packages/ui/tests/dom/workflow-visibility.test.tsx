import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

function draft(scenario: string) {
  history.replaceState(null, '', '/?spec=' + scenario + '#new=p1');
  onTestFinished(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });
  return renderApp();
}

test('a live workflow choice filters setup actions and the master switch hides the offer', async () => {
  const { mock } = draft('setup-both');
  const tools = async () => within(await screen.findByRole('group', { name: 'Spec tools' }));
  const kit = 'Set up Spec Kit…';
  const open = 'Set up OpenSpec…';
  expect((await tools()).getByRole('button', { name: kit })).toBeTruthy();
  const settings = await api.webSettings();
  function change(spec_tools: boolean, speckit_enabled: boolean, openspec_enabled: boolean) {
    act(() => mock.broadcast('settings', { settings: { ...settings, spec_tools, speckit_enabled, openspec_enabled } }));
  }
  change(true, false, true);
  expect((await tools()).getByRole('button', { name: open })).toBeTruthy();
  expect(screen.queryByRole('button', { name: kit })).toBeNull();
  change(true, true, false);
  expect((await tools()).getByRole('button', { name: kit })).toBeTruthy();
  expect(screen.queryByRole('button', { name: open })).toBeNull();
  change(false, true, false);
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
  change(true, true, false);
  expect((await tools()).getByRole('button', { name: kit })).toBeTruthy();
});

test('a disabled workflow cannot enter a draft through a cached project response', async () => {
  const st = data.seed();
  st.settings.speckit_enabled = false;
  vi.spyOn(data, 'seed').mockReturnValue(st);
  const read = vi.spyOn(api, 'projectSpec');
  draft('offer');
  await waitFor(() => expect(read).toHaveBeenCalled());
  await act(async () => {
    await read.mock.results[0].value;
  });
  expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull();
});

test('SDD settings need a selected CLI and search focuses the workflow picker', async () => {
  const st = data.seed();
  st.settings.sdd_found = { speckit: true, openspec: false };
  st.settings.speckit_enabled = false;
  vi.spyOn(data, 'seed').mockReturnValue(st);
  history.replaceState(null, '', '/#settings');
  onTestFinished(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });
  const { user } = renderApp();
  const features = within(await screen.findByRole('region', { name: 'Features' }));
  expect(features.queryByRole('button', { name: 'SDD settings' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'SDD', exact: true })).toBeNull();
  await user.type(screen.getByRole('searchbox', { name: 'Find a setting' }), 'SDD workflows');
  await user.click(await screen.findByRole('option', { name: /SDD workflows/ }));
  await waitFor(() => expect(document.activeElement).toBe(features.getByRole('radio', { name: 'OpenSpec' })));
  await user.click(features.getByRole('radio', { name: 'Both' }));
  expect(await features.findByRole('button', { name: 'SDD settings' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'SDD', exact: true })).toBeTruthy();
});

test('enabling SDD without a saved selection restores both defaults in the same update', async () => {
  const st = data.seed();
  Object.assign(st.settings, { spec_tools: false, speckit_enabled: false, openspec_enabled: false });
  vi.spyOn(data, 'seed').mockReturnValue(st);
  history.replaceState(null, '', '/#settings');
  onTestFinished(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });
  const { user } = renderApp();
  const save = vi.spyOn(api, 'updateWebSettings');
  await user.click(await screen.findByRole('switch', { name: 'Spec-driven development' }));
  await waitFor(() => expect(screen.getByRole('radio', { name: 'Both' }).getAttribute('aria-checked')).toBe('true'));
  expect(save).toHaveBeenCalledExactlyOnceWith({ spec_tools: true, speckit_enabled: true, openspec_enabled: true });
});
