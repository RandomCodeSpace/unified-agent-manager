// After `vite build`: a brotli (.br) and a gzip (.gz) copy beside each text file of the built
// app, at the highest levels, which the service sends as they are to browsers that accept
// them (Server.precompressed in internal/web/server.go). Static files only: API responses and
// event streams keep the service's own response compression.
//
// Both encoders are deterministic, so a copy is kept under node_modules/.cache by the hash of
// the file's bytes and reused by the next build: a rebuild compresses only the files that
// changed. The largest bundles (the layout worker, the chart library) rarely do, and they are
// most of the time at brotli's highest level. The largest files start first so none is left
// running alone at the end.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const TEXT = new Set(['.css', '.html', '.js', '.svg', '.webmanifest']);
// Part of every cache key: changing how a copy is made must miss the old copies.
const RECIPE = `br${constants.BROTLI_MAX_QUALITY}-gz${constants.Z_BEST_COMPRESSION}-os3`;
const CACHE = fileURLToPath(new URL('../node_modules/.cache/precompress/', import.meta.url));
const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/precompress.mjs DIST_DIR');
const [toBrotli, toGzip] = [promisify(brotliCompress), promisify(gzip)];

async function compress(data) {
  const [br, gz] = await Promise.all([
    toBrotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
    toGzip(data, { level: constants.Z_BEST_COMPRESSION }),
  ]);
  // The header's OS byte follows the build machine; pinned to Unix (3), every platform
  // builds the same file, which release trees check (make check-web).
  gz[9] = 3;
  return { br, gz };
}

async function cached(key, data) {
  const [brPath, gzPath] = [join(CACHE, `${key}.br`), join(CACHE, `${key}.gz`)];
  try {
    return { br: await readFile(brPath), gz: await readFile(gzPath) };
  } catch {
    const copies = await compress(data);
    // A cache that cannot be written only costs the next build its reuse.
    await Promise.all([writeFile(brPath, copies.br), writeFile(gzPath, copies.gz)]).catch(() => {});
    return copies;
  }
}

async function precompress(file, data, key) {
  const { br, gz } = await cached(key, data);
  // A copy no smaller than the file saves nothing; the service then sends the file.
  if (br.length < data.length) await writeFile(`${file}.br`, br);
  if (gz.length < data.length) await writeFile(`${file}.gz`, gz);
}

await mkdir(CACHE, { recursive: true });
const entries = await readdir(dir, { recursive: true, withFileTypes: true });
const files = await Promise.all(
  entries
    .filter((e) => e.isFile() && TEXT.has(extname(e.name)))
    .map(async (e) => {
      const file = join(e.parentPath, e.name);
      const data = await readFile(file);
      return { file, data, key: createHash('sha256').update(RECIPE).update(data).digest('hex') };
    }),
);
files.sort((a, b) => b.data.length - a.data.length);
await Promise.all(files.map(({ file, data, key }) => precompress(file, data, key)));

// Keep only this build's copies, so the cache holds one build's worth.
const used = new Set(files.flatMap(({ key }) => [`${key}.br`, `${key}.gz`]));
await Promise.all((await readdir(CACHE)).filter((name) => !used.has(name)).map((name) => rm(join(CACHE, name), { force: true })));
