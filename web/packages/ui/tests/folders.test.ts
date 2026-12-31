import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanPath, isWholePath, listingError, parentOf } from '../src/lib/folders.ts';

test('a typed path is cleaned to the form the server accepts', () => {
  assert.equal(cleanPath(' /home/dev/ '), '/home/dev');
  assert.equal(cleanPath('//home//dev///'), '/home/dev');
  assert.equal(cleanPath('/home/dev/./projects/../x'), '/home/dev/x');
  assert.equal(cleanPath('/../..'), '/');
  assert.equal(cleanPath('/'), '/');
  assert.equal(cleanPath(''), '');
  assert.equal(cleanPath('  relative/path '), 'relative/path');
});

test('a text that starts at the root, the home folder or a drive is a path of its own', () => {
  for (const path of ['/', '/home/dev', '~/notes', 'C:\\work', 'c:/work']) assert.equal(isWholePath(path), true, path);
  for (const name of ['', 'notes', 'relative/path', '..', 'c:']) assert.equal(isWholePath(name), false, name);
});

test('the parent of a path stops at the root', () => {
  assert.equal(parentOf('/home/dev'), '/home');
  assert.equal(parentOf('/home'), '/');
  assert.equal(parentOf('/'), undefined);
  assert.equal(parentOf(''), undefined);
});

test('listing errors are plain words for the known statuses', () => {
  assert.equal(listingError(403, 'permission denied'), "You don't have access to this folder");
  assert.equal(listingError(404, 'path does not exist'), 'This folder does not exist');
  assert.equal(listingError(400, 'path is not a directory'), 'This is not a folder');
  assert.equal(listingError(0, 'Could not reach the server'), 'Could not reach the server');
});
