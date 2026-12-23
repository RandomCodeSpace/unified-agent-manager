// An image over the upload limit is made smaller in the browser; text in a long page stays readable.
import type { Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { attach, uploadsDone, useVisionMock } from './composer-helpers';
import { expect, startThread, test, threadState } from './harness';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Buffer) => (b.reduce((c, x) => crcTable[(c ^ x) & 0xff] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [len, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  len.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};
/** A PNG of `width` by `height` pixels of noise, which no PNG gets under the limit. */
function noise(width: number, height: number): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const line = 1 + width * 3;
  const rows = randomBytes(height * line);
  // The first byte of a row is its filter: none.
  for (let y = 0; y < height; y++) rows[y * line] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The stored copy of the thread's only upload, as the browser reads it. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('task');
    const draft = JSON.parse(localStorage.getItem(`uam.draft.${id}`)!) as { attachments: { id: string }[] };
    const res = await fetch(`/api/sessions/${id}/attachments/${draft.attachments.at(-1)!.id}`);
    const blob = await res.blob();
    const image = await createImageBitmap(blob);
    return { width: image.width, height: image.height, size: blob.size, type: blob.type };
  });

test('a photo goes with 2000 px on its long side, a long screenshot keeps its width readable, one that fits is not touched', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await useVisionMock(uam);
  try {
    model.reply('look at these', 'Ready.');
    await startThread(page, project, 'look at these');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const chip = (name: string) => page.locator('form').getByTitle(new RegExp(`^${name}`));
    const send = async (name: string, width: number, height: number) => {
      await attach(page, [{ name: `${name}.png`, mimeType: 'image/png', buffer: noise(width, height) }]);
      await expect(chip(name)).toBeVisible();
      await uploadsDone(page);
      await expect.poll(() => stored(page).catch(() => null)).not.toBeNull();
    };
    await send('photo', 2400, 1800);
    await expect(chip('photo')).toHaveAttribute('title', /^photo\.webp, made smaller: 2400 × 1800 to 2000 × 1500$/);
    const photo = await stored(page);
    expect(photo).toMatchObject({ width: 2000, height: 1500, type: 'image/webp' });
    expect(photo.size).toBeLessThanOrEqual(3 * 1024 * 1024);

    await send('page', 900, 5000);
    await expect(chip('page')).toHaveAttribute('title', /made smaller/);
    await expect.poll(async () => (await stored(page)).height).toBeGreaterThan(4000);
    expect((await stored(page)).width).toBeGreaterThan(750);

    // 900 KB in 3000 px: it fits, so it goes as it is.
    await send('fits', 3000, 100);
    await expect.poll(async () => (await stored(page)).width).toBe(3000);
    await expect(chip('fits')).toHaveAttribute('title', 'fits.png');
  } finally {
    await restore();
  }
});
