// The guard against a second click on what came under the pointer (lib/pressGuard.ts). The browser has the real cases in e2e/loss.spec.ts.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { guardPresses } from '../../src/lib/pressGuard';

let stop: () => void;
let pressed: string[];
let shown: HTMLElement;

/** One button in the place, as a list has after its first row went. */
function show(name: string) {
  shown = document.createElement('button');
  shown.textContent = name;
  shown.addEventListener('click', () => pressed.push(name));
  shown.addEventListener('dblclick', () => pressed.push(`${name} twice`));
  document.body.replaceChildren(shown);
}
function at(type: string, time: number, x = 100, pointerType = 'mouse') {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 100, detail: 1 });
  Object.defineProperties(e, { timeStamp: { value: time }, pointerType: { value: pointerType } });
  shown.dispatchEvent(e);
}

beforeEach(() => {
  pressed = [];
  vi.spyOn(document, 'elementFromPoint').mockImplementation(() => shown);
  stop = guardPresses();
  show('one');
  at('click', 1000);
  show('two');
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

test('a control that comes under a mouse at rest takes no click until it stood there for a moment', () => {
  at('mouseover', 1500);
  at('click', 2100);
  expect(pressed).toEqual(['one']);
  at('click', 2201);
  expect(pressed).toEqual(['one', 'two']);
});

test('a double click whose second click did nothing does nothing itself', () => {
  at('mouseover', 1050);
  at('click', 1200);
  at('dblclick', 1200);
  expect(pressed).toEqual(['one']);
  at('click', 2000);
  at('click', 2150);
  at('dblclick', 2150);
  expect(pressed).toEqual(['one', 'two', 'two', 'two twice']);
});

test('a click on a slow page comes before the word that a control is under the pointer, and presses nothing', () => {
  at('click', 1900);
  expect(pressed).toEqual(['one']);
  at('click', 2601);
  expect(pressed).toEqual(['one', 'two']);
});

test('a mouse that moved to it, or a key between the clicks, makes the click a new one', () => {
  at('mouseover', 1050, 106);
  at('click', 1100, 106);
  expect(pressed).toEqual(['one', 'two']);
  show('three');
  at('mouseover', 1150, 106);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
  at('click', 1200, 106);
  expect(pressed).toEqual(['one', 'two', 'three']);
});

test('a finger: a second tap at once does nothing, a later one on the same place counts at the first try', () => {
  stop();
  stop = guardPresses();
  pressed = [];
  show('one');
  at('click', 1000, 100, 'touch');
  show('two');
  at('mouseover', 1300, 110, 'touch');
  at('click', 1300, 110, 'touch');
  expect(pressed).toEqual(['one']);
  at('mouseover', 5000, 110, 'touch');
  at('click', 5000, 110, 'touch');
  expect(pressed).toEqual(['one', 'two']);
});

test('the buttons of a request count from when it came, not from when they take the pointer', () => {
  const request = document.createElement('form');
  request.dataset.arrivedAt = '1400';
  shown.replaceWith(request);
  request.append(shown);
  // They took no pointer until now, so the browser tells of them only here.
  at('mouseover', 2050);
  at('click', 2090);
  expect(pressed).toEqual(['one']);
  at('click', 2101);
  expect(pressed).toEqual(['one', 'two']);
});
