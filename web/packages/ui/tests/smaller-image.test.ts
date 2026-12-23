import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS } from '../src/lib/attachments.ts';
import { animated, encodings, fitSize, imageWork } from '../src/lib/smallerImage.ts';

test('only an image over the limit is made smaller; HEIC is converted at any size', () => {
  const over = LIMITS.image + 1;
  for (const type of ['image/png', 'image/jpeg', 'image/webp'])
    assert.equal(imageWork({ name: 'a', type, size: over }), 'shrink', type);
  // One that fits goes as it is, however large its sides are.
  assert.equal(imageWork({ name: 'screen.png', type: 'image/png', size: LIMITS.image }), null);
  assert.equal(imageWork({ name: 'a.gif', type: 'image/gif', size: over }), null);
  assert.equal(imageWork({ name: 'a.zip', type: 'application/zip', size: over }), null);
  assert.equal(imageWork({ name: 'IMG_1.HEIC', type: '', size: 10 }), 'convert');
  assert.equal(imageWork({ name: 'photo', type: 'image/heif', size: 10 }), 'convert');
});

test('the longest side is at most 2000px; a long page and a wide screen keep readable text', () => {
  assert.deepEqual(fitSize(4032, 3024), { width: 2000, height: 1500 });
  assert.deepEqual(fitSize(1512, 2016), { width: 1500, height: 2000 });
  assert.deepEqual(fitSize(1800, 1200), { width: 1800, height: 1200 });
  // 2000px high it would be 200px wide.
  const page = fitSize(1200, 12_000);
  assert.ok(page.width > 600 && page.height <= 8000, JSON.stringify(page));
  const wide = fitSize(5120, 1440);
  assert.ok(wide.height > 1000, JSON.stringify(wide));
  const scroll = fitSize(1000, 60_000);
  assert.ok(scroll.height <= 8000 && scroll.width >= 1, JSON.stringify(scroll));
});

test('its own format comes first, those that keep transparency before JPEG, and only formats the place takes', () => {
  assert.deepEqual(
    encodings('image/png').map(([type]) => type),
    ['image/png', 'image/webp', 'image/webp', 'image/jpeg', 'image/jpeg'],
  );
  assert.equal(encodings('image/jpeg')[0][0], 'image/jpeg');
  assert.equal(encodings('image/heic')[0][0], 'image/webp');
  assert.deepEqual(
    encodings('image/png', ['image/jpeg']).map(([type]) => type),
    ['image/jpeg', 'image/jpeg'],
  );
});

const bytes = (...parts: (string | number[])[]) =>
  new Blob(parts.map((p) => (typeof p === 'string' ? p : new Uint8Array(p))));
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const chunk = (type: string, length = 0) => [
  ...u32(length),
  ...new TextEncoder().encode(type),
  ...Array<number>(length + 4).fill(0),
];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const webp = (first: string, flags: number) => bytes('RIFF', u32(0), 'WEBP', first, u32(0), [flags], 'ANIM');

test('an animation is found by the marks of its format, and by nothing else', async () => {
  const cases: [string, Blob, boolean][] = [
    ['PNG', bytes(PNG, chunk('IHDR', 13), chunk('IDAT', 20), chunk('IEND')), false],
    ['APNG', bytes(PNG, chunk('IHDR', 13), chunk('acTL', 8), chunk('IDAT', 20)), true],
    ['APNG after a large colour profile', bytes(PNG, chunk('IHDR', 13), chunk('iCCP', 9000), chunk('acTL', 8)), true],
    ['PNG with the letters in a text', bytes(PNG, chunk('IHDR', 13), u32(4), 'tEXtacTL', u32(0), chunk('IDAT')), false],
    ['PNG that is cut off', bytes(PNG, chunk('IHDR', 13)), false],
    ['WebP with the animation flag', webp('VP8X', 0x12), true],
    ['WebP with other flags', webp('VP8X', 0x10), false],
    ['WebP without a header for flags', webp('VP8L', 0x2f), false],
    ['JPEG with the letters in it', bytes([0xff, 0xd8, 0xff, 0xe1], 'Exif acTL ANIM'), false],
    ['HEIC', bytes(u32(24), 'ftypheic', u32(0), 'acTL'), false],
    ['nothing', bytes(), false],
  ];
  for (const [name, file, want] of cases) assert.equal(await animated(file), want, name);
});
