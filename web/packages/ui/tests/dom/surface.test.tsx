import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import {
  ApiError,
  type ApiClient,
  type Submission,
  type Item,
  type Surface,
  type SurfaceAction,
  type SurfaceComponent,
} from '../../src/api';
import { SurfaceCard, SurfaceView } from '../../src/components/Surface';
import { SurfaceActionChip } from '../../src/components/SurfaceActionChip';
import {
  applyMessage,
  cardTitle,
  drawnCount,
  filled,
  isSurfaceCall,
  parseActionLine,
  rememberSurface,
  rebasePath,
  set,
  stableKey,
  keyPath,
  SurfaceRefresh,
  SurfaceScope,
  SurfaceVersions,
} from '../../src/lib/surface';
import board from '../../src/mock/surfaces/board.json';
import ciPipeline from '../../src/mock/surfaces/ci-pipeline.json';
import liveRelease from '../../src/mock/surfaces/live-release.json';
import liveReview from '../../src/mock/surfaces/live-review.json';
import params_ from '../../src/mock/surfaces/params.json';
import realBoard from '../../src/mock/surfaces/real-board.json';
import realRelease from '../../src/mock/surfaces/real-release.json';
import realReview from '../../src/mock/surfaces/real-review.json';
import release from '../../src/mock/surfaces/release.json';
import review from '../../src/mock/surfaces/review.json';
import { isShown } from './look';
import { openTask } from './render';

const media = (path: string) => `/api/sessions/t/files/raw?path=${encodeURIComponent(path)}`;
const build = (payload: { messages: object[] }, from: Surface | null = null) =>
  payload.messages.reduce<Surface | null>((s, m) => applyMessage(s, m, 'call'), from)!;
const draw = (surface: Surface, onAction = vi.fn().mockResolvedValue(undefined)) => ({
  onAction,
  ...render(<SurfaceView surface={surface} onAction={onAction} media={media} />),
});

