// Upload rules mirrored from the service (docs/reference/web-design-notes.md, "Browser attachments"), so the obvious
// refusals are immediate. The server sniffs the bytes and decides; these use the name and
// the browser's type only. No DOM, so the unit tests run in node.

import type { Media } from '../api';
import { CODE_EXTENSIONS } from './preview.ts';

export const LIMITS = {
  /** Uploads one prompt may carry. */
  count: 5,
  image: 3 * 1024 * 1024,
  pdf: 10 * 1024 * 1024,
  /** Text and every other file: the upload route's cap. */
  file: 10 * 1024 * 1024,
  /** A paste larger than this becomes a text attachment; the service hands text this large to the agent as a path. */
  pasteFile: 8 * 1024,
} as const;

/** `file` is anything that is not an image, a PDF or text: the agent gets its path and reads it with its tools. */
export type Kind = 'image' | 'pdf' | 'text' | 'file';

export interface FileLike {
  name: string;
  type: string;
  size: number;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_APP_TYPES =
  /^application\/(json|xml|javascript|ecmascript|x-sh|x-shellscript|x-yaml|yaml|toml|x-httpd-php|sql|x-python|x-perl|x-ruby|x-tex|typescript|x-typescript)$/;
/** Extensions (lower case) of files stored as text. */
const TEXT_EXT = new Set([
  ...CODE_EXTENSIONS,
  'txt',
  'md',
  'markdown',
  'rst',
  'adoc',
  'csv',
  'tsv',
  'log',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'xml',
  'dockerfile',
  'makefile',
  'mod',
  'sum',
  'lock',
  'diff',
  'patch',
]);

/** The extension after the last dot, or '' without one (`.txt` has `txt`). */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1);
}

/**
 * The kind UAM would store this file as; `file` covers SVG, audio, video, archives and
 * other images. The name decides first; the browser's type counts only when the extension
 * says nothing, since browsers report `.ts` as `video/mp2t` and the server sniffs the
 * bytes anyway.
 */
export function fileKind(f: Pick<FileLike, 'name' | 'type'>): Kind {
  const type = f.type.toLowerCase();
  const name = f.name.toLowerCase();
  if (type === 'image/svg+xml' || name.endsWith('.svg') || name.endsWith('.svgz')) return 'file';
  if (name.endsWith('.pdf')) return 'pdf';
  if (TEXT_EXT.has(extensionOf(name))) return 'text';
  if (IMAGE_TYPES.has(type)) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('text/') || TEXT_APP_TYPES.test(type)) return 'text';
  // No type, or one the OS made up: let the server sniff it.
  if (!type || type === 'application/octet-stream') return 'text';
  return 'file';
}

/** The kind of a stored upload, from the MIME type the server reported. */
export function kindOf(mime: string): Kind {
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'application/octet-stream') return 'file';
  return 'text';
}

/**
 * Why `file` cannot be attached now, or null. `existing` is the kinds already attached,
 * `media` the current model's gate (absent means the model reports nothing and takes all).
 */
export function checkUpload(
  file: FileLike,
  media: Media | undefined,
  existing: readonly Kind[],
  modelName: string,
): string | null {
  if (existing.length >= LIMITS.count) return `A prompt carries at most ${LIMITS.count} attachments`;
  if (file.size === 0) return 'The file is empty';
  const kind = fileKind(file);
  const refusal = mediaRefusal(kind, media, existing.filter((k) => k === 'image').length, modelName);
  if (refusal) return refusal;
  if (kind === 'image' && file.size > LIMITS.image) return 'Images can be at most 3 MiB';
  if (kind === 'pdf' && file.size > LIMITS.pdf) return 'PDF files can be at most 10 MiB';
  if (file.size > LIMITS.file) return 'Files can be at most 10 MiB';
  return null;
}

/**
 * Why the model refuses one more attachment of `kind` beside `images` images, or null. Also
 * re-checks finished chips when the model changes; their sizes were checked at the upload.
 */
export function mediaRefusal(kind: Kind, media: Media | undefined, images: number, modelName: string): string | null {
  if (kind === 'image') {
    if (media && !media.images) return `${modelName} does not accept images`;
    const max = media?.max_images ?? 0;
    if (max > 0 && images + 1 > max)
      return `${modelName} accepts at most ${max} image${max === 1 ? '' : 's'} per prompt`;
  }
  if (kind === 'pdf' && media && !media.pdf) return `${modelName} does not accept PDF files`;
  return null;
}

/** What the attach control adds to its name when the model refuses a kind; empty when it takes everything. */
export function mediaNote(media: Media | undefined, modelName: string): string {
  if (!media || (media.images && media.pdf)) return '';
  if (!media.images && !media.pdf) return `${modelName} does not accept images or PDF files`;
  if (!media.images) return `${modelName} does not accept images`;
  return `${modelName} does not accept PDF files`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
