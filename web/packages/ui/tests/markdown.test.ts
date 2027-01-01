import assert from 'node:assert/strict';
import test from 'node:test';
import { firstBlock, uamMentions } from '../src/lib/markdown.ts';
import {
  codeFile,
  localPath,
  looksLikePath,
  outsideFile,
  registerRealWorkdir,
  sameNameTails,
  tailOf,
  taskFile,
  withoutFences,
} from '../src/lib/filePaths.ts';
import { plainPaths, replyTails } from '../src/lib/plainPaths.ts';

test('the first block ends at a blank line, never inside a fence or a list', () => {
  assert.deepEqual(firstBlock('a\n\nb\n\n\nc'), ['a', 'b\n\n\nc']);
  assert.deepEqual(firstBlock('- a\n\n- b\n\nc'), ['- a\n\n- b', 'c']);
  assert.deepEqual(firstBlock('```\nx\n\ny\n```\n\nz'), ['```\nx\n\ny\n```', 'z']);
  assert.deepEqual(firstBlock('one'), ['one', '']);
});

test('a src or href is a host path unless it has a web scheme', () => {
  assert.equal(localPath('/home/dev/projects/config/sky-dodge.png'), '/home/dev/projects/config/sky-dodge.png');
  assert.equal(localPath('sky-dodge.png'), 'sky-dodge.png');
  assert.equal(localPath('./shots/a.png'), './shots/a.png');
  assert.equal(localPath('file:///home/dev/shots/a%20b.png'), '/home/dev/shots/a b.png');
  assert.equal(localPath('shots/a%20b.png'), 'shots/a b.png');
  assert.equal(localPath('/home/dev/shots/a%20b.png'), '/home/dev/shots/a b.png');
  assert.equal(localPath('a%2520b.png'), 'a%20b.png');
  assert.equal(localPath('100%.png'), '100%.png');
  for (const web of [
    'https://example.com/a.png',
    'http://h/a.png',
    'data:image/png;base64,AAAA',
    'blob:http://h/x',
    'mailto:a@b',
    'javascript:alert(1)',
    '',
    undefined,
  ]) {
    assert.equal(localPath(web), null, String(web));
  }
});

test('a link names a file of the Task folder by its path relative to it', () => {
  const dir = '/home/dev/proj';
  const file = (ref, workdir = dir) => taskFile(ref, workdir);
  assert.deepEqual(file('out/report.html'), { path: 'out/report.html', hash: '' });
  assert.deepEqual(file('./out/../shot.png'), { path: 'shot.png', hash: '' });
  assert.deepEqual(file('out/report.html#results'), { path: 'out/report.html', hash: '#results' });
  assert.deepEqual(file('notes/a%20b.md?x=1'), { path: 'notes/a b.md', hash: '' });
  assert.deepEqual(file('100%.txt'), { path: '100%.txt', hash: '' });
  assert.deepEqual(file('a%23b.md#top'), { path: 'a#b.md', hash: '#top' });
  assert.deepEqual(file('a%2520b.md'), { path: 'a%20b.md', hash: '' });
  assert.deepEqual(file('/home/dev/proj/a%20b.png'), { path: 'a b.png', hash: '' });
  assert.deepEqual(file('/home/dev/proj/out/report.html'), { path: 'out/report.html', hash: '' });
  assert.deepEqual(file('/home/dev/proj/out/r.html', '/home/dev/proj/'), { path: 'out/r.html', hash: '' });
  assert.deepEqual(file('file:///home/dev/proj/out/a%20b.html#top'), { path: 'out/a b.html', hash: '#top' });
  assert.deepEqual(file('Makefile'), { path: 'Makefile', hash: '' });
  assert.deepEqual(file('src/a.go:12'), { path: 'src/a.go', hash: '#L12' });
  assert.deepEqual(file('a.go:12:5'), { path: 'a.go', hash: '#L12' });
  assert.deepEqual(file('/home/dev/proj/a.go:7'), { path: 'a.go', hash: '#L7' });
  assert.equal(file('tel:123'), null);
  for (const outside of [
    '/home/dev/project2/x.html',
    '/home/dev/proj',
    '/etc/passwd',
    '../x.html',
    'out/../../x',
    '.',
    '#top',
    'file:///etc/passwd',
    'https://example.com/r.html',
    'mailto:a@b',
    undefined,
  ]) {
    assert.equal(file(outside), null, String(outside));
  }
  assert.equal(taskFile('/home/dev/proj/x.html', undefined), null);
  assert.deepEqual(taskFile('x.html', undefined), { path: 'x.html', hash: '' });
});

test("a link in a rendered Markdown file resolves from that file's folder", () => {
  const dir = '/home/dev/proj';
  const file = (ref) => taskFile(ref, dir, 'docs/guide');
  assert.deepEqual(file('img/a.png'), { path: 'docs/guide/img/a.png', hash: '' });
  assert.deepEqual(file('../README.md#top'), { path: 'docs/README.md', hash: '#top' });
  assert.deepEqual(file('../../Makefile'), { path: 'Makefile', hash: '' });
  assert.deepEqual(file('/home/dev/proj/src/a.ts'), { path: 'src/a.ts', hash: '' });
  for (const outside of ['../../../x.md', '#top', 'https://example.com/a.md'])
    assert.equal(file(outside), null, outside);
});

