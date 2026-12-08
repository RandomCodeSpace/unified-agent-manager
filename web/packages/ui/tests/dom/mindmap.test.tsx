import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { ApiError, api } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { MindMapView } from '../../src/components/mindmap/MindMapView';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { renderApp, sidebar } from './render';

function MindMapHost({ onOpenTask = () => {} }: Readonly<{ onOpenTask?: (id: string) => void }>) {
  const [fixture] = useState(seed);
  const context: AppContextValue = {
    meta: fixture.meta,
    metaError: null,
    loaded: true,
    settings: fixture.settings,
    dispatch: () => {},
    narrow: false,
    usage: null,
    refreshMeta: () => {},
  };
  return (
    <AppContext.Provider value={context}>
      <MindMapView onOpenTask={onOpenTask} onClose={() => {}} />
    </AppContext.Provider>
  );
}

function renderMindMap(options?: { search?: string; onOpenTask?: (id: string) => void }) {
  if (options?.search) history.replaceState(null, '', `/${options.search}`);
  const mock = install();
  return {
    user: userEvent.setup(),
    mock,
    ...render(<MindMapHost onOpenTask={options?.onOpenTask} />),
  };
}

describe('mind map', () => {
  test('opens from the sidebar navigation and updates the URL fragment', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Mind map' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mind map' })).toBeTruthy();
    expect(window.location.hash).toBe('#mindmap');
  });

  test('the map draws every concept as a button; selecting one opens its details and selecting it again closes them', async () => {
    const { user } = renderMindMap();
    const map = await screen.findByRole('group', { name: 'Concept map' });
    const star = within(map).getByRole('button', { name: /^Keep pull requests small and focused, / });
    expect(star.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();

    await user.click(star);
    expect(star.getAttribute('aria-pressed')).toBe('true');
    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(within(details).getByRole('heading', { name: 'Keep pull requests small and focused' })).toBeTruthy();

    star.focus();
    await user.keyboard('{Enter}');
    expect(star.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();
  });

  test('answering an inbox card posts the option, updates state, and supports undo', async () => {
    const { user } = renderMindMap();
    const answerSpy = vi.spyOn(api, 'answerMindMapCard');

    await user.click(await screen.findByRole('button', { name: /^Inbox/ }));
    const detail = within(await screen.findByRole('region', { name: 'Selected card' }));
    // Recommended option is already marked as applied before answering.
    expect(detail.getByText('Applied')).toBeTruthy();
    const recRadio = detail.getByRole('radio', { name: /Update the existing concept/ });
    expect(recRadio.getAttribute('aria-checked')).toBe('true');

    // Explanation and collapsible memory aid are shown for changed-mind cards.
    expect(detail.getByText(/Earlier prompts allowed small cleanups/)).toBeTruthy();
    expect(detail.getByText('Your prompts, as a memory aid')).toBeTruthy();

    const altRadio = detail.getByRole('radio', { name: /Keep as a separate concept/ });
    await user.click(altRadio);

    await waitFor(() => expect(answerSpy).toHaveBeenCalledWith('101', 'separate'));
    expect(altRadio.getAttribute('aria-checked')).toBe('true');
    expect(detail.getByText('Your answer')).toBeTruthy();

    const undoBtn = await screen.findByRole('button', { name: 'Undo' });
    await user.click(undoBtn);
    await waitFor(() => expect(answerSpy).toHaveBeenLastCalledWith('101', 'update'));
    expect(recRadio.getAttribute('aria-checked')).toBe('true');
  });

  test('bulk accept accepts shown unlocked recommendations and undo reverts them', async () => {
    const { user } = renderMindMap();
    const acceptSpy = vi.spyOn(api, 'acceptMindMapCards');

    await user.click(await screen.findByRole('button', { name: /^Inbox/ }));
    // 4 unlocked unanswered cards (card 105 is locked & already answered).
    const acceptBtn = await screen.findByRole('button', { name: 'Accept 4 shown recommendations' });
    await user.click(acceptBtn);

    await waitFor(() => expect(acceptSpy).toHaveBeenCalledWith(['101', '102', '103', '104'], false));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Accept .* shown/ })).toBeNull());

    const undoBtn = await screen.findByRole('button', { name: 'Undo' });
    await user.click(undoBtn);

    await waitFor(() => expect(acceptSpy).toHaveBeenLastCalledWith(['101', '102', '103', '104'], true));
    expect(await screen.findByRole('button', { name: 'Accept 4 shown recommendations' })).toBeTruthy();
  });

  test('locked cards disable options and a 409 lock conflict rolls back and refetches', async () => {
    const { user } = renderMindMap();
    await user.click(await screen.findByRole('button', { name: /^Inbox/ }));

    // Select the locked card (105).
    const cardsAside = within(await screen.findByRole('complementary', { name: 'Cards' }));
    await user.click(cardsAside.getByRole('button', { name: /Pin exact dependency versions/ }));

    const detail = within(screen.getByRole('region', { name: 'Selected card' }));
    expect(detail.getByText(/Locked by a later run/)).toBeTruthy();
    for (const radio of detail.getAllByRole('radio')) {
      expect((radio as HTMLButtonElement).disabled).toBe(true);
    }

    // Also verify a 409 Conflict when answering an unlocked card rolls back and refetches.
    await user.click(cardsAside.getByRole('button', { name: /Always check for null arrays/ }));
    const answerSpy = vi
      .spyOn(api, 'answerMindMapCard')
      .mockRejectedValueOnce(new ApiError(409, 'card locked by a later run'));
    const inboxSpy = vi.spyOn(api, 'mindMapInbox');

    const newRadio = detail.getByRole('radio', { name: /Create a new concept/ });
    await user.click(newRadio);

    await waitFor(() => expect(answerSpy).toHaveBeenCalled());
    expect(await screen.findByText('This card was locked by a later run.')).toBeTruthy();
    await waitFor(() => expect(inboxSpy).toHaveBeenCalled());
    expect(detail.getByRole('radio', { name: /Merge into existing concept/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  test('note editor enforces the 4,000-character limit and posts { text }', async () => {
    const { user } = renderMindMap();
    const noteSpy = vi.spyOn(api, 'saveMindMapNote');

    await user.click(await screen.findByRole('button', { name: /^Inbox/ }));
    const textarea = (await screen.findByLabelText('What you actually think')) as HTMLTextAreaElement;
    expect(textarea.maxLength).toBe(4000);

    const overLimit = 'a'.repeat(4250);
    fireEvent.change(textarea, { target: { value: overLimit } });
    expect(textarea.value.length).toBe(4000);
    expect(screen.getByText('4000 / 4000')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(noteSpy).toHaveBeenCalledWith('101', 'a'.repeat(4000)));
    expect(await screen.findByText('Queued for the next run')).toBeTruthy();
  });

  test('status unavailable shows the reason and disables Run now', async () => {
    renderMindMap({ search: '?mindmap_unavailable' });

    const reason = 'Configure a decision model in Settings before running Mind map.';
    expect(await screen.findByText(reason)).toBeTruthy();
    const runBtn = screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
  });

  test('Run now dialog picks provider and model, posts /api/mindmap/runs, and opens the created thread', async () => {
    const onOpenTask = vi.fn();
    const { user } = renderMindMap({ onOpenTask });
    const startSpy = vi.spyOn(api, 'startMindMapRun');

    const runBtn = await screen.findByRole('button', { name: 'Run now' });
    await waitFor(() => expect((runBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(runBtn);

    const dialog = within(await screen.findByRole('dialog', { name: 'Run mind map' }));
    await user.click(dialog.getByRole('button', { name: 'Start run' }));

    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));
    expect(startSpy.mock.calls[0][0]).toMatchObject({ provider: 'copilot' });
    expect(startSpy.mock.calls[0][0].model).toBeTruthy();
    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith('t1'));
  });

  test('Rules confirmation dialog lists every affected file before writing', async () => {
    const { user } = renderMindMap();
    const writeSpy = vi.spyOn(api, 'writeMindMapRules');

    await user.click(await screen.findByRole('button', { name: 'Rules' }));
    const writeBtn = await screen.findByRole('button', { name: 'Write 2 rules to agent files' });
    await user.click(writeBtn);

    const dialog = within(await screen.findByRole('dialog', { name: 'Write 2 rules to your agent files?' }));
    const filesList = within(dialog.getByRole('list', { name: 'Files to write' }));
    expect(filesList.getByText('~/.config/agents/AGENTS.md')).toBeTruthy();
    expect(filesList.getByText('~/.claude/CLAUDE.md')).toBeTruthy();
    expect(filesList.getByText('~/.gemini/GEMINI.md')).toBeTruthy();
    expect(writeSpy).not.toHaveBeenCalled();

    await user.click(dialog.getByRole('button', { name: 'Write 2 rules' }));
    await waitFor(() => expect(writeSpy).toHaveBeenCalledWith(['c-demand-rendering', 'c-no-hidden-retries']));
    expect(await screen.findByText(/Written:/)).toBeTruthy();
  });

  test('Runs tab displays extraction model, matching model, and links to the run thread', async () => {
    const onOpenTask = vi.fn();
    const { user } = renderMindMap({ onOpenTask });

    await user.click(await screen.findByRole('button', { name: 'Runs' }));
    const history = within(await screen.findByRole('region', { name: 'Run history' }));
    expect(history.getAllByText('Extraction & explanations:').length).toBeGreaterThan(0);
    expect(history.getAllByText('Matching:').length).toBeGreaterThan(0);
    expect(history.getAllByText(/Claude Sonnet 4\.5|claude-sonnet-4\.5/).length).toBeGreaterThan(0);
    expect(history.getAllByText(/GPT-5 mini|gpt-5-mini/).length).toBeGreaterThan(0);

    await user.click(history.getAllByRole('button', { name: 'Open thread' })[0]);
    expect(onOpenTask).toHaveBeenCalledWith('t1');
  });

  test('handles null slices from Go endpoints across every tab without crashing', async () => {
    const { user } = renderMindMap();
    const origFetch = window.fetch;
    window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, window.location.origin).pathname;
      const jsonResp = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (pathname === '/api/mindmap/status') return jsonResp({ available: true, pending_prompts: 0 });
      if (pathname === '/api/mindmap/graph')
        return jsonResp({
          themes: null,
          concepts: null,
          links: null,
          motes: { concept: null, day: null },
          range: null,
        });
      if (pathname === '/api/mindmap/inbox') return jsonResp(null);
      if (pathname === '/api/mindmap/runs') return jsonResp(null);
      if (pathname === '/api/mindmap/activity') return jsonResp(null);
      if (pathname === '/api/mindmap/rules') return jsonResp({ rules: null, targets: null });
      if (pathname === '/api/mindmap/ask') return jsonResp({ results: null });
      return origFetch(input, init);
    }) as typeof window.fetch;

    // Remount fresh against the null-returning fetch.
    const { unmount } = render(<MindMapHost />);
    expect(await screen.findByText('No concepts on the map yet')).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: /^Inbox/ }).at(-1)!);
    expect(await screen.findByText('Nothing to review.')).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: 'Rules' }).at(-1)!);
    expect(await screen.findByText('No rules yet.')).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: 'Timeline' }).at(-1)!);
    expect(await screen.findByText('No timeline yet')).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: 'Runs' }).at(-1)!);
    expect(await screen.findByText('No runs yet.')).toBeTruthy();
    unmount();
  });

  test('refetches mind map data when a mindmap SSE event arrives', async () => {
    const { mock } = renderApp('#mindmap');
    expect(await screen.findByRole('heading', { level: 1, name: 'Mind map' })).toBeTruthy();
    const graphSpy = vi.spyOn(api, 'mindMapGraph');
    const inboxSpy = vi.spyOn(api, 'mindMapInbox');

    await act(async () => {
      mock.broadcast('mindmap', { seq: 99 });
    });

    await waitFor(() => expect(graphSpy).toHaveBeenCalled());
    await waitFor(() => expect(inboxSpy).toHaveBeenCalled());
  });
});
