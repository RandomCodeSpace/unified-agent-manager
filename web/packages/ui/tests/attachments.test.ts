import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS, checkUpload, fileKind, formatSize, kindOf, mediaNote, mediaRefusal } from '../src/lib/attachments.ts';

const png = (size = 1000) => ({ name: 'shot.png', type: 'image/png', size });
const pdf = (size = 1000) => ({ name: 'spec.pdf', type: 'application/pdf', size });
const txt = (size = 1000) => ({ name: 'notes.md', type: 'text/markdown', size });
const vision = { images: true, pdf: true, max_images: 2 };
const textOnly = { images: false, pdf: false };

test('kinds come from the name, then the browser type; anything else is a file for the agent', () => {
  assert.equal(fileKind({ name: 'a.png', type: 'image/png' }), 'image');
  assert.equal(fileKind({ name: 'a.PDF', type: '' }), 'pdf');
  assert.equal(fileKind({ name: 'main.go', type: '' }), 'text');
  assert.equal(fileKind({ name: 'data.json', type: 'application/json' }), 'text');
  assert.equal(fileKind({ name: 'main.ts', type: 'video/mp2t' }), 'text');
  assert.equal(fileKind({ name: 'notes.md', type: 'application/octet-stream' }), 'text');
  assert.equal(fileKind({ name: 'clip', type: 'video/mp2t' }), 'file');
  assert.equal(fileKind({ name: 'blob', type: 'application/octet-stream' }), 'text');
  assert.equal(fileKind({ name: 'logo.svg', type: 'image/svg+xml' }), 'file');
  assert.equal(fileKind({ name: 'logo.svg', type: '' }), 'file');
  assert.equal(fileKind({ name: 'photo.heic', type: 'image/heic' }), 'file');
  assert.equal(fileKind({ name: 'song.mp3', type: 'audio/mpeg' }), 'file');
  assert.equal(fileKind({ name: 'site.zip', type: 'application/zip' }), 'file');
  assert.equal(kindOf('image/webp'), 'image');
  assert.equal(kindOf('application/pdf'), 'pdf');
  assert.equal(kindOf('text/plain'), 'text');
  assert.equal(kindOf('application/octet-stream'), 'file');
});

test('the service limits are refused before an upload starts', () => {
  assert.equal(checkUpload(png(), undefined, [], 'Auto'), null);
  assert.equal(checkUpload(png(LIMITS.image + 1), undefined, [], 'Auto'), 'Images can be at most 3 MiB');
  assert.equal(checkUpload(pdf(LIMITS.pdf + 1), undefined, [], 'Auto'), 'PDF files can be at most 10 MiB');
  assert.equal(checkUpload(txt(LIMITS.file + 1), undefined, [], 'Auto'), 'Files can be at most 10 MiB');
  assert.equal(checkUpload(txt(0), undefined, [], 'Auto'), 'The file is empty');
  // Any other file is attached for the agent to read, whatever the model's gate.
  assert.equal(checkUpload({ name: 'a.svg', type: 'image/svg+xml', size: 10 }, textOnly, [], 'Kimi K3'), null);
  assert.equal(checkUpload({ name: 'a.zip', type: 'application/zip', size: 10 }, textOnly, [], 'Kimi K3'), null);
  assert.equal(
    checkUpload({ name: 'a.zip', type: 'application/zip', size: LIMITS.file + 1 }, undefined, [], 'Auto'),
    'Files can be at most 10 MiB',
  );
  assert.equal(
    checkUpload(txt(), undefined, ['text', 'text', 'text', 'text', 'text'], 'Auto'),
    'A prompt carries at most 5 attachments',
  );
});

test('the model gate refuses images and PDFs per model and counts images', () => {
  assert.equal(checkUpload(png(), textOnly, [], 'Kimi K3'), 'Kimi K3 does not accept images');
  assert.equal(checkUpload(pdf(), textOnly, [], 'Kimi K3'), 'Kimi K3 does not accept PDF files');
  assert.equal(checkUpload(txt(), textOnly, [], 'Kimi K3'), null);
  assert.equal(checkUpload(png(), vision, ['image'], 'Haiku'), null);
  assert.equal(checkUpload(png(), vision, ['image', 'image'], 'Haiku'), 'Haiku accepts at most 2 images per prompt');
  assert.equal(
    checkUpload(png(), { images: true, pdf: false, max_images: 1 }, ['image'], 'Mini'),
    'Mini accepts at most 1 image per prompt',
  );
  assert.equal(checkUpload(pdf(), { images: true, pdf: false }, [], 'Mini'), 'Mini does not accept PDF files');
  // Finished chips are checked by their stored kind alone when the model changes: no size, so a stored copy of unknown size passes.
  assert.equal(mediaRefusal('image', textOnly, 0, 'Kimi K3'), 'Kimi K3 does not accept images');
  assert.equal(mediaRefusal('pdf', textOnly, 0, 'Kimi K3'), 'Kimi K3 does not accept PDF files');
  assert.equal(mediaRefusal('image', vision, 2, 'Haiku'), 'Haiku accepts at most 2 images per prompt');
  assert.equal(mediaRefusal('file', textOnly, 0, 'Kimi K3'), null);
  assert.equal(mediaRefusal('image', undefined, 9, 'Auto'), null);
});

test('the attach control explains a narrowed gate', () => {
  assert.equal(mediaNote(undefined, 'Auto'), '');
  assert.equal(mediaNote(vision, 'Haiku'), '');
  assert.equal(mediaNote(textOnly, 'Kimi K3'), 'Kimi K3 does not accept images or PDF files');
  assert.equal(mediaNote({ images: true, pdf: false }, 'Mini'), 'Mini does not accept PDF files');
  assert.equal(mediaNote({ images: false, pdf: true }, 'Odd'), 'Odd does not accept images');
});

test('sizes read like a file manager', () => {
  assert.equal(formatSize(320), '320 B');
  assert.equal(formatSize(48_213), '47 KB');
  assert.equal(formatSize(1_300_000), '1.2 MB');
  assert.equal(formatSize(10_500_000), '10 MB');
});
