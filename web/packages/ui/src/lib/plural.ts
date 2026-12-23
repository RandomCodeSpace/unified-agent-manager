import { formatCount } from './cost.ts';

/** A count with its noun, in the one number format: "1 file", "2 files", "1,234 files"; `many` for a plural that is not `one` with an s. */
export const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;
