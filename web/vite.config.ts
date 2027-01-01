import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig, transformWithOxc, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nodaicStyles, readAhead } from '@nodaic/ui/vite';

export default defineConfig({
  base: '/',
  publicDir: 'packages/ui/public',
  plugins: [nodaicStyles(), react(), tailwindcss(), classicScripts(), numericValueURL(), mockAttachmentRoute()],
  build: {
    outDir: '../internal/web/dist',
    emptyOutDir: true,
    // precompress.ts writes the actual .gz and .br files; skip Vite's extra gzip pass.
    reportCompressedSize: false,
    // Never inline assets as data: URIs; the server's CSP allows fonts from 'self' only.
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Vite preloads these with the entry. Match only startup dependencies so
          // chart and highlighting code keeps its existing on-demand loading.
          // React comes first so recursive dependency capture keeps one runtime.
          groups: [
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              tags: ['$initial'],
            },
            { name: 'vendor-ui', test: /[\\/]node_modules[\\/]@(?:base-ui|floating-ui)[\\/]/, tags: ['$initial'] },
            // The rest of the first load in one file: apart, some thirty small ones compress worse. The entry stays
            // on its own: it awaits the mock, which imports from this file.
            { name: 'home', test: /[\\/](?:packages[\\/]ui|node_modules)[\\/]/, tags: ['$initial'] },
            // The demo with all that it uses, or its start waits for the files below.
            { name: 'mock', test: /[\\/]ui[\\/]src[\\/]mock[\\/]/ },
            // What Home reads ahead when it is idle.
            ...readAhead(['packages/ui/src/components/Usage.tsx', 'packages/ui/src/components/behindHome.ts']),
            // On demand: what each chart needs in one file. The chart types and the parts that only some charts have stay apart.
            {
              name: 'echarts',
              test: /[\\/]node_modules[\\/](?:tslib|zrender|echarts(?![\\/]lib[\\/](?:chart|data[\\/]helper[\\/]transform|(?:component|coord)[\\/](?:calendar|dataset|dataZoom|legend|marker|matrix|parallel|polar|radar|single|singleAxis|title|transform|visualMap))[\\/.]))[\\/]/,
            },
          ],
        },
      },
    },
  },
});

// Some browsers block /stat.js as analytics. This is Nodaic's numeric
// display. Give only its public URL a different name so the normal
// transforms still see the real file and load the component's styles.
function numericValueURL(): Plugin {
  const component = '/@nodaic/ui/dist/components/';
  const original = component + 'stat.js';
  const display = component + 'numeric-value.js';
  return {
    name: 'uam-numeric-value-url',
    apply: 'serve',
    transform: {
      order: 'post',
      handler(code, id) {
        if (id.split('?', 1)[0].endsWith('/@nodaic/ui/dist/index.js')) return code.replaceAll(original, display);
      },
    },
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url?.startsWith('/node_modules/') && req.url.split('?', 1)[0].endsWith(display)) {
          req.url = req.url.replace(display, original);
        }
        next();
      });
    },
  };
}