describe('uam_surface', () => {
  test('a list template binds each row relatively, and a data patch updates it in place', () => {
    const first = build(board.create);
    const { rerender } = render(<SurfaceView surface={first} onAction={vi.fn()} media={media} />);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(8);
    expect(within(rows[3]).getByText('0044_receipts_backfill')).toBeTruthy();
    expect(within(rows[3]).getByText('Running')).toBeTruthy();
    const patched = build(board.patches[0], first);
    expect(patched.version).toBe(first.version + 3);
    rerender(<SurfaceView surface={patched} onAction={vi.fn()} media={media} />);
    expect(within(screen.getAllByRole('listitem')[3]).getByText('Done')).toBeTruthy();
    expect(screen.getByText('4 of 8 done, 1 running, 3 queued')).toBeTruthy();
  });

  test('a press with a required choice missing marks the empty rows instead of sending; filled, it posts every choice once', async () => {
    const user = userEvent.setup();
    const { onAction } = draw(build(review.create));
    const send = screen.getByRole('button', { name: 'Send decisions' });
    const groups = screen.getAllByRole('radiogroup');
    expect(groups).toHaveLength(6);
    // Unlabelled pickers are named by their row's words.
    expect(groups[0].getAttribute('aria-label')).toBe(
      'Action context is posted without checking the surface still exists',
    );
    expect(groups.some((g) => g.getAttribute('aria-invalid'))).toBe(false);
    await user.click(send);
    expect(onAction).not.toHaveBeenCalled();
    expect(groups.every((g) => g.getAttribute('aria-invalid') === 'true')).toBe(true);
    // In table rows the ring and the Button's message say it; the word is read with the row, not shown.
    const notes = groups.map((g) => document.getElementById(g.getAttribute('aria-describedby')!)!);
    expect(notes.map((n) => n.textContent)).toEqual(Array(6).fill('Required'));
    expect(notes.some(isShown)).toBe(false);
    expect(screen.getByRole('alert').textContent).toMatch(/\S/);
    // Blank text is empty: a labelled field shows the word under itself.
    const params = draw(build(params_.create));
    const endpoint = within(params.container).getByLabelText('Target endpoint');
    await user.clear(endpoint);
    await user.type(endpoint, '   ');
    await user.click(within(params.container).getByRole('button', { name: 'Run' }));
    expect(params.onAction).not.toHaveBeenCalled();
    expect(endpoint.getAttribute('aria-invalid')).toBe('true');
    const note = document.getElementById(endpoint.getAttribute('aria-describedby')!)!;
    expect(note.textContent).toBe('Required');
    expect(isShown(note)).toBe(true);
    params.unmount();
    for (const [i, g] of groups.entries())
      await user.click(within(g).getByRole('radio', { name: i % 2 ? 'Skip' : 'Fix' }));
    expect(screen.queryByText('Required')).toBeNull();
    await user.click(send);
    expect(onAction).toHaveBeenCalledWith({
      surface_id: 'review-surface-pr',
      name: 'review_decisions',
      source_component_id: 'send',
      context: { F1: ['fix'], F2: ['skip'], F3: ['fix'], F4: ['skip'], F5: ['fix'], F6: ['skip'] },
      base_path: '',
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      version: 1,
    });
  });

  test('media load only through the raw file route, icons draw, the date writes back, and the changelog dialog keeps its Button', async () => {
    const user = userEvent.setup();
    const { container, onAction } = draw(build(release.create));
    expect(screen.getByRole('img', { name: 'A migration board drawn as a card in a Thread' }).getAttribute('src')).toBe(
      '/api/sessions/t/files/raw?path=release%2Fscreenshot.jpg',
    );
    const video = container.querySelector('video')!;
    expect([video.getAttribute('src'), video.getAttribute('poster')]).toEqual([
      '/api/sessions/t/files/raw?path=release%2Fdemo.mp4',
      '/api/sessions/t/files/raw?path=release%2Fdemo-poster.jpg',
    ]);
    expect(container.querySelector('audio')!.getAttribute('src')).toBe(
      '/api/sessions/t/files/raw?path=release%2Fvoice-note.mp3',
    );
    expect(container.querySelectorAll('svg.lucide')).toHaveLength(4);
    const date = screen.getByLabelText('Release date') as HTMLInputElement;
    expect([date.type, date.value, date.min]).toEqual(['date', '2026-11-18', '2026-11-14']);
    fireEvent.change(date, { target: { value: '2026-11-20' } });
    await user.click(screen.getByRole('button', { name: 'Show changelog' }));
    const dialog = await screen.findByRole('dialog', { name: 'Show changelog' });
    // The trigger has no action: opening the dialog sends nothing.
    expect(onAction).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Approve release' }));
    expect(onAction).toHaveBeenCalledWith({
      surface_id: 'release-notes',
      name: 'approve_release',
      source_component_id: 'approve',
      context: { date: '2026-11-20' },
      base_path: '',
      request_id: expect.any(String),
      version: 1,
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(within(dialog).queryByText('Card from the agent')).toBeNull();
    expect(within(dialog).getByText('Sent to the agent')).toBeTruthy();
  });
});

describe('the card keeps its design whatever the model sends', () => {
  test('a root Card and nested Cards draw flat inside the one house card', () => {
    const { container } = draw(build(realRelease.create));
    expect(screen.getByRole('region', { name: 'Release sign-off · v0.23.0' })).toBeTruthy();
    // No box in a box: nothing inside carries a fill or a shadow of its own but the media and the inputs.
    expect(
      container.querySelectorAll('section div.bg-sunken, section div[class*="shadow"], section div.rounded-md'),
    ).toHaveLength(0);
  });

  test('a short lead line titles the card, a marked title too; a long instruction stays body text', () => {
    draw(build(realBoard.create));
    expect(screen.getByRole('region', { name: 'Staging database migrations' })).toBeTruthy();
    draw(build(release.create));
    expect(screen.getByRole('region', { name: 'uam 0.23.0 is ready to ship' })).toBeTruthy();
    const { container } = draw(build(realReview.create));
    expect(screen.getByText(/^Choose Fix, Skip, or Later/)).toBeTruthy();
    expect(cardTitle(build(realReview.create))).toBeNull();
    expect(container.querySelector('section')!.hasAttribute('aria-label')).toBe(false);
  });

  test('a row of icons or buttons packs to the start though the agent spread it', () => {
    draw(build(realRelease.create));
    const icons = screen.getByText('Settings').closest('div.flex-row')!;
    const actions = screen.getByRole('button', { name: 'Approve' }).closest('div.flex-row')!;
    for (const row of [icons, actions]) expect(row.className).not.toContain('justify-between');
  });

  test('an image without a variant keeps its shape up to the column, contained and rounded', () => {
    draw(build(realRelease.create));
    const image = screen.getByRole('img', { name: 'Settings page screenshot' });
    expect(image.getAttribute('src')).toBe('/api/sessions/t/files/raw?path=shots%2Fsettings-page.png');
    // At its own shape, up to the column's width and 448px high: never letterboxed.
    for (const name of ['w-auto', 'max-w-full', 'max-h-[28rem]', 'object-contain', 'rounded-md'])
      expect(image.classList.contains(name)).toBe(true);
  });

  test('template rows share one grid, a missing note keeps its cell, and Progress shows its share instead of its own name', () => {
    draw(build(realBoard.create, null));
    const list = screen.getByRole('list');
    expect((list as HTMLElement).style.gridTemplateColumns).toBe(
      'fit-content(24rem) auto minmax(6rem,1fr) fit-content(16rem)',
    );
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(8);
    for (const row of rows) expect(row.children).toHaveLength(4);
    expect(screen.queryByText('Progress')).toBeNull();
    expect(within(rows[0]).getByRole('progressbar').getAttribute('aria-valuetext')).toBe('100%');
    expect(within(rows[0]).getByText('100%')).toBeTruthy();
  });

  test('beside its row text a picker reads its own label but does not show it', () => {
    draw(build(realReview.create));
    const group = screen.getByRole('radiogroup', { name: 'Choice 1' });
    expect(group).toBeTruthy();
    expect(isShown(screen.getByText('Choice 1'))).toBe(false);
    expect(screen.getByText(/^1\. High/).classList.contains('flex-1')).toBe(true);
  });

  test('the real release Modal is titled by its content and sends nothing when opened', async () => {
    const user = userEvent.setup();
    const { onAction } = draw(build(realRelease.create));
    await user.click(screen.getByRole('button', { name: 'Show changelog' }));
    const dialog = await screen.findByRole('dialog', { name: "What's new in v0.23.0" });
    expect(within(dialog).getByText('Faster pickers')).toBeTruthy();
    expect(within(dialog).queryByText("What's new in v0.23.0", { selector: 'p' })).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe('the transcript', () => {
  const call = (tool: Partial<NonNullable<Item['tool']>>): Item => ({
    id: 'c',
    kind: 'tool',
    time: '',
    tool: { name: 'uam_surface', status: 'completed', ...tool },
  });

  test('only a call that created a surface shows a card', () => {
    expect(isSurfaceCall(call({ surface_id: 'board' }))).toBe(true);
    expect(isSurfaceCall(call({}))).toBe(false);
    expect(isSurfaceCall(call({ name: 'uam_chart', surface_id: 'board' }))).toBe(false);
  });

  test('an action line reads as the chip, named from the card, with every value it sent in view', async () => {
    const line =
      '[uam_surface action] {"version":"1.0","action":{"name":"approve","surfaceId":"release-signoff-v0230","sourceComponentId":"approve-button","timestamp":"2026-11-13T18:00:00Z","context":{"releaseAt":"2026-11-20T10:00:00"}}}';
    const action = parseActionLine(line)!;
    expect(parseActionLine('[uam_surface action] not json')).toBeNull();
    const { rerender } = render(<SurfaceActionChip action={action} sessionId="s" />);
    expect(screen.getByRole('group', { name: 'You: Pressed approve' })).toBeTruthy();
    rememberSurface('s', build(realRelease.create));
    rerender(<SurfaceActionChip action={action} sessionId="s" />);
    const chip = await screen.findByRole('group', { name: 'You: Pressed Approve · Release sign-off · v0.23.0' });
    // An older line has no field labels: the context key names the value.
    expect(within(chip).getByText('releaseAt').nextElementSibling!.textContent).toBe('2026-11-20T10:00:00');
  });

  test('a press names each value by the field that asked for it, and a press without values is one line', () => {
    const line =
      '[uam_surface action] {"version":"1.0","action":{"name":"run","surfaceId":"load","sourceComponentId":"run","label":"Run","title":"Load test configuration","context":{"users":250,"env":["staging"],"traces":true},"fields":{"users":"Concurrent users","traces":"Record traces","env":" "}}}';
    render(<SurfaceActionChip action={parseActionLine(line)!} sessionId="s3" />);
    const chip = screen.getByRole('group', { name: 'You: Pressed Run · Load test configuration' });
    const rows = [...chip.querySelectorAll('dt')].map(
      (dt) => `${dt.textContent}=${dt.nextElementSibling!.textContent}`,
    );
    expect(rows).toEqual(['Concurrent users=250', 'env=staging', 'Record traces=true']);
    const bare =
      '[uam_surface action] {"version":"1.0","action":{"name":"retry","surfaceId":"ci","sourceComponentId":"retry","label":"Retry","context":{}}}';
    render(<SurfaceActionChip action={parseActionLine(bare)!} sessionId="s3" />);
    expect(screen.getByRole('group', { name: 'You: Pressed Retry' }).querySelector('dl')).toBeNull();
  });

  test('the words uam froze in the action line at the press win over the card as it reads now', () => {
    const line =
      '[uam_surface action] {"version":"1.0","action":{"name":"approve","surfaceId":"release-signoff-v0230","sourceComponentId":"approve-button","label":"Ship it","title":"Release v0.23.0","context":{}}}';
    rememberSurface('s2', build(realRelease.create));
    render(<SurfaceActionChip action={parseActionLine(line)!} sessionId="s2" />);
    expect(screen.getByRole('group', { name: 'You: Pressed Ship it · Release v0.23.0' })).toBeTruthy();
  });

  test('the Cards Thread: cards for creating calls only, a deleted card says so, and the action line copies as sent', async () => {
    const { user } = await openTask('t-cards');
    await waitFor(() => expect(document.querySelectorAll('[data-surface]')).toHaveLength(10), { timeout: 5000 });
    expect(screen.getAllByText('Removed by the agent')).toHaveLength(1);
    expect(screen.queryByText(/no longer kept/)).toBeNull();
    const chip = await screen.findByRole(
      'group',
      { name: 'You: Pressed Send decisions · Review of #863: 6 findings' },
      { timeout: 5000 },
    );
    expect(screen.queryByText(/\[uam_surface action\]/)).toBeNull();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(
      within(chip.closest<HTMLElement>('[data-history-anchor]')!).getByRole('button', { name: 'Copy message' }),
    );
    await waitFor(() =>
      expect(copy).toHaveBeenCalledWith(
        expect.stringMatching(/^\[uam_surface action\] \{"version":"1\.0","action":\{"name":"review_decisions"/),
      ),
    );
    copy.mockRestore();
  }, 20000);
});

const text = (id: string, words: string): SurfaceComponent => ({ id, component: 'Text', text: words });
const surfaceOf = (components: SurfaceComponent[], data_model: Record<string, unknown> = {}, version = 1): Surface => ({
  surface_id: 's',
  call_id: 'c',
  catalog_id: 'urn:uam:catalog:v1',
  version,
  deleted: false,
  components,
  data_model,
});

describe('the review fixes', () => {
  test('a cleared number fails required and zero submits as a number', async () => {
    const user = userEvent.setup();
    const value = { '@path': '/count' };
    const { onAction } = draw(
      surfaceOf(
        [
          { id: 'root', component: 'Column', children: ['count', 'send'] },
          { id: 'count', component: 'TextField', variant: 'number', label: 'Count', value },
          {
            id: 'send',
            component: 'Button',
            child: 'label',
            '@checks': [{ condition: { '@call': 'required', args: { value } }, message: 'Enter a count' }],
            action: { event: { name: 'send', context: { count: value } } },
          },
          text('label', 'Send'),
        ],
        { count: 5 },
      ),
    );
    const input = screen.getByRole('spinbutton');
    const send = screen.getByRole('button', { name: 'Send' });
    await user.clear(input);
    await user.click(send);
    expect(onAction).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await user.type(input, '0');
    await user.click(send);
    expect(onAction.mock.calls[0][0].context).toEqual({ count: 0 });
  });

  test('a shared child doubling 24 levels deep stops at the budget with one quiet line', () => {
    const components: SurfaceComponent[] = [{ id: 'root', component: 'Column', children: ['n0', 'n0'] }];
    for (let i = 0; i < 24; i++)
      components.push({ id: `n${i}`, component: 'Column', children: [`n${i + 1}`, `n${i + 1}`] });
    components.push(text('n24', 'leaf'));
    // Without the budget it would look at 33 million.
    const byId = new Map(components.map((c) => [c.id, c]));
    const looks = vi.spyOn(byId, 'get');
    expect(drawnCount(byId, {}, 2000)).toBe(2001);
    expect(looks.mock.calls.length).toBeLessThan(10_000);
    draw(surfaceOf(components));
    expect(screen.getByText('This card is too large to show')).toBeTruthy();
    expect(screen.queryByText('leaf')).toBeNull();
  });

  test('a template counts once per item: 2,000 rows are too many, 100 are drawn', () => {
    const components = [
      { id: 'root', component: 'List', children: { componentId: 'row', path: '/rows' } },
      { id: 'row', component: 'Text', text: { '@path': 'name' } },
    ];
    const rows = (n: number) => ({ rows: Array.from({ length: n }, (_, i) => ({ name: `row ${i}` })) });
    const { unmount } = draw(surfaceOf(components, rows(2000)));
    expect(screen.getByText('This card is too large to show')).toBeTruthy();
    unmount();
    draw(surfaceOf(components, rows(100)));
    expect(screen.getByText('row 99')).toBeTruthy();
  });

  test("cards omit the repeated attribution and keep actions distinct from UAM's prompts", () => {
    draw(build(review.create));
    expect(screen.queryByText('Card from the agent')).toBeNull();
    const foot = screen.getByRole('button', { name: 'Send decisions' }).closest('div.flex-row')!;
    expect(foot.className).not.toMatch(/justify-(end|between)/);
  });

  test('a Card directly inside the root Card draws flat; one inside that is a hairline group', () => {
    const { container } = draw(
      surfaceOf([
        { id: 'root', component: 'Card', child: 'col' },
        { id: 'col', component: 'Column', children: ['outer'] },
        { id: 'outer', component: 'Card', child: 'inner' },
        { id: 'inner', component: 'Card', child: 'words' },
        text('words', 'grouped'),
      ]),
    );
    const groups = container.querySelectorAll('section div.border-hairline');
    expect(groups).toHaveLength(1);
    expect(groups[0].textContent).toBe('grouped');
  });

  test('an unsent edit survives an update to another value; where the agent changed it too, the agent wins and says so; after a send the edit is no longer kept', async () => {
    const user = userEvent.setup();
    const components = [
      { id: 'root', component: 'Column', children: ['name', 'note', 'go'] },
      { id: 'name', component: 'TextField', label: 'Name', value: { '@path': '/name' } },
      { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
      {
        id: 'go',
        component: 'Button',
        child: 'go-label',
        action: { event: { name: 'go', context: { name: { '@path': '/name' } } } },
      },
      text('go-label', 'Go'),
    ];
    const onAction = vi.fn().mockResolvedValue(undefined);
    const view = (model: Record<string, unknown>, version: number) => (
      <SurfaceView surface={surfaceOf(components, model, version)} onAction={onAction} media={media} />
    );
    const { rerender } = render(view({ name: 'a', note: 'x', status: 1 }, 1));
    const unsent = () => !!document.querySelector('[data-draft]');
    expect(unsent()).toBe(false);
    await user.type(screen.getByLabelText('Name'), 'b');
    expect(unsent()).toBe(true);
    await user.type(screen.getByLabelText('Note'), 'y');
    rerender(view({ name: 'a', note: 'agent', status: 2 }, 2));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('ab');
    const note = screen.getByLabelText('Note') as HTMLInputElement;
    expect(note.value).toBe('agent');
    expect(note.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(note.getAttribute('aria-describedby')!)!.textContent).toBe('Updated by the agent');
    await user.type(note, '!');
    expect(screen.queryByText('Updated by the agent')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onAction.mock.calls[0][0].context).toEqual({ name: 'ab' });
    await screen.findByText('Sent to the agent');
    rerender(view({ name: 'a', note: 'agent', status: 3 }, 3));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('a');
  });

  test('one action in flight per card: rows from one template are separate Buttons, and a second press waits', async () => {
    let finish = () => {};
    const onAction = vi.fn(
      () =>
        new Promise<void>((r) => {
          finish = r;
        }),
    );
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'List', children: { componentId: 'row', path: '/rows' } },
          { id: 'row', component: 'Row', children: ['label', 'run'] },
          { id: 'label', component: 'Text', text: { '@path': 'name' } },
          {
            id: 'run',
            component: 'Button',
            child: 'run-label',
            action: { event: { name: 'run', context: { name: { '@path': 'name' } } } },
          },
          text('run-label', 'Run'),
        ],
        { rows: [{ name: 'first' }, { name: 'second' }] },
      ),
      onAction,
    );
    const [first, second] = screen.getAllByRole('button', { name: 'Run' }) as HTMLButtonElement[];
    fireEvent.click(first);
    fireEvent.click(first);
    fireEvent.click(second);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toMatchObject({ context: { name: 'first' }, base_path: '/rows/0', version: 1 });
    await waitFor(() => expect(first.getAttribute('aria-busy')).toBe('true'));
    expect(second.disabled).toBe(true);
    await act(async () => finish());
    expect(second.disabled).toBe(false);
    fireEvent.click(second);
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(onAction.mock.calls[1][0].request_id).not.toBe(onAction.mock.calls[0][0].request_id);
  });

  test('a press names the version shown; pressed again after a lost answer it keeps its request id, after an answer it gets a new one', async () => {
    const onAction = vi
      .fn<(body: SurfaceAction) => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'Button', child: 'go-label', action: { event: { name: 'go' } } },
          text('go-label', 'Go'),
        ],
        {},
        4,
      ),
      onAction,
    );
    const go = screen.getByRole('button', { name: 'Go' });
    fireEvent.click(go);
    await screen.findByText('Could not send: offline');
    fireEvent.click(go);
    await screen.findByText('Sent to the agent');
    fireEvent.click(go);
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(3));
    const [first, retried, next] = onAction.mock.calls.map(([body]) => body);
    expect(first).toMatchObject({
      surface_id: 's',
      name: 'go',
      source_component_id: 'root',
      base_path: '',
      version: 4,
    });
    expect(retried.request_id).toBe(first.request_id);
    expect(next.request_id).not.toBe(first.request_id);
  });

  test('a press with no answer at all keeps its id for the same press; a refusal or changed values make a new press', async () => {
    const onAction = vi
      .fn<(body: SurfaceAction) => Promise<void>>()
      .mockRejectedValueOnce(new ApiError(0, 'offline'))
      .mockRejectedValueOnce(new ApiError(0, 'offline'))
      .mockRejectedValueOnce(new ApiError(400, 'refused'))
      .mockResolvedValue(undefined);
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'Column', children: ['note', 'go'] },
          { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
          {
            id: 'go',
            component: 'Button',
            child: 'go-label',
            action: { event: { name: 'go', context: { note: { '@path': '/note' } } } },
          },
          text('go-label', 'Go'),
        ],
        { note: 'a' },
        2,
      ),
      onAction,
    );
    const go = screen.getByRole('button', { name: 'Go' });
    const press = async (n: number) => {
      fireEvent.click(go);
      await waitFor(() => expect(onAction).toHaveBeenCalledTimes(n));
      await waitFor(() => expect(go.hasAttribute('disabled')).toBe(false));
    };
    await press(1);
    await press(2);
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'b' } });
    await press(3);
    await press(4);
    const ids = onAction.mock.calls.map(([body]) => body.request_id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    expect(onAction.mock.calls[2][0].context).toEqual({ note: 'b' });
    expect(ids[3]).not.toBe(ids[2]);
  });

  test("a press the Thread did not take keeps the owner's values; one that got no answer is sent again as it was, even after the card moved on", async () => {
    const onAction = vi
      .fn<(body: SurfaceAction) => Promise<Submission | undefined>>()
      .mockResolvedValueOnce({ request_id: 'r', status: 'rejected', error: 'the Thread is stopped', time: '' })
      .mockRejectedValueOnce(new ApiError(0, 'offline'))
      .mockResolvedValue({ request_id: 'r', status: 'queued', time: '' });
    const parts: SurfaceComponent[] = [
      { id: 'root', component: 'Column', children: ['note', 'go'] },
      { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
      {
        id: 'go',
        component: 'Button',
        child: 'go-label',
        action: { event: { name: 'go', context: { note: { '@path': '/note' } } } },
      },
      text('go-label', 'Go'),
    ];
    const { rerender } = render(
      <SurfaceView surface={surfaceOf(parts, { note: 'a', n: 1 }, 2)} onAction={onAction} media={media} />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'b' } });
    const go = screen.getByRole('button', { name: 'Go' });
    fireEvent.click(go);
    await screen.findByText('Could not send: the Thread is stopped');
    // An agent patch elsewhere does not overwrite the edit the rejected press carried.
    rerender(<SurfaceView surface={surfaceOf(parts, { note: 'a', n: 2 }, 3)} onAction={onAction} media={media} />);
    expect((screen.getByRole('textbox', { name: 'Note' }) as HTMLInputElement).value).toBe('b');
    fireEvent.click(go);
    await screen.findByText('Could not send: offline');
    rerender(<SurfaceView surface={surfaceOf(parts, { note: 'a', n: 3 }, 4)} onAction={onAction} media={media} />);
    fireEvent.click(go);
    await screen.findByText('Sent to the agent');
    const [rejected, lost, again] = onAction.mock.calls.map(([body]) => body);
    expect(lost.request_id).not.toBe(rejected.request_id);
    expect(again).toEqual(lost);
  });

  test('a long text field, a check box and the list pickers use the shared controls and write what the person picks', async () => {
    const user = userEvent.setup();
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((v) => ({ label: v.toUpperCase(), value: v }));
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'Column', children: ['note', 'agree', 'many', 'one'] },
          { id: 'note', component: 'TextField', label: 'Note', variant: 'longText', value: { '@path': '/note' } },
          { id: 'agree', component: 'CheckBox', label: 'Agree', value: { '@path': '/agree' } },
          {
            id: 'many',
            component: 'ChoicePicker',
            label: 'Tags',
            options: six,
            value: { '@path': '/tags' },
            variant: 'multipleSelection',
          },
          {
            id: 'one',
            component: 'ChoicePicker',
            label: 'Letter',
            options: six,
            value: { '@path': '/letter' },
            variant: 'mutuallyExclusive',
          },
        ],
        { note: '', agree: false, tags: ['a'], letter: 'b' },
      ),
    );
    const note = screen.getByRole('textbox', { name: 'Note' });
    expect(note.tagName).toBe('TEXTAREA');
    await user.type(note, 'hi');
    expect((note as HTMLTextAreaElement).value).toBe('hi');
    const agree = screen.getByRole('checkbox', { name: 'Agree' });
    expect(agree.getAttribute('aria-checked')).toBe('false');
    await user.click(agree);
    expect(screen.getByRole('checkbox', { name: 'Agree' }).getAttribute('aria-checked')).toBe('true');
    const tags = screen.getByRole('group', { name: 'Tags' });
    expect(within(tags).getByRole('checkbox', { name: 'A' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(tags).getByRole('checkbox', { name: 'C' }));
    expect(
      within(screen.getByRole('group', { name: 'Tags' }))
        .getByRole('checkbox', { name: 'C' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    await user.click(within(screen.getByRole('group', { name: 'Tags' })).getByRole('checkbox', { name: 'A' }));
    expect(
      within(screen.getByRole('group', { name: 'Tags' }))
        .getByRole('checkbox', { name: 'A' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    const letter = screen.getByRole('group', { name: 'Letter' });
    expect(within(letter).getByRole('radio', { name: 'B' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(letter).getByRole('radio', { name: 'E' }));
    expect(
      within(screen.getByRole('group', { name: 'Letter' }))
        .getByRole('radio', { name: 'E' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  test("a picker whose value is blank or no option's shows no segment as picked", () => {
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'List', children: { componentId: 'pick', path: '/rows' } },
          {
            id: 'pick',
            component: 'ChoicePicker',
            label: 'Decision',
            options: [
              { label: 'Fix', value: 'Fix' },
              { label: 'Skip', value: 'Skip' },
            ],
            value: { '@path': 'choice' },
            variant: 'mutuallyExclusive',
          },
        ],
        { rows: [{ choice: '' }, { choice: 'later' }, { choice: [] }, { choice: ['Skip'] }] },
      ),
    );
    const groups = screen.getAllByRole('radiogroup');
    expect(groups.map((g) => within(g).queryByRole('radio', { checked: true })?.textContent)).toEqual([
      undefined,
      undefined,
      undefined,
      'Skip',
    ]);
    // The thumb under the segments hides too: left at the first one, it reads as a choice.
    const hidden = groups.map((g) => g.className.includes('[&>span:first-child]:opacity-0'));
    expect(hidden).toEqual([true, true, true, false]);
  });

  test('a list picker bound to nothing marks its rows disabled, so they do not look pressable', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((v) => ({ label: v.toUpperCase(), value: v }));
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'Column', children: ['many', 'one', 'bound'] },
          { id: 'many', component: 'ChoicePicker', label: 'Tags', options: six, variant: 'multipleSelection' },
          { id: 'one', component: 'ChoicePicker', label: 'Letter', options: six, variant: 'mutuallyExclusive' },
          {
            id: 'bound',
            component: 'ChoicePicker',
            label: 'Bound',
            options: six,
            value: { '@path': '/bound' },
            variant: 'multipleSelection',
          },
        ],
        { bound: [] },
      ),
    );
    const rows = (group: string, role: 'checkbox' | 'radio') =>
      within(screen.getByRole('group', { name: group }))
        .getAllByRole(role)
        .map((c) => c.closest('label')!.hasAttribute('data-disabled'));
    expect(rows('Tags', 'checkbox')).toEqual(Array(6).fill(true));
    expect(rows('Letter', 'radio')).toEqual(Array(6).fill(true));
    expect(rows('Bound', 'checkbox')).toEqual(Array(6).fill(false));
  });

  test('typing in one template row redraws that row, not the others', async () => {
    const user = userEvent.setup();
    const seen = vi.fn(media);
    render(
      <SurfaceView
        surface={surfaceOf(
          [
            { id: 'root', component: 'List', children: { componentId: 'row', path: '/rows' } },
            { id: 'row', component: 'Row', children: ['pic', 'note'] },
            { id: 'pic', component: 'Image', url: { '@path': 'pic' }, variant: 'icon' },
            { id: 'note', component: 'TextField', value: { '@path': 'note' } },
          ],
          {
            rows: [
              { pic: 'a.png', note: '' },
              { pic: 'b.png', note: '' },
              { pic: 'c.png', note: '' },
            ],
            title: 't',
          },
        )}
        onAction={vi.fn()}
        media={seen}
      />,
    );
    seen.mockClear();
    await user.type(screen.getAllByRole('textbox')[1], 'x');
    expect(seen.mock.calls.map(([p]) => p)).toEqual(['b.png']);
    // The image keeps the catalog's small size.
    expect(document.querySelector('section img')!.classList.contains('size-6')).toBe(true);
  });

  test('icons are looked up by own name only, required reads blanks and false as empty and 0 as filled, and Progress clamps its value', () => {
    expect(() =>
      draw(
        surfaceOf([
          { id: 'root', component: 'Row', children: ['a', 'b'] },
          { id: 'a', component: 'Icon', name: '__proto__' },
          { id: 'b', component: 'Icon', name: 'toString' },
        ]),
      ),
    ).not.toThrow();
    expect(document.querySelectorAll('section svg')).toHaveLength(0);
    expect([filled('  '), filled(false), filled(0), filled([]), filled('x')]).toEqual([
      false,
      false,
      true,
      false,
      true,
    ]);
    draw(
      surfaceOf([
        { id: 'root', component: 'Column', children: ['p', 'q'] },
        { id: 'p', component: 'Progress', value: 150, max: 100 },
        { id: 'q', component: 'Progress', value: -5 },
      ]),
    );
    const [over, under] = screen.getAllByRole('progressbar');
    expect([over.getAttribute('aria-valuenow'), under.getAttribute('aria-valuenow')]).toEqual(['100', '0']);
  });

  test('array writes never turn sparse, and "/" or no path replaces the whole model', () => {
    const model = { list: ['a'] };
    expect(set(model, '/list/5', 'x')).toEqual(model);
    expect(set(model, '/list/1', 'b')).toEqual({ list: ['a', 'b'] });
    expect(set(model, '/list/-', 'b')).toEqual({ list: ['a', 'b'] });
    const s = surfaceOf([], { old: 1 });
    for (const path of ['/', undefined])
      expect(
        applyMessage(s, { updateDataModel: { surfaceId: 's', ...(path ? { path } : {}), value: { fresh: 2 } } })!
          .data_model,
      ).toEqual({ fresh: 2 });
  });
});

describe('review 4 and the live run', () => {
  test('an edit made while a press is in flight stays protected after the press succeeds', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    const onAction = vi.fn(
      () =>
        new Promise<void>((r) => {
          finish = r;
        }),
    );
    const components = [
      { id: 'root', component: 'Column', children: ['name', 'go'] },
      { id: 'name', component: 'TextField', label: 'Name', value: { '@path': '/name' } },
      {
        id: 'go',
        component: 'Button',
        child: 'go-label',
        action: { event: { name: 'go', context: { name: { '@path': '/name' } } } },
      },
      text('go-label', 'Go'),
    ];
    const view = (model: Record<string, unknown>, version: number) => (
      <SurfaceView surface={surfaceOf(components, model, version)} onAction={onAction} media={media} />
    );
    const { rerender } = render(view({ name: 'a' }, 1));
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    await user.type(name, 'b');
    await user.click(screen.getByRole('button', { name: 'Go' }));
    await user.type(name, 'c');
    await act(async () => finish());
    await screen.findByText('Sent to the agent');
    // The server keeps the sent 'ab' in the card, so the next version has it.
    rerender(view({ name: 'ab', other: 1 }, 2));
    expect(name.value).toBe('abc');
  });

  test('after a taken press, a new edit to a sent field survives the agent changing another field; where the agent changed it too, the agent wins', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn().mockResolvedValue({ request_id: 'r', status: 'queued', time: '' });
    const components = [
      { id: 'root', component: 'Column', children: ['name', 'note', 'go'] },
      { id: 'name', component: 'TextField', label: 'Name', value: { '@path': '/name' } },
      { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
      {
        id: 'go',
        component: 'Button',
        child: 'go-label',
        action: { event: { name: 'go', context: { name: { '@path': '/name' } } } },
      },
      text('go-label', 'Go'),
    ];
    const view = (model: Record<string, unknown>, version: number) => (
      <SurfaceView surface={surfaceOf(components, model, version)} onAction={onAction} media={media} />
    );
    const { rerender } = render(view({ name: 'a', note: 'x' }, 1));
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    await user.type(name, 'b');
    await user.click(screen.getByRole('button', { name: 'Go' }));
    await screen.findByText('Sent to the agent');
    await user.type(name, 'c');
    // The server keeps the sent 'ab' without a new version; the agent's next version changes only the note.
    rerender(view({ name: 'ab', note: 'agent' }, 2));
    expect(name.value).toBe('abc');
    expect(screen.queryAllByText('Updated by the agent')).toHaveLength(0);
    rerender(view({ name: 'agent', note: 'agent' }, 3));
    expect(name.value).toBe('agent');
    expect(document.getElementById(name.getAttribute('aria-describedby')!)!.textContent).toBe('Updated by the agent');
  });

  test.each([
    {
      card: 'the Button sends the object around the field',
      context: { form: { '@path': '/form' } },
      reason: (v: string) => ({ form: { reason: v } }),
      fields: [{ id: 'reason', component: 'TextField', label: 'Reason', value: { '@path': '/form/reason' } }],
    },
    {
      card: 'a Progress before the field reads its path',
      context: { reason: { '@path': '/reason' } },
      reason: (v: string) => ({ reason: v }),
      fields: [
        { id: 'bar', component: 'Progress', value: { '@path': '/reason' } },
        { id: 'reason', component: 'TextField', label: 'Reason', value: { '@path': '/reason' } },
      ],
    },
  ])(
    'after a taken press where $card, the server keeps nothing, so a new edit survives the agent changing another field',
    async ({ context, reason, fields }) => {
      const user = userEvent.setup();
      const onAction = vi.fn().mockResolvedValue({ request_id: 'r', status: 'queued', time: '' });
      const components = [
        { id: 'root', component: 'Column', children: [...fields.map((f) => f.id), 'note', 'go'] },
        ...fields,
        { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
        { id: 'go', component: 'Button', child: 'go-label', action: { event: { name: 'go', context } } },
        text('go-label', 'Go'),
      ];
      const view = (model: Record<string, unknown>, version: number) => (
        <SurfaceView surface={surfaceOf(components, model, version)} onAction={onAction} media={media} />
      );
      const { rerender } = render(view({ ...reason('a'), note: 'x' }, 1));
      const field = screen.getByLabelText('Reason') as HTMLInputElement;
      await user.type(field, 'b');
      await user.click(screen.getByRole('button', { name: 'Go' }));
      await screen.findByText('Sent to the agent');
      await user.type(field, 'c');
      // The card still holds the value from before the press; the agent's next version changes only the note.
      rerender(view({ ...reason('a'), note: 'agent' }, 2));
      expect(field.value).toBe('abc');
      expect(screen.queryAllByText('Updated by the agent')).toHaveLength(0);
    },
  );

  test('a template row names an unlabelled input through the Columns, Rows and Cards around it', () => {
    const field = { id: 'field', component: 'TextField', label: '', value: { '@path': 'note' } };
    const rows = {
      rows: [
        { name: 'alpha', note: '' },
        { name: 'beta', note: '' },
      ],
    };
    const { unmount } = draw(
      surfaceOf(
        [
          { id: 'root', component: 'List', children: { componentId: 'row', path: '/rows' } },
          { id: 'row', component: 'Row', children: ['words', 'box'] },
          { id: 'words', component: 'Text', text: { '@path': 'name' } },
          { id: 'box', component: 'Column', children: ['field'] },
          field,
        ],
        rows,
      ),
    );
    expect(screen.getAllByRole('textbox').map((t) => t.getAttribute('aria-label'))).toEqual(['alpha', 'beta']);
    unmount();
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'Column', children: { componentId: 'item', path: '/rows' } },
          { id: 'item', component: 'Column', children: ['words', 'group'] },
          { id: 'words', component: 'Text', text: { '@path': 'name' } },
          { id: 'group', component: 'Card', child: 'inner' },
          { id: 'inner', component: 'Column', children: ['field'] },
          field,
        ],
        rows,
      ),
    );
    expect(screen.getAllByRole('textbox').map((t) => t.getAttribute('aria-label'))).toEqual(['alpha', 'beta']);
  });

  test('"Updated by the agent" is announced by a live region mounted with the card', async () => {
    const user = userEvent.setup();
    const components = [{ id: 'root', component: 'TextField', label: 'Note', value: { '@path': '/note' } }];
    const view = (model: Record<string, unknown>, version: number) => (
      <SurfaceView surface={surfaceOf(components, model, version)} onAction={vi.fn()} media={media} />
    );
    const { container, rerender } = render(view({ note: 'x' }, 1));
    const region = container.querySelector('section > [role="status"].sr-only');
    expect(region?.textContent).toBe('');
    await user.type(screen.getByLabelText('Note'), 'y');
    rerender(view({ note: 'agent' }, 2));
    expect(region!.isConnected && region!.textContent).toBe('Updated by the agent');
  });

  test("a dialog in a template row is titled by that row's line", async () => {
    const user = userEvent.setup();
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'List', children: { componentId: 'item', path: '/items' } },
          { id: 'item', component: 'Modal', trigger: 'open', content: 'body' },
          { id: 'open', component: 'Button', child: 'open-label' },
          text('open-label', 'Details'),
          { id: 'body', component: 'Column', children: ['head', 'line'] },
          { id: 'head', component: 'Text', text: { '@path': 'title' } },
          { id: 'line', component: 'Text', text: { '@path': 'detail' } },
        ],
        { items: [{ title: 'Alpha release', detail: 'Ships Friday' }] },
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(within(await screen.findByRole('dialog', { name: 'Alpha release' })).getByText('Ships Friday')).toBeTruthy();
  });

  test('in a table row the layout sets the widths: a severity chip keeps its own width and the name takes a line of its own on a phone', () => {
    draw(build(review.create));
    const row = screen.getAllByRole('listitem')[0];
    expect([...row.querySelectorAll<HTMLElement>('[style]')].filter((n) => n.style.minWidth)).toHaveLength(0);
    expect(
      within(row)
        .getByText('Action context is posted without checking the surface still exists')
        .closest('.basis-full'),
    ).toBeTruthy();
  });

  test('the live review: words over a picker per item read as table rows, the repeated label read with the row, not shown, the picker sized to its words', () => {
    draw(build(liveReview.create));
    const list = screen.getByRole('list');
    expect((list as HTMLElement).style.gridTemplateColumns).toBe('minmax(0,1fr) auto');
    const groups = within(list).getAllByRole('radiogroup');
    expect(groups).toHaveLength(6);
    expect(groups[0].getAttribute('aria-label')).toBe(
      'Decision: 1. High — action context is posted without checking the surface still exists',
    );
    expect(screen.getAllByText('Decision').some(isShown)).toBe(false);
    expect(groups.every((g) => g.classList.contains('self-start'))).toBe(true);
    // A lone labelled picker in a form keeps its label shown, and is sized to its words too.
    const params = draw(build(params_.create));
    const env = within(params.container).getByRole('radiogroup', { name: 'Environment' });
    expect(env.classList.contains('self-start')).toBe(true);
    expect(isShown(within(params.container).getByText('Environment'))).toBe(true);
  });

  test('the live release: weighted icon groups pack to the start, a caption names its media, and the voice note says itself once', () => {
    const { container } = draw(build(liveRelease.create));
    const icons = screen.getByText('Notifications').closest('div.flex-row')!;
    expect([...icons.children].map((n) => (n as HTMLElement).style.flexGrow)).toEqual(['', '', '']);
    expect(screen.getByText('Settings screenshot').classList.contains('-mb-2')).toBe(true);
    expect(screen.getByText('Voice note').classList.contains('-mb-2')).toBe(true);
    expect(screen.queryByText('Release voice note')).toBeNull();
    expect(container.querySelector('audio')!.getAttribute('aria-label')).toBe('Release voice note');
    expect(container.querySelector('video')!.classList.contains('w-auto')).toBe(true);
  });
});

