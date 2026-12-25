import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gitLabCandidates,
  gitLabCommitUrl,
  isGitLabUrl,
  gitLabCompareUrl,
  gitLabMarkdown,
  gitLabProjectUrl,
  gitLabTreeUrl,
  gitLabUrl,
  gitLabWebHost,
  gitLabWords,
  needsBody,
  parseGitLabUrl,
  parseRefKey,
  refKey,
  remarkGitLabRefs,
  turnGitLabRefs,
} from '../src/lib/gitlabRefs.ts';

const origin = { host: 'gitlab.com', path: 'aksops/demo' };
const P = 'https://gitlab.com/aksops/demo/-';
const at = (s) => `2026-10-12T10:00:${String(s).padStart(2, '0')}Z`;
let n = 0;
const bash = (command, output, extra = {}) => ({
  id: `c${++n}`,
  kind: 'tool',
  time: at(n),
  tool: { name: 'bash', status: 'completed', input: JSON.stringify({ command }), output, ...extra },
});
const reply = (text, extra = {}) => ({ id: `r${++n}`, kind: 'assistant', time: at(n), text, ...extra });
const keys = (items, own) => turnGitLabRefs(items, origin, own).map(refKey);

test('links on the GitLab of the Thread project are items, and one of another project has its name', () => {
  assert.deepEqual(parseGitLabUrl(`${P}/merge_requests/2`, origin), { kind: 'mr', id: 2 });
  assert.deepEqual(parseGitLabUrl(`${P}/issues/14#note_1`, origin), { kind: 'issue', id: 14 });
  assert.deepEqual(parseGitLabUrl(`${P}/work_items/22`, origin), { kind: 'issue', id: 22 });
  assert.deepEqual(parseGitLabUrl(`${P}/pipelines/2936820380/`, origin), { kind: 'pipeline', id: 2936820380 });
  // A malformed escape in the path is read as written, never thrown.
  assert.equal(parseGitLabUrl(`${P}/wikis/50%off`, origin), null);
  assert.deepEqual(parseGitLabUrl(`${P}/jobs/7?x=1`, origin), { kind: 'job', id: 7 });
  assert.deepEqual(parseGitLabUrl('https://GitLab.com/groups/aksops/-/epics/3', origin), { kind: 'epic', id: 3 });
  assert.equal(parseGitLabUrl('https://gitlab.com/groups/other/-/epics/3', origin), null);
  const other = { kind: 'mr', id: 2, project: 'aksops/other' } as const;
  assert.deepEqual(parseGitLabUrl('https://gitlab.com/aksops/other/-/merge_requests/2', origin), other);
  assert.equal(gitLabUrl(other, origin), 'https://gitlab.com/aksops/other/-/merge_requests/2');
  assert.notEqual(refKey(other), refKey({ kind: 'mr', id: 2 }));
  assert.equal(parseGitLabUrl('https://gitlab.com/groups/aksops/-/issues/2', origin), null);
  assert.equal(parseGitLabUrl('https://example.com/aksops/demo/-/merge_requests/2', origin), null);
  assert.equal(parseGitLabUrl(`${P}/merge_requests/new?merge_request[source_branch]=x`, origin), null);
  assert.equal(parseGitLabUrl(`${P}/merge_requests/2/diffs`, origin), null);
  const nested = { host: 'gitlab.com', path: 'a/b/c' };
  assert.deepEqual(parseGitLabUrl('https://gitlab.com/groups/a/-/epics/5', nested), {
    kind: 'epic',
    id: 5,
    group: 'a',
  });
  assert.deepEqual(parseRefKey('epic:5:a'), { kind: 'epic', id: 5, group: 'a' });
  assert.equal(parseRefKey('mr:2:a'), undefined);
});