// Theme must run before first paint. The service worker needs a stable URL at the site root.
// Compile both as standalone scripts, without the module runtime or a dependency on the app.
function classicScripts(): Plugin {
  let building = false;
  const scripts = new Map([
    ['/theme.js', 'packages/ui/src/theme.ts'],
    ['/sw.js', 'packages/ui/worker/sw.ts'],
  ]);
  async function compile(path: string) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    return (await transformWithOxc(source, path, { target: 'es2022' })).code;
  }
  return {
    name: 'uam-classic-scripts',
    configResolved(config) {
      building = config.command === 'build';
    },
    async buildStart() {
      if (!building) return;
      for (const [url, path] of scripts) {
        this.addWatchFile(fileURLToPath(new URL(path, import.meta.url)));
        const source = await compile(path);
        if (url === '/sw.js') this.emitFile({ type: 'asset', fileName: 'sw.js', source });
        else this.emitFile({ type: 'asset', name: 'theme.js', source });
      }
    },
    transformIndexHtml(_html, { bundle }) {
      const theme = bundle && Object.values(bundle).find((f) => f.type === 'asset' && f.names.includes('theme.js'));
      if (bundle && !theme) throw new Error('Missing pre-paint theme script');
      return [{ tag: 'script', attrs: { src: '/' + (theme?.fileName ?? 'theme.js') } }];
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = scripts.get((req.url ?? '').split('?')[0]);
        if (!path) return next();
        try {
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          res.end(await compile(path));
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

/**
 * Dev only: the in-browser mock (`?mock`) fakes `fetch`, but `<img src>` and links load the
 * attachment serve route natively, so the dev server answers it with a generated file. The
 * id decides the kind: `txt` and `pdf` in the id serve text and a one-page PDF, anything
 * else a small PNG whose colours follow the id.
 */
function mockAttachmentRoute(): Plugin {
  return {
    name: 'uam-mock-attachments',
    apply: 'serve',
    configureServer(server) {
      // With make dev the service must handle attachments, including its access checks.
      if (server.config.server.proxy?.['/api']) return;
      server.middlewares.use((rawReq, rawRes, next) => {
        const req = rawReq as unknown as { url?: string; method?: string };
        const res = rawRes as unknown as {
          statusCode: number;
          setHeader(name: string, value: string): void;
          end(body?: string | Uint8Array): void;
        };
        const m = /^\/api\/sessions\/[^/]+\/attachments\/([^/?]+)/.exec(req.url ?? '');
        if (!m || req.method !== 'GET') return next();
        const id = decodeURIComponent(m[1]);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        if (id.includes('txt')) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('shell     zsh 5.9\nterminal  dumb · ASCII glyphs\n');
          return;
        }
        if (id.includes('pdf')) {
          res.setHeader('Content-Type', 'application/pdf');
          res.end(
            '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
          );
          return;
        }
        res.setHeader('Content-Type', 'image/png');
        res.end(png([...id].reduce((h, c) => h + c.charCodeAt(0), 0)));
      });
    },
  };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function u32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A zlib stream of stored (uncompressed) deflate blocks: valid for any PNG decoder, no zlib needed. */
function zlibStored(data: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  for (let at = 0; at < data.length || at === 0; at += 65535) {
    const slice = data.subarray(at, Math.min(at + 65535, data.length));
    const last = at + 65535 >= data.length ? 1 : 0;
    blocks.push(
      new Uint8Array([
        last,
        slice.length & 0xff,
        slice.length >>> 8,
        ~slice.length & 0xff,
        (~slice.length >>> 8) & 0xff,
      ]),
      slice,
    );
    if (data.length === 0) break;
  }
  blocks.push(u32(adler32(data)));
  return concat(blocks);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat([new TextEncoder().encode(type), data]);
  return concat([u32(data.length), body, u32(crc32(body))]);
}

/** A 320×200 RGB PNG: a soft gradient with a diagonal band, tinted by `seed`. */
function png(seed: number, w = 320, h = 200): Uint8Array {
  const stride = w * 3 + 1;
  const raw = new Uint8Array(stride * h);
  const tint = seed % 3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * stride + 1 + x * 3;
      const t = x / w;
      const u = y / h;
      const band = Math.abs(x - y * 1.1 - w * 0.3) < 22 ? 0.55 : 1;
      let r: number, g: number, b: number;
      if (tint === 0) {
        r = 205 - 50 * t;
        g = 195 - 20 * u;
        b = 170 + 50 * t;
      } else if (tint === 1) {
        r = 170 + 40 * u;
        g = 185 - 40 * t;
        b = 160 + 30 * t;
      } else {
        r = 190 - 30 * u;
        g = 200 - 60 * t;
        b = 175 + 40 * u;
      }
      raw[i] = Math.round(r * band);
      raw[i + 1] = Math.round(g * band);
      raw[i + 2] = Math.round(b * band);
    }
  }
  const ihdr = concat([u32(w), u32(h), new Uint8Array([8, 2, 0, 0, 0])]);
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array()),
  ]);
}