describe('the card in the transcript', () => {
  const client = (surface: (signal?: AbortSignal) => Promise<Surface>) =>
    ({
      surface: (_: string, __: string, signal?: AbortSignal) => surface(signal),
      surfaceAction: vi.fn(),
      rawFileUrl: (_: string, p: string) => p,
    }) as unknown as ApiClient;
  const mount = (api: ApiClient, version: number) => (
    <ApiContext.Provider value={api}>
      <SurfaceVersions value={{ c: version }}>
        <SurfaceCard sessionId="t" callId="c" />
      </SurfaceVersions>
    </ApiContext.Provider>
  );

  test("a refused press clears that Button's earlier Sent to the agent; another Button's stays", async () => {
    const onAction = vi
      .fn<(body: SurfaceAction) => Promise<Submission | undefined>>()
      .mockResolvedValueOnce({ request_id: 'r', status: 'queued', time: '' })
      .mockRejectedValueOnce(new ApiError(409, 'the card changed; review it and press again'))
      .mockResolvedValueOnce({ request_id: 'r', status: 'queued', time: '' })
      .mockResolvedValueOnce({ request_id: 'r', status: 'rejected', error: 'the budget is reached', time: '' })
      .mockResolvedValueOnce({ request_id: 'r', status: 'queued', time: '' })
      .mockRejectedValueOnce(new ApiError(409, 'the card changed; review it and press again'));
    draw(
      surfaceOf([
        { id: 'root', component: 'Row', children: ['go', 'stop'] },
        { id: 'go', component: 'Button', child: 'go-label', action: { event: { name: 'go' } } },
        { id: 'stop', component: 'Button', child: 'stop-label', action: { event: { name: 'stop' } } },
        text('go-label', 'Go'),
        text('stop-label', 'Stop'),
      ]),
      onAction,
    );
    const go = screen.getByRole('button', { name: 'Go' });
    const press = async (button: HTMLElement, n: number) => {
      fireEvent.click(button);
      await waitFor(() => expect(onAction).toHaveBeenCalledTimes(n));
      await waitFor(() => expect(go.hasAttribute('disabled')).toBe(false));
    };
    await press(go, 1);
    await screen.findByText('Sent to the agent');
    await press(go, 2);
    await screen.findByText('the card changed; review it and press again');
    expect(screen.queryByText('Sent to the agent')).toBeNull();
    await press(go, 3);
    await screen.findByText('Sent to the agent');
    await press(go, 4);
    await screen.findByText('Could not send: the budget is reached');
    expect(screen.queryByText('Sent to the agent')).toBeNull();
    // A refusal of another Button leaves the press Go got where it was.
    await press(go, 5);
    await press(screen.getByRole('button', { name: 'Stop' }), 6);
    await screen.findByText('the card changed; review it and press again');
    expect(go.parentElement!.textContent).toContain('Sent to the agent');
  });

  test('a failed refresh keeps the card and says it may be out of date, with Retry', async () => {
    const user = userEvent.setup();
    const answers = [
      () => Promise.resolve(build(review.create)),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(build(review.create)),
    ];
    const api = client(() => answers.shift()!());
    const { rerender } = render(mount(api, 1));
    await screen.findByRole('region', { name: 'Review of #863: 6 findings' });
    rerender(mount(api, 2));
    const stale = await screen.findByText(/May be out of date/);
    expect(screen.getByRole('region', { name: 'Review of #863: 6 findings' })).toBeTruthy();
    await user.click(within(stale).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/May be out of date/)).toBeNull());
  });

  test('a press on a card that changed meanwhile fetches it, says so quietly and keeps the unsent edit', async () => {
    const user = userEvent.setup();
    const components = [
      { id: 'root', component: 'Column', children: ['name', 'state', 'go'] },
      { id: 'name', component: 'TextField', label: 'Name', value: { '@path': '/name' } },
      { id: 'state', component: 'Text', text: { '@path': '/state' } },
      {
        id: 'go',
        component: 'Button',
        child: 'go-label',
        action: { event: { name: 'go', context: { name: { '@path': '/name' } } } },
      },
      text('go-label', 'Go'),
    ];
    const answers = [
      surfaceOf(components, { name: 'a', state: 'old' }, 1),
      surfaceOf(components, { name: 'a', state: 'new' }, 2),
    ];
    const api = client(() => Promise.resolve(answers.shift()!));
    vi.mocked(api.surfaceAction).mockRejectedValueOnce(
      new ApiError(409, 'the card changed; review it and press again'),
    );
    render(mount(api, 1));
    await user.type(await screen.findByLabelText('Name'), 'b');
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(vi.mocked(api.surfaceAction).mock.calls[0][1]).toMatchObject({ version: 1, context: { name: 'ab' } });
    expect((await screen.findByText('the card changed; review it and press again')).getAttribute('role')).toBe(
      'status',
    );
    await screen.findByText('new');
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('ab');
  });

  test('a taken press keeps the values it sent, and a reload shows them as the server keeps them', async () => {
    const user = userEvent.setup();
    const components = [
      { id: 'root', component: 'Column', children: ['name', 'go'] },
      { id: 'name', component: 'TextField', label: 'Name', value: { '@path': '/name' } },
      {
        id: 'go',
        component: 'Button',
        child: 'go-label',
        action: { event: { name: 'go', context: { name: { '@path': '/name' } } } },
      },
      text('go-label', 'Go'),
    ];
    // The server keeps the sent value without a new version, so the page that pressed sends its next press as it is.
    const stored = [surfaceOf(components, { name: 'a' }, 1)];
    const api = client(() => Promise.resolve(stored.shift() ?? surfaceOf(components, { name: 'ab' }, 1)));
    vi.mocked(api.surfaceAction).mockResolvedValue({ request_id: 'r', status: 'queued', time: '' });
    const { unmount } = render(mount(api, 1));
    await user.type(await screen.findByLabelText('Name'), 'b');
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(vi.mocked(api.surfaceAction).mock.calls[0][1]).toMatchObject({ version: 1, context: { name: 'ab' } });
    await screen.findByText('Sent to the agent');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('ab');
    unmount();
    render(mount(api, 1));
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('ab'));
  });

  test('an unsent edit survives a failed refresh and the one after it', async () => {
    const user = userEvent.setup();
    const components = [{ id: 'root', component: 'TextField', label: 'Name', value: { '@path': '/name' } }];
    const answers = [
      () => Promise.resolve(surfaceOf(components, { name: 'a' }, 1)),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(surfaceOf(components, { name: 'a' }, 3)),
    ];
    const api = client(() => answers.shift()!());
    const { rerender } = render(mount(api, 1));
    await user.type(await screen.findByLabelText('Name'), 'b');
    rerender(mount(api, 2));
    const stale = await screen.findByText(/May be out of date/);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('ab');
    await user.click(within(stale).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/May be out of date/)).toBeNull());
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('ab');
  });

  test('a surface the server does not know draws nothing; only a tombstone says the agent removed it', async () => {
    const { container, unmount } = render(
      mount(
        client(() => Promise.reject(new ApiError(404, 'no surface'))),
        1,
      ),
    );
    await waitFor(() => expect(container.querySelector('[aria-busy], [role="status"]')).toBeNull());
    expect(container.textContent).toBe('');
    unmount();
    render(
      mount(
        client(() => Promise.resolve({ ...build(review.create), deleted: true })),
        1,
      ),
    );
    expect(await screen.findByText('Removed by the agent')).toBeTruthy();
  });
});