test('a turn lists what its glab calls name and print, the push link, and its reply links, once each', () => {
  const items = [
    { id: 'u', kind: 'user', time: at(0), text: `check ${P}/issues/99` },
    bash('glab ci status --branch demo', `(failed) • #2936820380\t(#6)\tdemo\n${P}/pipelines/2936820380`),
    bash('rtk glab ci trace 11873350112 -p 2936820380 | tail -14', 'ERROR: Job failed'),
    bash('glab mr view 2 --comments', 'title:\tDraft: demo\nnumber:\t2\nurl:\t' + `${P}/merge_requests/2`),
    bash('glab issue view 14', 'Closes #14. Child of &3'),
    bash('glab work-items list --type task -F json -P 10', `[{"iid":"22","webUrl":"${P}/work_items/22"}]`),
    bash('glab -R someone/else mr view 9', '!9'),
    bash('glab mr list -P 10', `!2\taksops/demo!2\tDraft\n!1\tother/repo!7\tx`),
    { ...bash('glab mr view 5', '!5'), agent_id: 'sub' },
    reply(`Pipeline [#2936820380](${P}/pipelines/2936820380) failed. See ${P}/issues/14 and ${P}/merge_requests/3.`),
  ];
  assert.deepEqual(keys(items), [
    'pipeline:2936820380',
    'job:11873350112',
    'mr:2',
    'issue:14',
    'epic:3',
    'issue:22',
    'mr:1',
    'mr:3',
  ]);
});

test('the Thread own commit pipeline joins the turn that committed or pushed it', () => {
  const sha = '8c41d2e7aa'.padEnd(40, '0');
  const own = { sha, pipelineId: 91 };
  const commit = bash('git commit -am "fix"', '[demo 8c41d2e] fix\n 1 file changed');
  const push = bash(
    'git push origin demo',
    `remote: View merge request for demo:\nremote:   ${P}/merge_requests/2\n   3b0f6a1..8c41d2e7  demo -> demo`,
  );
  assert.deepEqual(keys([commit, push], own), ['pipeline:91', 'mr:2']);
  assert.deepEqual(keys([bash('git push origin demo', '   3b0f6a1..1234567  demo -> demo')], own), []);
  assert.deepEqual(keys([{ ...commit, tool: { ...commit.tool, status: 'failed' } }], own), []);
});

test('at most 20 items per turn', () => {
  const out = Array.from({ length: 30 }, (_, i) => `!${i + 1}`).join('\n');
  assert.equal(keys([bash('glab mr list -P 20', out)]).length, 20);
});

test('in the compact view a call shows its command; only GitLab-relevant items are candidates, and held-back output needs a read', () => {
  const compact = {
    id: 'k1',
    kind: 'tool',
    time: at(1),
    tool: { name: 'bash', status: 'completed', display_arg: 'glab mr view 4', has_input: true, has_output: true },
  };
  assert.deepEqual(keys([compact]), ['mr:4']);
  assert.equal(needsBody(compact), true);
  const unrelated = bash('go test ./...', 'ok');
  const text = reply('Done, nothing on GitLab.');
  const linked = reply(`See ${P}/merge_requests/4`);
  const push = bash('git push', '');
  const other = bash('glab -R x/y mr view 1', '');
  assert.deepEqual(
    gitLabCandidates([compact, unrelated, text, linked, push, other], origin).map((i) => i.id),
    ['k1', linked.id, push.id],
  );
  assert.equal(needsBody(push), false);
});

test('GitLab uploads link to the project', () => {
  const body =
    '![shot](/uploads/abc/shot.png) and [log](/uploads/def/log.txt)\n[ref]: /uploads/ghi/a.png\nKeep `/uploads/x` and https://gitlab.com/uploads/y';
  assert.equal(
    gitLabMarkdown(body, origin),
    '![shot](https://gitlab.com/aksops/demo/uploads/abc/shot.png) and [log](https://gitlab.com/aksops/demo/uploads/def/log.txt)\n[ref]: https://gitlab.com/aksops/demo/uploads/ghi/a.png\nKeep `/uploads/x` and https://gitlab.com/uploads/y',
  );
  assert.equal(gitLabMarkdown(body), body);
});

