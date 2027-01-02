import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { base45, statsCodes } from '../src/lib/statsCodes.ts';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

/** What a reader does with the four codes. */
function read(codes: string[]) {
  const text = codes.map((code) => /^UAM1:\d\/4:(.*):$/.exec(code)![1]).join('');
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 3) {
    const n = [...text.slice(i, i + 3)].reduceRight((sum, digit) => sum * 45 + ALPHABET.indexOf(digit), 0);
    if (i + 2 < text.length) bytes.push(n >> 8);
    bytes.push(n & 255);
  }
  return inflateRawSync(Buffer.from(bytes)).toString();
}

test('Base45 writes the examples of RFC 9285', () => {
  const of = (text: string) => base45(new TextEncoder().encode(text));
  assert.equal(of('AB'), 'BB8');
  assert.equal(of('Hello!!'), '%69 VD92EX0');
  assert.equal(of('base-45'), 'UJCLQE7W581');
});

test('the four codes give back every line, and each fits a code that a camera still reads', async () => {
  const lines = Array.from({ length: 900 }, (_, i) => `tools.tool_${i}=${(i * 7919) % 100_003}\n`).join('');
  const codes = await statsCodes(lines);
  assert.deepEqual(
    codes.map((code) => code.slice(0, 9)),
    ['UAM1:1/4:', 'UAM1:2/4:', 'UAM1:3/4:', 'UAM1:4/4:'],
  );
  assert.equal(read(codes), lines);
  // A version 36 code (161 dots wide) holds 3,537 of these characters at the lowest correction. A photo of four of
  // these still reads; version 40 is the largest there is.
  for (const code of codes) assert.ok(code.length <= 3537, `${code.length} characters`);
});
