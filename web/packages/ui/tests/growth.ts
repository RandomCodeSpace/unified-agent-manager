import assert from 'node:assert/strict';

/** The processor time this process has used, in ms: a busy machine makes a run last longer, not work more. */
const worked = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/**
 * Holds `run` to work that grows with the length of what `make` gives, not with its square: four times the length is
 * about four times the work, and sixteen times when it grows with the square. The least of some runs counts. Under
 * 0.1 ms says nothing and counts as that.
 */
export function growsLinearly(name: string, n: number, make: (n: number) => string, run: (text: string) => void) {
  const texts = [make(n), make(4 * n)];
  const least = [Infinity, Infinity];
  const growth = () => least[1] / Math.max(least[0], 0.1);
  for (let i = 0; i < 10 && (i < 3 || growth() > 8); i++)
    texts.forEach((text, size) => {
      const start = worked();
      run(text);
      least[size] = Math.min(least[size], worked() - start);
    });
  assert.ok(growth() <= 8, `${name}: ${least[0]} ms of work, and ${least[1]} ms for four times the length`);
}