test("project places: branches keep their slashes with each segment escaped; an address on its site is GitLab's", () => {
  assert.equal(gitLabProjectUrl(origin), 'https://gitlab.com/aksops/demo');
  assert.equal(gitLabTreeUrl(origin, 'feat/a#b c'), `${P}/tree/feat/a%23b%20c`);
  assert.equal(gitLabCompareUrl(origin, 'main', 'feat/x?y'), `${P}/compare/main...feat/x%3Fy`);
  assert.equal(gitLabCommitUrl(origin, 'a'.repeat(40)), `${P}/commit/${'a'.repeat(40)}`);
  for (const href of [
    'https://GitLab.com/Aksops/Demo/',
    `${P}/issues`,
    'http://gitlab.com/aksops',
    'https://gitlab.com/x/y',
  ])
    assert.equal(isGitLabUrl(href, origin), true, href);
  for (const href of ['https://example.com/aksops/demo', 'https://gitlab.com:3000/x/y', 'ssh://gitlab.com/x/y', 'x/y'])
    assert.equal(isGitLabUrl(href, origin), false, href);
});

test('the project web address glab read sets the scheme, host, port and sub-path of every link', () => {
  const web = {
    host: 'ssh.example.com',
    path: 'group/repo',
    web_url: 'http://gitlab.example.com:8080/gitlab/group/repo',
  };
  const W = 'http://gitlab.example.com:8080/gitlab/group/repo/-';
  assert.equal(gitLabProjectUrl(web), 'http://gitlab.example.com:8080/gitlab/group/repo');
  assert.equal(gitLabWebHost(web), 'gitlab.example.com:8080');
  assert.equal(gitLabTreeUrl(web, 'feat/a'), `${W}/tree/feat/a`);
  assert.equal(gitLabCompareUrl(web, 'main', 'feat/a'), `${W}/compare/main...feat/a`);
  assert.equal(gitLabCommitUrl(web, 'a'.repeat(40)), `${W}/commit/${'a'.repeat(40)}`);
  assert.equal(gitLabUrl({ kind: 'mr', id: 2 }, web), `${W}/merge_requests/2`);
  assert.equal(gitLabUrl({ kind: 'epic', id: 3 }, web), 'http://gitlab.example.com:8080/gitlab/groups/group/-/epics/3');
  assert.equal(
    gitLabMarkdown('![a](/uploads/x/a.png)', web),
    '![a](http://gitlab.example.com:8080/gitlab/group/repo/uploads/x/a.png)',
  );
  assert.deepEqual(parseGitLabUrl(`${W}/merge_requests/2`, web), { kind: 'mr', id: 2 });
  assert.deepEqual(parseGitLabUrl('http://gitlab.example.com:8080/gitlab/groups/group/-/epics/3', web), {
    kind: 'epic',
    id: 3,
  });
  assert.deepEqual(parseGitLabUrl('https://ssh.example.com/group/repo/-/issues/4', web), { kind: 'issue', id: 4 });
  assert.equal(parseGitLabUrl('http://gitlab.example.com:8080/group/repo/-/merge_requests/2', web), null);
  assert.equal(parseGitLabUrl('http://gitlab.example.com/gitlab/group/repo/-/merge_requests/2', web), null);
  assert.equal(isGitLabUrl(`${W}/commit/${'b'.repeat(40)}`, web), true);
  assert.equal(isGitLabUrl('http://gitlab.example.com:8080/other/repo', web), false);
  assert.equal(
    gitLabCandidates([{ id: 'x', kind: 'assistant', time: at(1), text: 'see gitlab.example.com:8080' }], web).length,
    1,
  );
});

test("a reply's prose names merge requests and pipelines for the bar, after its links; issues, jobs, code and other projects do not count", () => {
  const r = reply(
    `Opened aksops/demo!7 and MR !2 (pipeline #91). See ${P}/issues/14, issue #15 and job #16. Code: \`!3\` and\n\n\`\`\`\npipeline #4\n\`\`\`\nother/demo!9`,
  );
  assert.deepEqual(keys([r]), ['issue:14', 'mr:7', 'mr:2', 'pipeline:91']);
  const prose = reply('Merged MR !5.');
  assert.deepEqual(
    gitLabCandidates([prose, reply('Took 5 minutes.')], origin).map((i) => i.id),
    [prose.id],
  );
});