describe("rows keep their identity through the agent's changes", () => {
  const jobs = (list: object[], version: number) =>
    surfaceOf(
      [
        { id: 'root', component: 'List', children: { componentId: 'row', path: '/jobs' } },
        { id: 'row', component: 'Row', children: ['name', 'note', 'retry'] },
        { id: 'name', component: 'Text', text: { '@path': 'name' } },
        { id: 'note', component: 'TextField', label: 'Note', value: { '@path': 'note' } },
        {
          id: 'retry',
          component: 'Button',
          child: 'retry-label',
          action: { event: { name: 'retry', context: { job: { '@path': 'id' }, note: { '@path': 'note' } } } },
        },
        text('retry-label', 'Retry'),
      ],
      { jobs: list },
      version,
    );
  const job = (id: string, note = '') => ({ id, name: id, note });
  const row = (name: string) => screen.getByText(name).closest<HTMLElement>('[role="listitem"]')!;
  const note = (name: string) => within(row(name)).getByRole<HTMLInputElement>('textbox');

  test('the helpers follow an item by its unique id and fall back to its index', () => {
    const before = { jobs: [job('build'), job('test')] };
    const after = { jobs: [job('lint'), job('build'), job('test')] };
    expect(rebasePath(before, after, '/jobs/1/note')).toBe('/jobs/2/note');
    expect(rebasePath(before, { jobs: [job('build')] }, '/jobs/1/note')).toBeNull();
    expect(keyPath(after, stableKey(before, '/jobs/1'))).toBe('/jobs/2');
    // Without ids, or with an id two items share, the index stays the identity.
    const plain = { jobs: [{ name: 'a' }, { name: 'b' }] };
    expect(rebasePath(plain, { jobs: [{ name: 'x' }, ...plain.jobs] }, '/jobs/1/name')).toBe('/jobs/1/name');
    const twice = { jobs: [job('a'), job('a')] };
    expect(rebasePath(twice, { jobs: [job('b'), ...twice.jobs] }, '/jobs/1/note')).toBe('/jobs/1/note');
    expect(rebasePath(before, after, '/')).toBe('/');
  });

  test('an inserted row leaves the typing, focus and value with the job they belong to, and a press names its new place', async () => {
    const onAction = vi.fn().mockResolvedValue(undefined);
    const { rerender } = draw(jobs([job('build'), job('test')], 1), onAction);
    const input = note('test');
    input.focus();
    fireEvent.change(input, { target: { value: 'flaky' } });
    rerender(
      <SurfaceView surface={jobs([job('lint'), job('build'), job('test')], 2)} onAction={onAction} media={media} />,
    );
    // The same element, still focused, still in the test row: React moved it with its item.
    expect(note('test')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('flaky');
    expect(note('lint').value).toBe('');
    expect(note('build').value).toBe('');
    fireEvent.click(within(row('test')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    expect(onAction.mock.calls[0][0]).toMatchObject({
      base_path: '/jobs/2',
      version: 2,
      context: { job: 'test', note: 'flaky' },
    });
  });

  test("an edit in a row the agent removed goes with it; the agent's change to an edited value still wins and says so", () => {
    const { rerender } = draw(jobs([job('build'), job('test')], 1));
    fireEvent.change(note('test'), { target: { value: 'flaky' } });
    fireEvent.change(note('build'), { target: { value: 'mine' } });
    rerender(<SurfaceView surface={jobs([job('build', 'agent')], 2)} onAction={vi.fn()} media={media} />);
    expect(screen.queryByText('test')).toBeNull();
    expect(screen.queryByDisplayValue('flaky')).toBeNull();
    expect(note('build').value).toBe('agent');
    expect(within(row('build')).getByText('Updated by the agent')).toBeTruthy();
  });

  test('a press in flight and its Sent line stay with their row when the agent inserts one before it', async () => {
    let finish: (s: Submission) => void = () => {};
    const onAction = vi.fn(
      () =>
        new Promise<Submission>((r) => {
          finish = r;
        }),
    );
    const { rerender } = draw(jobs([job('build'), job('test')], 1), onAction);
    fireEvent.click(within(row('test')).getByRole('button', { name: 'Retry' }));
    rerender(
      <SurfaceView surface={jobs([job('lint'), job('build'), job('test')], 2)} onAction={onAction} media={media} />,
    );
    const busy = within(row('test')).getByRole('button', { name: 'Retry' });
    await waitFor(() => expect(busy.getAttribute('aria-busy')).toBe('true'));
    expect(within(row('lint')).getByRole<HTMLButtonElement>('button', { name: 'Retry' }).disabled).toBe(true);
    await act(async () => finish({ request_id: 'r', status: 'queued', time: '' }));
    expect(within(row('test')).getByText('Sent to the agent')).toBeTruthy();
    expect(within(row('lint')).queryByText('Sent to the agent')).toBeNull();
  });

  test('pressed again after a lost answer, a moved row resends the same request, so the server can answer it once', async () => {
    const onAction = vi
      .fn<(body: SurfaceAction) => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const { rerender } = draw(jobs([job('build'), job('test')], 1), onAction);
    fireEvent.click(within(row('test')).getByRole('button', { name: 'Retry' }));
    await screen.findByText(/Could not send/);
    rerender(
      <SurfaceView surface={jobs([job('lint'), job('build'), job('test')], 2)} onAction={onAction} media={media} />,
    );
    fireEvent.click(within(row('test')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(2));
    expect(onAction.mock.calls[1][0]).toEqual(onAction.mock.calls[0][0]);
    expect(onAction.mock.calls[1][0]).toMatchObject({ base_path: '/jobs/1', version: 1 });
  });

  test('a Progress with no value shows a dash and no number; zero is 0%', () => {
    draw(
      surfaceOf(
        [
          { id: 'root', component: 'Column', children: ['skipped', 'zero'] },
          { id: 'skipped', component: 'Progress', value: { '@path': '/none' } },
          { id: 'zero', component: 'Progress', value: { '@path': '/zero' } },
        ],
        { zero: 0 },
      ),
    );
    const [skipped, zero] = screen.getAllByRole('progressbar');
    expect(skipped.textContent).toBe('—');
    expect(skipped.hasAttribute('aria-valuenow')).toBe(false);
    expect(skipped.getAttribute('aria-valuetext')).toBe('No value');
    expect(zero.textContent).toBe('0%');
    expect(zero.getAttribute('aria-valuenow')).toBe('0');
  });

  test('the CI card: the run fails Test and skips Publish in place, an inserted stage keeps the note, and Retry sends it', async () => {
    const onAction = vi.fn().mockResolvedValue(undefined);
    let surface = build(ciPipeline.create);
    const { rerender } = draw(surface, onAction);
    expect(screen.getByRole('region', { name: 'CI on main · run 185' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Test, Running' })).toBeTruthy();
    expect(screen.queryByText(/Total \d+ s/)).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Note for the retry' }), {
      target: { value: 'flaky runner' },
    });
    for (const patch of ciPipeline.patches) {
      surface = build(patch, surface);
      rerender(<SurfaceView surface={surface} onAction={onAction} media={media} />);
    }
    expect(await screen.findByText('Total 101 s')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Test, Failed/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish, Skipped' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'List' })).toBeNull();
    const stages = screen.getAllByRole('button').filter((button) => button.hasAttribute('data-row-button'));
    expect(stages.map((button) => button.querySelector('.cr-name')?.textContent)).toEqual([
      'Install',
      'Lint',
      'Build',
      'Test',
      'Publish',
    ]);
    expect(screen.getByRole('button', { name: /Test, Failed/ }).querySelector('.lucide-circle-x')).toBeTruthy();
    expect(
      within(screen.getByRole('button', { name: 'Publish, Skipped' }).closest('tr')!).getByText('Skipped'),
    ).toBeTruthy();
    expect(screen.getByText(/Test failed after 64 s, so Publish was skipped/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Note for the retry' }).value).toBe('flaky runner');
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed jobs' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    expect(onAction.mock.calls[0][0]).toMatchObject({
      name: 'retry_failed',
      version: surface.version,
      context: { note: 'flaky runner' },
    });
  });
});

describe('late reads of a card', () => {
  /** A client whose reads finish only when the test says, and never on their abort signal: a late answer arrives anyway. */
  const held = () => {
    const pending: { call: string; done: (s: Surface) => void }[] = [];
    const api = {
      surface: vi.fn((_: string, call: string) => new Promise<Surface>((done) => pending.push({ call, done }))),
      surfaceAction: vi.fn(),
      rawFileUrl: (_: string, p: string) => p,
    } as unknown as ApiClient;
    return { api, pending };
  };
  const at = (api: ApiClient, callId: string, versions: Record<string, number>, refresh = 'a') => (
    <ApiContext.Provider value={api}>
      <SurfaceScope versions={versions} refresh={refresh}>
        <SurfaceCard sessionId="t" callId={callId} />
      </SurfaceScope>
    </ApiContext.Provider>
  );
  const titled = (title: string, version: number, deleted = false) => ({
    ...surfaceOf([{ id: 'root', component: 'Text', text: title, variant: 'title' }], {}, version),
    deleted,
  });

  test('a v1 read that answers after the v2 tombstone leaves the card removed', async () => {
    const { api, pending } = held();
    const { rerender } = render(at(api, 'c', { c: 1 }));
    rerender(at(api, 'c', { c: 2 }));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].done(titled('CI on main', 2, true)));
    await screen.findByText('Removed by the agent');
    await act(async () => pending[0].done(titled('CI on main', 1)));
    expect(screen.getByText('Removed by the agent')).toBeTruthy();
    expect(screen.queryByText('CI on main')).toBeNull();
  });

  test('a lower version after a higher one keeps the higher, and a tombstone is never undone', async () => {
    const { api, pending } = held();
    const { rerender } = render(at(api, 'c', {}, 'a'));
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].done(titled('Version two', 2)));
    rerender(at(api, 'c', {}, 'b'));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].done(titled('Version one', 1)));
    expect(screen.getByText('Version two')).toBeTruthy();
    rerender(at(api, 'c', {}, 'c'));
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () => pending[2].done(titled('Version two', 2, true)));
    await screen.findByText('Removed by the agent');
    rerender(at(api, 'c', {}, 'd'));
    await waitFor(() => expect(pending).toHaveLength(4));
    await act(async () => pending[3].done(titled('Version three', 3)));
    expect(screen.getByText('Removed by the agent')).toBeTruthy();
  });

  test('the card of another call starts empty: nothing of the first card shows while it loads', async () => {
    const { api, pending } = held();
    const { rerender } = render(at(api, 'first', {}));
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].done(titled('First card', 1)));
    rerender(at(api, 'second', {}));
    expect(screen.queryByText('First card')).toBeNull();
    expect(screen.getByText('Loading the card…')).toBeTruthy();
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].call).toBe('second');
    await act(async () => pending[1].done(titled('Second card', 1)));
    expect(screen.getByText('Second card')).toBeTruthy();
  });
});

