// Makes an image that is over the upload limit smaller in the browser, and turns a HEIC photo the browser can read
// into a JPEG. What to do and at what size is decided by the pure functions, which the unit tests run in node.
import { LIMITS, type FileLike } from './attachments.ts';

/** The longest side of an image that was made smaller: more is no gain for a model. */
const LONGEST = 2000;
/** A shape longer than this is a long page or a wide screen: 2000px on its long side would make its text unreadable. */
const LONG_SHAPE = 2.2;
/** Such an image keeps as many pixels as a square one gets, with no side a model refuses. */
const LONG_PIXELS = LONGEST * LONGEST;
const MODEL_SIDE = 8000;

const SHRINKS = ['image/png', 'image/jpeg', 'image/webp'];
const HEIC = /\.(?:heic|heif)$/i;

/** What an image needs before it can go: `shrink` (over the limit), `convert` (HEIC, which no model reads), or nothing. */
export function imageWork(f: FileLike): 'shrink' | 'convert' | null {
  if (/^image\/hei[cf]/i.test(f.type) || HEIC.test(f.name)) return 'convert';
  return SHRINKS.includes(f.type.toLowerCase()) && f.size > LIMITS.image ? 'shrink' : null;
}

/** The size a `width` by `height` image is drawn at: never larger, and small text in a long page stays readable. */
export function fitSize(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  let scale = LONGEST / longest;
  if (longest / Math.min(width, height) > LONG_SHAPE)
    scale = Math.max(scale, Math.min(Math.sqrt(LONG_PIXELS / (width * height)), MODEL_SIDE / longest));
  scale = Math.min(1, scale);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The formats to try, best first: its own, which keeps text sharp, then WebP, then JPEG, which has no transparency and
 * is what a browser that writes no WebP is left with.
 */
export function encodings(type: string, allowed?: readonly string[]): [type: string, quality?: number][] {
  const own: [string, number?] = type === 'image/png' ? [type] : [type, 0.92];
  const tries: [string, number?][] = [
    ...(SHRINKS.includes(type) ? [own] : []),
    ['image/webp', 0.9],
    ['image/webp', 0.75],
    ['image/jpeg', 0.9],
    ['image/jpeg', 0.75],
  ];
  return allowed ? tries.filter(([t]) => allowed.includes(t)) : tries;
}

const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/**
 * An animation is more than its first picture, which is all a canvas keeps. A WebP says so in a flag of its header, a
 * PNG with a chunk before its data; no JPEG or HEIC photo is one.
 */
export async function animated(file: Blob): Promise<boolean> {
  const read = async (at: number, length: number) => new Uint8Array(await file.slice(at, at + length).arrayBuffer());
  const word = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));
  const head = await read(0, 21);
  if (word(head, 0) === 'RIFF' && word(head, 8) === 'WEBP') return word(head, 12) === 'VP8X' && (head[20] & 2) !== 0;
  if (word(head, 0) !== '\x89PNG') return false;
  // Each chunk: its length, its name, its data and a checksum.
  for (let at = 8; ;) {
    const chunk = await read(at, 8);
    const name = word(chunk, 4);
    if (name === 'acTL') return true;
    if (name === 'IDAT' || chunk.length < 8) return false;
    at += 12 + new DataView(chunk.buffer).getUint32(0);
  }
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  // A browser that cannot write a format gives a PNG in its place.
  new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b?.type === type ? b : null), type, quality));

/** The image being worked on. Each is a whole decoded picture, too much for a phone's memory several times: they take turns. */
let turn: Promise<unknown> = Promise.resolve();

/**
 * `file` as an image under the limit, in one of the `allowed` types, and what was done to it in words; null when the
 * browser cannot read it, nothing under the limit came of it, or it was given up (`signal`) before its turn.
 */
export function smallerImage(file: File, allowed?: readonly string[], signal?: AbortSignal) {
  const made = turn.then(() => (signal?.aborted ? null : shrink(file, allowed)));
  turn = made;
  return made;
}

async function shrink(file: File, allowed?: readonly string[]): Promise<{ file: File; note: string } | null> {
  const canvas = document.createElement('canvas');
  let bitmap: ImageBitmap | undefined;
  try {
    if (await animated(file)) return null;
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    const fit = fitSize(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    for (const step of [1, 0.75, 0.5]) {
      // A new size empties the canvas.
      canvas.width = Math.max(1, Math.round(fit.width * step));
      canvas.height = Math.max(1, Math.round(fit.height * step));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const [type, quality] of encodings(file.type, allowed)) {
        if (type === 'image/jpeg') {
          // It has no transparency: what was see-through is white, not black.
          ctx.globalCompositeOperation = 'destination-over';
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        const blob = await encode(canvas, type, quality);
        if (!blob || blob.size > LIMITS.image) continue;
        const name = type === file.type ? file.name : `${file.name.replace(/\.[^.]*$/, '')}.${EXTENSION[type]}`;
        const done = [
          imageWork(file) === 'convert' && 'converted from HEIC',
          canvas.width < width && `made smaller: ${width} × ${height} to ${canvas.width} × ${canvas.height}`,
        ].filter(Boolean);
        return {
          file: new File([blob], name, { type }),
          note: done.join(', ') || 'made smaller: saved with less data',
        };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
    // Its memory goes back now, not when the page next collects what it no longer uses.
    canvas.width = canvas.height = 0;
  }
}