test('inline code looks like a path when it has a slash or a file extension, and is no call, glob, flag or version', () => {
  for (const path of [
    'ai-news.html',
    'out/report.html',
    'package.json',
    '.gitignore',
    'src/lib',
    '/home/dev/proj/a.ts',
    './x.md',
    'docs/README.md#install',
    'a.tar.gz',
    '100%.txt',
    'a.ts:42',
    'src/a.go:12:5',
    'out/',
    'internal/web/',
    'a'.repeat(295) + '.html',
  ]) {
    assert.equal(looksLikePath(path), true, path);
  }
  for (const other of [
    'useState',
    'Makefile',
    'foo()',
    'a.b.c()',
    '--flag',
    '-v',
    '*.ts',
    'src/**/*.ts',
    'v1.2.3',
    '1.2',
    '~/notes.md',
    '~',
    '~/x/',
    '/',
    'a//',
    'https://example.com/a.html',
    'file:///home/dev/proj/a.html',
    'mailto:a@b.co',
    'npm run build',
    'a b.md',
    'x.',
    '.x-y',
    'Map<string>',
    '$HOME/a.md',
    '{a,b}.md',
    'a[0].b',
    'a'.repeat(296) + '.html',
    '',
  ]) {
    assert.equal(looksLikePath(other), false, other);
  }
});

test('only a path with a folder and a known extension, standing alone, is certain in plain text', () => {
  const names = (text) => plainPaths(text).map((path) => path.text);
  assert.deepEqual(
    names(
      'Changed src/app.go, ./web/a.test.ts:12 and (docs/größe/x.md). See /srv/shop/b.py:3-7; then src/c.go, .github/ci.yml.',
    ),
    ['src/app.go', './web/a.test.ts:12', 'docs/größe/x.md', '/srv/shop/b.py:3-7', 'src/c.go', '.github/ci.yml'],
  );
  for (const none of [
    'app.go and origin/main or and/or',
    'https://example.org/a/b.js and example.org/a/b.js and github.com/a/b.go',
    '~/notes/a.md, $HOME/bin/x.sh, src/**/*.ts, src/*.ts',
    'the ratio 3/4.5 and v1/2.3',
    'pkg/file.go/inner, a/b.go:x, me@host/a.txt',
    'src/{a,b}/x.ts',
    '@scope/pkg/index.js',
  ])
    assert.deepEqual(names(none), [], none);
});

test('an absolute path outside the Task folder names a file only as itself', () => {
  const dir = '/home/dev/proj';
  assert.deepEqual(outsideFile('/srv/shop/a%20b.go:12', dir), { path: '/srv/shop/a b.go', hash: '#L12' });
  assert.deepEqual(outsideFile('file:///srv/shop/a.md#top', dir), { path: '/srv/shop/a.md', hash: '#top' });
  assert.deepEqual(codeFile('/srv/shop/a.go:3', dir, true), { path: '/srv/shop/a.go', hash: '#L3' });
  assert.deepEqual(codeFile('src/a.go', dir, true), { path: 'src/a.go', hash: '' });
  for (const other of [
    'src/a.go',
    '/home/dev/proj/a.go',
    '/srv/shop/',
    '/srv/../a.go',
    '/srv/./a.go',
    '//host/a.go',
    '/',
    'https://a.b/c.go',
  ])
    assert.equal(outsideFile(other, dir), null, other);
  assert.equal(outsideFile('/srv/a.go', undefined), null);
});