describe('a reconnect checks each open card once', () => {
  const mount = (api: ApiClient, refresh: string) => (
    <ApiContext.Provider value={api}>
      <SurfaceVersions value={{}}>
        <SurfaceRefresh value={refresh}>
          <SurfaceCard sessionId="t" callId="c" />
        </SurfaceRefresh>
      </SurfaceVersions>
    </ApiContext.Provider>
  );
  const card = (version: number, summary: string) =>
    surfaceOf(
      [
        { id: 'root', component: 'Column', children: ['title', 'summary', 'note'] },
        { id: 'title', component: 'Text', text: 'CI on main', variant: 'title' },
        { id: 'summary', component: 'Text', text: { '@path': '/summary' } },
        { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
      ],
      { summary, note: '' },
      version,
    );

  test('the same version keeps the card as drawn with its unsent edit; a version missed while away shows', async () => {
    const answers = [card(1, 'Running'), card(1, 'Running'), card(2, 'Failed')];
    const surface = vi.fn(() => Promise.resolve(answers.shift()!));
    const api = { surface, surfaceAction: vi.fn(), rawFileUrl: (_: string, p: string) => p } as unknown as ApiClient;
    const { rerender } = render(mount(api, 'a'));
    const region = await screen.findByRole('region', { name: 'CI on main' });
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Note' });
    fireEvent.change(input, { target: { value: 'mine' } });
    rerender(mount(api, 'b'));
    await waitFor(() => expect(surface).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('region', { name: 'CI on main' })).toBe(region);
    expect(input.value).toBe('mine');
    // Nothing else refetches: the same refresh key again is no reconnect.
    rerender(mount(api, 'b'));
    rerender(mount(api, 'c'));
    await screen.findByText('Failed');
    expect(surface).toHaveBeenCalledTimes(3);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Note' }).value).toBe('mine');
  });
});
