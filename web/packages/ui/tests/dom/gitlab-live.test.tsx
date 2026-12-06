import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useRef, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type GitLabItemSummary } from '../../src/api';
import { GitLabItemView } from '../../src/components/GitLabItems';
import { GitLabItemsContext, useGitLabOrigin, useSummaries } from '../../src/components/GitLabStrip';
import { refKey, type GitLabRef } from '../../src/lib/gitlabRefs';

// GitLab items on screen stay live: a running pipeline or job every 20 s, an open merge request
// every minute, nothing once finished; only while on screen and while the tab is visible.

let visibility: DocumentVisibilityState = 'visible';
const observers: { callback: IntersectionObserverCallback; target?: Element }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  observers.length = 0;
  vi.stubGlobal('IntersectionObserver', class {
    entry: { callback: IntersectionObserverCallback; target?: Element };
    constructor(callback: IntersectionObserverCallback) { this.entry = { callback }; observers.push(this.entry); }
    observe(target: Element) { this.entry.target = target; }
    disconnect() {}
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const states = new Map<string, Partial<GitLabItemSummary>>();
function serve() {
  return vi.spyOn(api, 'gitlabItems').mockImplementation(async (_id, refs) => ({ items: refs.map((ref) => ({ ref, kind: ref.split(':')[0], ...states.get(ref) })) }));
}

function Probe({ sessionId, refs, box = false }: Readonly<{ sessionId: string; refs: GitLabRef[]; box?: boolean }>) {
  const target = useRef<HTMLDivElement>(null);
  const items = useSummaries(sessionId, refs, box ? target : undefined);
  return <div ref={target}>{refs.map((r) => { const item = items.get(refKey(r)); return <span key={refKey(r)}>{`${refKey(r)}=${item?.state ?? ''}${item?.stale ? ' stale' : ''}`}</span>; })}</div>;
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const asked = (read: ReturnType<typeof serve>) => read.mock.calls.map(([, refs]) => refs.join(' '));
const intersect = (on: boolean) => act(() => { for (const o of observers) o.callback([{ target: o.target!, isIntersecting: on } as IntersectionObserverEntry], {} as IntersectionObserver); });

test('running items are read every 20 s and open merge requests every minute, together; finished items stop', async () => {
  states.set('pipeline:1', { state: 'running' }).set('mr:2', { state: 'opened', draft: true }).set('pipeline:3', { state: 'success' });
  const read = serve();
  render(<Probe sessionId="cadence" refs={[{ kind: 'pipeline', id: 1 }, { kind: 'mr', id: 2 }, { kind: 'pipeline', id: 3 }]} />);
  await advance(0);
  expect(asked(read)).toEqual(['pipeline:1 mr:2 pipeline:3']);
  await advance(20_000);
  await advance(20_000);
  await advance(20_000);
  expect(asked(read)).toEqual(['pipeline:1 mr:2 pipeline:3', 'pipeline:1', 'pipeline:1', 'pipeline:1 mr:2']);
  states.set('pipeline:1', { state: 'failed' });
  await advance(20_000);
  expect(screen.getByText('pipeline:1=failed')).toBeTruthy();
  read.mockClear();
  await advance(180_000);
  expect(asked(read)).toEqual(['mr:2', 'mr:2', 'mr:2']);
});

test('a caller with no items does not redraw when another item\'s state changes', async () => {
  states.set('pipeline:11', { state: 'running' });
  serve();
  const drawn = vi.fn();
  function Empty() {
    drawn();
    useSummaries('quiet', []);
    return null;
  }
  render(<><Probe sessionId="quiet" refs={[{ kind: 'pipeline', id: 11 }]} /><Empty /></>);
  const first = drawn.mock.calls.length;
  await advance(0);
  states.set('pipeline:11', { state: 'failed' });
  await advance(20_000);
  expect(screen.getByText('pipeline:11=failed')).toBeTruthy();
  expect(drawn).toHaveBeenCalledTimes(first);
});

test('a hidden tab reads nothing; coming back reads what is older than 15 s at once', async () => {
  states.set('job:7', { state: 'running' });
  const read = serve();
  render(<Probe sessionId="hidden" refs={[{ kind: 'job', id: 7 }]} />);
  await advance(0);
  visibility = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  read.mockClear();
  await advance(120_000);
  expect(read).not.toHaveBeenCalled();
  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await advance(0);
  expect(asked(read)).toEqual(['job:7']);
});

test('a strip off screen reads nothing until it scrolls into view', async () => {
  states.set('pipeline:4', { state: 'pending' });
  const read = serve();
  render(<Probe sessionId="offscreen" box refs={[{ kind: 'pipeline', id: 4 }]} />);
  await advance(30_000);
  expect(read).not.toHaveBeenCalled();
  intersect(true);
  await advance(0);
  expect(asked(read)).toEqual(['pipeline:4']);
  intersect(false);
  await advance(120_000);
  expect(asked(read)).toEqual(['pipeline:4']);
  intersect(true);
  await advance(0);
  expect(asked(read)).toEqual(['pipeline:4', 'pipeline:4']);
});

test('a failed or rate limited read keeps the last state, marked stale', async () => {
  states.set('pipeline:5', { state: 'running' });
  const read = serve();
  render(<Probe sessionId="stale" refs={[{ kind: 'pipeline', id: 5 }]} />);
  await advance(0);
  expect(screen.getByText('pipeline:5=running')).toBeTruthy();
  read.mockRejectedValueOnce(new Error('offline'));
  await advance(20_000);
  expect(screen.getByText('pipeline:5=running stale')).toBeTruthy();
  read.mockResolvedValueOnce({ items: [{ ref: 'pipeline:5', kind: '', error: 'GitLab is rate limiting requests. Try again later.', stale: true }] });
  await advance(20_000);
  expect(screen.getByText('pipeline:5=running stale')).toBeTruthy();
  await advance(20_000);
  expect(screen.getByText('pipeline:5=running')).toBeTruthy();
});

test('the open panel reads its running pipeline again on the same cadence', async () => {
  states.set('pipeline:91', { state: 'running', pipeline_id: 91 });
  serve();
  const detail = vi.spyOn(api, 'gitlabPipelineDetail').mockResolvedValue({ pipeline: { id: 91, status: 'running', sha: 'a'.repeat(40), ref: 'demo', web_url: '' }, jobs: [] });
  const state = { supported: true, auto_investigate: false, can_investigate: false, origin: { host: 'gitlab.example.com', path: 'group/repo' } };
  const current: GitLabRef = { kind: 'pipeline', id: 91 };
  render(<GitLabItemsContext.Provider value={{ sessionId: 'panel', origin: state.origin, state, current, open: vi.fn() }}><GitLabItemView refs={[current]} current={current} onOpen={vi.fn()} /></GitLabItemsContext.Provider>);
  await advance(0);
  expect(detail).toHaveBeenCalledTimes(1);
  await advance(20_000);
  expect(detail).toHaveBeenCalledTimes(2);
  states.set('pipeline:91', { state: 'success', pipeline_id: 91 });
  await advance(20_000);
  await advance(60_000);
  expect(detail).toHaveBeenCalledTimes(3);
});

test('a job log opens at its end, where the failure is, and follows a running job unless scrolled up', async () => {
  let height = 1000;
  Object.defineProperty(HTMLPreElement.prototype, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(HTMLPreElement.prototype, 'clientHeight', { configurable: true, get: () => 200 });
  try {
    states.set('job:7', { state: 'running', title: 'lint', pipeline_id: 91 });
    serve();
    vi.spyOn(api, 'gitlabPipelineDetail').mockResolvedValue({ pipeline: { id: 91, status: 'running', sha: 'a'.repeat(40), ref: 'demo', web_url: '' }, jobs: [{ id: 7, name: 'lint', stage: 'test', status: 'running', allow_failure: false, web_url: '' }] });
    let text = 'Preparing the executor\nstep 1\n';
    vi.spyOn(api, 'gitlabJobTrace').mockImplementation(async () => ({ text, truncated: false }));
    const state = { supported: true, auto_investigate: false, can_investigate: false, origin: { host: 'gitlab.example.com', path: 'group/repo' } };
    const current: GitLabRef = { kind: 'job', id: 7 };
    render(<GitLabItemsContext.Provider value={{ sessionId: 'log', origin: state.origin, state, current, open: vi.fn() }}><GitLabItemView refs={[current]} current={current} onOpen={vi.fn()} /></GitLabItemsContext.Provider>);
    await advance(0);
    const log = screen.getByText('step 1').closest('pre')!;
    expect(log.scrollTop).toBe(1000);
    // Scrolled up: the growing log keeps the owner's place.
    log.scrollTop = 300;
    fireEvent.scroll(log);
    text += 'step 2\n';
    height = 1200;
    await advance(20_000);
    expect(screen.getByText('step 2')).toBeTruthy();
    expect(log.scrollTop).toBe(300);
    // Back at the end: it follows again.
    log.scrollTop = 1000;
    fireEvent.scroll(log);
    text += 'step 3\n';
    height = 1400;
    await advance(20_000);
    expect(screen.getByText('step 3')).toBeTruthy();
    expect(log.scrollTop).toBe(1400);
  } finally {
    delete (HTMLPreElement.prototype as { scrollHeight?: number }).scrollHeight;
    delete (HTMLPreElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('the Thread\'s GitLab project is read once also while a turn runs, again when a turn ends, never when one starts', async () => {
  vi.spyOn(api, 'supports').mockReturnValue(true);
  const origin = vi.spyOn(api, 'gitlabPipeline').mockResolvedValue({ supported: true, auto_investigate: false, can_investigate: false, origin: { host: 'gitlab.example.com', path: 'group/repo' } });
  const wrapper = ({ children }: { children: ReactNode }) => <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
  const { result, rerender } = renderHook(({ working }) => useGitLabOrigin('live', working), { wrapper, initialProps: { working: true } });
  // Opened mid-turn: read at once, so the conversation links GitLab before the turn ends.
  await act(async () => {});
  expect(result.current?.origin?.path).toBe('group/repo');
  expect(origin).toHaveBeenCalledTimes(1);
  rerender({ working: false });
  await act(async () => {});
  expect(origin).toHaveBeenCalledTimes(2);
  rerender({ working: true });
  rerender({ working: true });
  await act(async () => {});
  expect(origin).toHaveBeenCalledTimes(2);
});