test('inline code names a file of the Task folder only when it is inside it', () => {
  const dir = '/home/dev/proj';
  assert.deepEqual(codeFile('ai-news.html', dir), { path: 'ai-news.html', hash: '' });
  assert.deepEqual(codeFile('./out/report.html', dir), { path: 'out/report.html', hash: '' });
  assert.deepEqual(codeFile('/home/dev/proj/out/report.html', dir), { path: 'out/report.html', hash: '' });
  assert.deepEqual(codeFile('docs/README.md#install', dir), { path: 'docs/README.md', hash: '#install' });
  assert.deepEqual(codeFile('a%20b.md', dir), { path: 'a%20b.md', hash: '' });
  assert.deepEqual(codeFile('100%.txt', dir), { path: '100%.txt', hash: '' });
  assert.deepEqual(codeFile('a#b.txt', dir), { path: 'a#b.txt', hash: '' });
  assert.deepEqual(codeFile('src/a#b.txt', dir), { path: 'src/a#b.txt', hash: '' });
  assert.deepEqual(codeFile('src/main.go:3', dir), { path: 'src/main.go', hash: '#L3' });
  assert.deepEqual(codeFile('main.go:3:1', dir), { path: 'main.go', hash: '#L3' });
  // Each way a place in a file is cited links the file at its first line; a range keeps its end.
  for (const [text, path, hash] of [
    ['src/a.go:12-20', 'src/a.go', '#L12-L20'],
    ['src/a.test.tsx:12:5:', 'src/a.test.tsx', '#L12'],
    ['src/a.go:12:', 'src/a.go', '#L12'],
    ['src/a.go:', 'src/a.go', ''],
    ['a.go#L10', 'a.go', '#L10'],
    ['src/a.go#L10-L20', 'src/a.go', '#L10-L20'],
    ['README.md#install', 'README.md', '#install'],
    ['app/[id]/page.tsx', 'app/[id]/page.tsx', ''],
    ['src/(app)/layout.tsx:4', 'src/(app)/layout.tsx', '#L4'],
    ['app/routes/$id.tsx', 'app/routes/$id.tsx', ''],
    ['src/', 'src', ''],
    ['./internal/web/', 'internal/web', ''],
  ])
    assert.deepEqual(codeFile(text, dir), { path, hash }, text);
  assert.deepEqual(taskFile('main.go:12-20', dir), { path: 'main.go', hash: '#L12-L20' });
  assert.equal(localPath('main.go:12-20'), 'main.go:12-20');
  for (const other of ['foo(a/b)', 'useState()', 'a[0]', '$id.tsx', '$HOME/bin/x.sh', 'tel:', 'a.go#L1#L2'])
    assert.equal(codeFile(other, dir), null, other);
  for (const outside of [
    '/etc/passwd',
    '/home/dev/project2/a.html',
    '../x.html',
    'out/../../x.md',
    '~/a.md',
    'useState',
    'foo()',
  ]) {
    assert.equal(codeFile(outside, dir), null, outside);
  }
  assert.equal(codeFile('/home/dev/proj/a.html', undefined), null);
});

test("an absolute path through the Task folder's real path names the same file", () => {
  assert.equal(taskFile('/real/proj/src/a.ts', '/home/dev/linked'), null);
  registerRealWorkdir('/home/dev/linked', '/real/proj');
  assert.deepEqual(taskFile('/real/proj/src/a.ts', '/home/dev/linked'), { path: 'src/a.ts', hash: '' });
  assert.deepEqual(codeFile('/real/proj/src/a.ts:4', '/home/dev/linked'), { path: 'src/a.ts', hash: '#L4' });
  assert.deepEqual(taskFile('/home/dev/linked/src/a.ts', '/home/dev/linked'), { path: 'src/a.ts', hash: '' });
  assert.equal(taskFile('/real/other/a.ts', '/home/dev/linked'), null);
});

test('files a reply names under one base name get the shortest tail that tells them apart; a name used once gets none', () => {
  const tails = sameNameTails(
    '- `review-1201/README.md` the fixture guide\n- `README.md` the root guide\n- [notes](./docs/a/x.md:4) and `src/b/x.md`, `x.md#top`\n- `inventory.py` once, `inventory.py:25` again',
  );
  assert.deepEqual(Object.fromEntries([...tails.values()].flatMap((paths) => [...paths])), {
    'review-1201/README.md': 'review-1201/README.md',
    'README.md': 'README.md',
    'docs/a/x.md': 'a/x.md',
    'src/b/x.md': 'b/x.md',
    'x.md': 'x.md',
  });
  // A resolved path finds the longest written path it ends with.
  assert.equal(tailOf(tails, 'review-1201/README.md'), 'review-1201/README.md');
  assert.equal(tailOf(tails, 'README.md'), 'README.md');
  assert.equal(tailOf(tails, 'docs/a/x.md'), 'a/x.md');
  assert.equal(tailOf(tails, 'inventory.py'), undefined);
  assert.equal(tailOf(null, 'README.md'), undefined);
});

test('a code block gives no tails, plain text does', () => {
  const block = '```sh\ncat old/a.go\n```\n\n> ~~~\n> `old/b.go`\n> ~~~\n';
  assert.equal(withoutFences(`${block}\n\`\`\`inline\`\`\` a\n\n\`\`\`\nopen/a.go`).trim(), '```inline``` a');
  assert.equal(replyTails(`${block}\n\`new/a.go\` and new/b.go`).size, 0);
  const tails = replyTails('`one/a.go` and two/a.go, not `cat three/a.go` or [four/a.go](https://a.example)');
  assert.deepEqual(
    [...(tails.get('a.go') ?? [])],
    [
      ['one/a.go', 'one/a.go'],
      ['two/a.go', 'two/a.go'],
    ],
  );
});

test('draft marks have the original spelling and UTF-16 offsets, including after Markdown syntax', () => {
  const text = '🧭 **uam** and [UAM](https://uam.test) or `UAM`.\n\n~~~\nuam\n~~~\n\nAsk UAM.';
  assert.deepEqual(uamMentions(text), [
    { index: text.indexOf('uam'), text: 'uam' },
    { index: text.lastIndexOf('UAM'), text: 'UAM' },
  ]);
  assert.deepEqual(uamMentions('~/uam UAM.md uam/dir env=uam uam:main uam-2 a@uam.dev _uam uam_send 不UAM $UAM'), []);
  assert.deepEqual(uamMentions('uam web, uam version, uam --help, and Uam'), []);
});