test('a bare address is named once, in the reply own words or by its kind in the sentence case', () => {
  const text = (value) => ({ type: 'text', value });
  const bare = (path) => ({ type: 'link', url: `${P}/${path}`, children: [text(`${P}/${path}`)] });
  // A paragraph's children after the transform: text as written, a link as [its words].
  const shown = (...children) => {
    const tree = { type: 'root', children: [{ type: 'paragraph', children }] };
    remarkGitLabRefs(origin)()(tree);
    return tree.children[0].children.map((c) => (c.type === 'link' ? [c.children[0].value] : c.value));
  };
  // The noun before the address joins the link: never "job Job #501".
  assert.deepEqual(shown(text('See the job '), bare('jobs/501'), text(' for the trace.')), [
    'See the ',
    ['job #501'],
    ' for the trace.',
  ]);
  assert.deepEqual(shown(text('Merge request '), bare('merge_requests/7')), [['Merge request !7']]);
  // Another kind's noun is not the item's name.
  assert.deepEqual(shown(text('The pipeline job '), bare('pipelines/91')), ['The pipeline job ', ['pipeline #91']]);
  // No noun: lower case inside a sentence, capitalised where one starts.
  assert.deepEqual(shown(text('It failed in '), bare('pipelines/91'), text('.')), [
    'It failed in ',
    ['pipeline #91'],
    '.',
  ]);
  assert.deepEqual(shown(bare('pipelines/91'), text(' failed. '), bare('jobs/501')), [
    ['Pipeline #91'],
    ' failed. ',
    ['Job #501'],
  ]);
  assert.deepEqual(shown(text('Opened '), bare('merge_requests/7')), ['Opened ', ['MR !7']]);
  // A name that repeats the address keeps the reply's words, also where the sentence starts.
  assert.deepEqual(shown(text('Pipeline #91: '), bare('pipelines/91')), [['Pipeline #91']]);
  // A link with words of its own stays as written.
  const worded = { type: 'link', url: `${P}/jobs/501`, children: [text('the trace')] };
  assert.deepEqual(shown(text('the job '), worded), ['the job ', ['the trace']]);
  assert.equal(gitLabWords({ kind: 'epic', id: 3 }), 'Epic &3');
  assert.equal(gitLabWords({ kind: 'epic', id: 3 }, true), 'epic &3');
});

test('the bar leaves out what the text says is of another project, also in lists and with links', () => {
  const about = (text) => keys([reply(text)]);
  assert.deepEqual(about('MR !5 in other/repo is merged.'), []);
  assert.deepEqual(about('MR !5 of the project `other/repo` and MR !6.'), ['mr:6']);
  assert.deepEqual(about('MR !5 (https://gitlab.com/other/repo/-/merge_requests/5)'), []);
  assert.deepEqual(about('**MR !5** in [the other one](https://gitlab.com/other/repo)'), []);
  assert.deepEqual(about('- other/repo!5\n- MR !5'), ['mr:5']);
  assert.deepEqual(about('| other/repo | MR !5 |'), ['mr:5']);
  assert.deepEqual(about(`MR !5 closes https://gitlab.com/other/repo/-/issues/9 and !6 (${P}/merge_requests/6)`), [
    'mr:6',
    'mr:5',
  ]);
  assert.deepEqual(about(`**${P}/merge_requests/7** | ${P}/pipelines/8|`), ['mr:7', 'pipeline:8']);
});

test('an address keeps the port that GitLab did not tell yet', () => {
  // The remote is ssh and nobody is signed in: the web address is a guess.
  const guess = { host: 'git.example.com', path: 'group/repo', web_url: 'https://git.example.com/group/repo' };
  const url = 'https://git.example.com:8443/group/repo/-/merge_requests/2';
  const push = bash('git push', `remote: View merge request for demo:\nremote:   ${url}\n`);
  const [mr] = turnGitLabRefs([push, reply('Opened MR !2.')], guess);
  assert.equal(refKey(mr), 'mr:2');
  assert.equal(gitLabUrl(mr, guess), url);
  assert.equal(parseGitLabUrl('https://git.example.com:8443/other/repo/-/merge_requests/2', guess), null);
});

test('a long reply full of numbers is read in good time', () => {
  const started = performance.now();
  turnGitLabRefs(
    [reply('MR !12 in a/b, '.repeat(4000)), reply('a/'.repeat(30_000)), reply('!1 '.repeat(20_000))],
    origin,
  );
  assert.ok(performance.now() - started < 2000, `${performance.now() - started} ms`);
});
