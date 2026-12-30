// An image over the limit is made smaller before it uploads, and its chip says so (lib/smallerImage.ts). The browser's
// decoder and canvas are fakes here; web/e2e/composer-large-image.spec.ts has the real ones.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { composer, openTask, renderApp } from './render';

const MB = 1024 * 1024;
const box = () => within(composer().closest('form')!);
const picture = (name: string, type: string, size: number, head: number[] = []) => {
  const bytes = new Uint8Array(size);
  bytes.set(head);
  return new File([bytes], name, { type });
};
/** The start of an animated PNG: its signature, and `acTL` as the first chunk. */
const APNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c];
const input = () => document.querySelector<HTMLInputElement>('form input[type="file"]')!;

/** What the fake canvas makes of each format, in bytes; a format that is absent cannot be written. */
let made: Record<string, number>;
let decode: ReturnType<typeof vi.fn>;
let drawn: string[];
/** The canvases it used. */
let canvases: Set<HTMLCanvasElement>;

beforeEach(() => {
  made = { 'image/png': 8 * MB, 'image/webp': 1 * MB, 'image/jpeg': 2 * MB };
  drawn = [];
  canvases = new Set();
  decode = vi.fn(async () => ({ width: 4032, height: 3024, close() {} }));
  vi.stubGlobal('createImageBitmap', decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    // Every method of a context, for whatever else draws (a badge measures its text).
    (() => new Proxy({}, { get: () => () => ({ width: 1 }), set: () => true })) as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type) {
    canvases.add(this);
    drawn.push(`${this.width}x${this.height} ${type}`);
    const size = made[type!];
    // The store sniffs what arrives, so it starts as a WebP does.
    const bytes = new Uint8Array(size ?? 9 * MB);
    bytes.set(new TextEncoder().encode('RIFF....WEBP'));
    done(new Blob([bytes], { type: size === undefined ? 'image/png' : type }));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('a screenshot over the limit goes smaller, and the chip says what was done', async () => {
  const { user } = await openTask('t3');
  const upload = vi.spyOn(api, 'upload');
  await user.upload(input(), picture('shot.png', 'image/png', 5 * MB));
  const name = await box().findByTitle('shot.webp, made smaller: 4032 × 3024 to 2000 × 1500');
  // A screen reader hears it with the file.
  expect(name.getAttribute('aria-description')).toBe('made smaller: 4032 × 3024 to 2000 × 1500');
  const sent = upload.mock.calls[0][1];
  expect([sent.name, sent.type, sent.size]).toEqual(['shot.webp', 'image/webp', 1 * MB]);
  // Its own format was tried first.
  expect(drawn).toEqual(['2000x1500 image/png', '2000x1500 image/webp']);
  // Once it is stored the chip still says it.
  await waitFor(() => expect(box().getByText(/1\.0 MB · Image/)).toBeTruthy());
  expect(box().getByTitle(/^shot\.webp, made smaller/)).toBeTruthy();
});

test('an image that fits goes as it is, whatever its size in pixels', async () => {
  const { user } = await openTask('t3');
  const upload = vi.spyOn(api, 'upload');
  const file = picture('wide.png', 'image/png', 3 * MB);
  await user.upload(input(), file);
  expect(await box().findByTitle('wide.png')).toBeTruthy();
  expect(decode).not.toHaveBeenCalled();
  expect(upload.mock.calls[0][1]).toBe(file);
});

test('while it works the chip says so, Send waits, and removing the chip stops it', async () => {
  let ready!: (b: unknown) => void;
  decode.mockImplementation(() => new Promise((resolve) => (ready = resolve)));
  const { user } = await openTask('t3');
  const upload = vi.spyOn(api, 'upload');
  await user.upload(input(), picture('shot.png', 'image/png', 5 * MB));
  expect(await box().findByText('Making it smaller…')).toBeTruthy();
  expect(await box().findByRole('button', { name: 'Send. Wait for the upload to finish' })).toBeTruthy();
  await user.click(box().getByRole('button', { name: 'Remove shot.png' }));
  await waitFor(() => expect(ready).toBeTruthy());
  ready({ width: 4032, height: 3024, close() {} });
  await waitFor(() => expect(drawn).toHaveLength(2));
  expect(upload).not.toHaveBeenCalled();
  expect(box().queryByRole('button', { name: /^Remove shot/ })).toBeNull();
});

test('an image that got smaller while a question had the box comes back as an upload that Remove stops', async () => {
  let ready!: (b: unknown) => void;
  decode.mockImplementation(() => new Promise((resolve) => (ready = resolve)));
  const { user, mock } = await openTask('t3');
  const abort = vi.fn();
  const upload = vi.spyOn(api, 'upload').mockReturnValue({ done: new Promise(() => {}), abort });
  await user.upload(input(), picture('shot.png', 'image/png', 5 * MB));
  expect(await box().findByText('Making it smaller…')).toBeTruthy();
  await waitFor(() => expect(ready).toBeTruthy());
  const interaction = {
    id: 'q-9',
    kind: 'question',
    title: 'Which one?',
    state: 'pending',
    time: new Date().toISOString(),
    questions: [{ text: 'Which one?', custom: true }],
  };
  act(() => mock.broadcast('interaction', { session_id: 't3', interaction }));
  await waitFor(() => expect(box().queryByText('Making it smaller…')).toBeNull());
  ready({ width: 4032, height: 3024, close() {} });
  await waitFor(() => expect(upload).toHaveBeenCalled());
  act(() => mock.broadcast('interaction', { session_id: 't3', interaction: { ...interaction, state: 'expired' } }));
  await user.click(await box().findByRole('button', { name: 'Remove shot.webp' }));
  expect(abort).toHaveBeenCalled();
});

test.each([
  ['cannot read', () => decode.mockRejectedValue(new Error('broken')), []],
  ['would lose the animation of', () => {}, APNG],
  ['finds no size for', () => (made = {}), []],
])('an image the browser %s is refused as before', async (_what, prepare, head) => {
  prepare();
  const { user } = await openTask('t3');
  await user.upload(input(), picture('shot.png', 'image/png', 5 * MB, head));
  expect((await screen.findByRole('alert')).textContent).toContain('Images can be at most 3 MiB');
});

test('a HEIC photo becomes an image where the browser reads it, and is a file where it does not', async () => {
  const { user } = await openTask('t3');
  const upload = vi.spyOn(api, 'upload');
  made['image/webp'] = undefined as never;
  await user.upload(input(), picture('IMG_1.HEIC', '', 1000));
  expect(
    await box().findByTitle('IMG_1.jpg, converted from HEIC, made smaller: 4032 × 3024 to 2000 × 1500'),
  ).toBeTruthy();
  decode.mockRejectedValue(new Error('no HEIC here'));
  await user.upload(input(), picture('IMG_2.HEIC', '', 1000));
  expect(await box().findByTitle('IMG_2.HEIC')).toBeTruthy();
  expect(upload.mock.calls.map(([, f]) => f.name)).toEqual(['IMG_1.jpg', 'IMG_2.HEIC']);
});

test.each([
  ['is empty', 0, 'The file is empty'],
  ['is over 10 MiB', 10 * MB + 1, 'Files can be at most 10 MiB'],
])('a HEIC photo the browser cannot read and that %s is refused, as any other file', async (_what, size, reason) => {
  decode.mockRejectedValue(new Error('no HEIC here'));
  const { user } = await openTask('t3');
  const upload = vi.spyOn(api, 'upload');
  await user.upload(input(), picture('IMG_1.HEIC', '', size));
  expect((await screen.findByRole('alert')).textContent).toContain(reason);
  expect(upload).not.toHaveBeenCalled();
});

test('several images go one at a time, on one canvas each that is given back; a removed one is left out', async () => {
  const ready: ((b: unknown) => void)[] = [];
  decode.mockImplementation(() => new Promise((resolve) => ready.push(resolve)));
  const { user } = await openTask('t3');
  const upload = vi.spyOn(api, 'upload');
  const shot = (n: number) => picture(`shot${n}.png`, 'image/png', 5 * MB);
  fireEvent.change(input(), { target: { files: [shot(1), shot(2), shot(3)] } });
  expect(await box().findAllByText('Making it smaller…')).toHaveLength(3);
  await waitFor(() => expect(ready).toHaveLength(1));
  await user.click(box().getByRole('button', { name: 'Remove shot2.png' }));
  const bitmap = { width: 4032, height: 3024, close: vi.fn() };
  // Nothing under the limit comes of the first: every size and format is tried.
  made = {};
  ready[0](bitmap);
  await waitFor(() => expect(ready).toHaveLength(2));
  expect(bitmap.close).toHaveBeenCalledOnce();
  expect(new Set(drawn.map((d) => d.split(' ')[0]))).toEqual(new Set(['2000x1500', '1500x1125', '1000x750']));
  expect([...canvases].map((c) => [c.width, c.height])).toEqual([[0, 0]]);
  made = { 'image/png': 1 * MB };
  ready[1](bitmap);
  await waitFor(() => expect(upload.mock.calls.map(([, f]) => f.name)).toEqual(['shot3.png']));
  expect(decode).toHaveBeenCalledTimes(2);
});

test('a new thread holds the smaller image for its first message', async () => {
  const { user } = renderApp('#new=p1');
  await screen.findByRole('textbox', { name: 'Message' });
  await user.upload(input(), picture('shot.png', 'image/png', 5 * MB));
  expect(await screen.findByTitle(/^shot\.webp, made smaller/)).toBeTruthy();
  const upload = vi.spyOn(api, 'upload');
  await user.click(await screen.findByRole('button', { name: 'Send' }));
  await waitFor(() => expect(upload.mock.calls.map(([, f]) => [f.name, f.size])).toEqual([['shot.webp', 1 * MB]]));
});
