import assert from 'node:assert/strict';
import test from 'node:test';
import { findTokens, takeOut, tokenNames } from '../src/lib/tokens.ts';

// Every token here is false. Each is built from parts, so that no scanner of this repository takes one for a real one.
const from = (chars: string, length: number) =>
  Array.from({ length }, (_, i) => chars[(i * 7 + 3) % chars.length]).join('');
const ANY = 'aB3dE5gH7jK9mN2pQ4sT6vW8yZ1';
const body = (length: number) => from(ANY, length);
const capitals = (length: number) => from('ABCDEFGHJKLMNPQRSTUVWXYZ234567', length);
const jwt = `eyJ${body(33)}.eyJ${body(120)}.${body(300)}`;
const pem = (kind: string, end = '\n', base64 = body(64)) =>
  [
    `-----BEGIN ${kind}PRIVATE`,
    ` KEY-----${end}${base64}${end}${base64}${end}-----END ${kind}PRIVATE`,
    ' KEY-----',
  ].join('');

const found: [name: string, what: string, token: string][] = [
  ['GitLab token', 'a personal token', `gl${'pat-'}${body(20)}`],
  ['GitLab token', 'a routable personal token', `gl${'pat-'}${body(44)}.01.0r03gxo7s`],
  ['GitLab token', 'an earlier routable personal token', `gl${'pat-'}${body(27)}.0r03gxo7s`],
  ['GitLab token', 'a trigger token', `gl${'ptt-'}${from('0123456789abcdef', 40)}`],
  ['GitLab token', 'a deploy token', `gl${'dt-'}${body(20)}`],
  ['GitLab token', 'a runner token', `gl${'rt-t1_'}${body(20)}`],
  ['GitLab token', 'a runner token from a registration', `gl${'rtr-'}${body(20)}`],
  ['GitLab token', 'a job token', `gl${'cbt-64_'}${body(20)}`],
  ['GitLab token', 'a stateless job token', `gl${'cbt-'}${jwt}`],
  ['GitLab token', 'a job-scoped runner token', `gl${'jsrt-'}${jwt}`],
  ['GitLab token', 'an incoming mail token', `gl${'imt-'}${from('abcdefgh123456', 25)}`],
  ['GitLab token', 'an agent token', `gl${'agent-'}${body(50)}`],
  ['GitLab token', 'an application secret', `gl${'oas-'}${from('0123456789abcdef', 64)}`],
  ['GitLab token', 'a SCIM token', `gl${'soat-'}${body(20)}`],
  ['GitLab token', 'a feature flags token', `gl${'ffct-'}${body(20)}`],
  ['GitLab token', 'a feed token', `gl${'ft-'}${body(20)}`],
  ['GitLab token', 'a workspace token', `gl${'wt-'}${body(30)}.01.0r03gxo7s`],
  ['GitLab token', 'a health check token', `gl${'hcat-'}${body(27)}.01.0r03gxo7s`],
  ['GitLab token', 'a runner registration token', `GR${'1348941'}${body(20)}`],
  ...['ghp', 'gho', 'ghu', 'ghs', 'ghr'].map((kind): [string, string, string] => [
    'GitHub token',
    kind,
    `${kind}${'_'}${body(36)}`,
  ]),
  ['GitHub token', 'an app token as they are since 2026', `gh${'s_'}123456_${jwt}`],
  ['GitHub token', 'a fine-grained token', `github${'_pat_'}${body(22)}_${body(59)}`],
  ['AWS access key ID', 'a long-term key', `AK${'IA'}${capitals(16)}`],
  ['AWS access key ID', 'a temporary key', `AS${'IA'}${capitals(16)}`],
  ['Google API key', 'a standard key', `AI${'zaSy'}${body(33)}`],
  ['Google API key', 'an authorization key', `AQ${'.Ab8'}${body(47)}`],
  ['Slack token', 'a bot token', `xo${'xb-'}123456789012-1234567890123-${body(24)}`],
  ['Slack token', 'a user token', `xo${'xp-'}123456789012-123456789012-123456789012-${body(32)}`],
  ['Slack token', 'an app token', `xa${'pp-1-'}A0123456789-123456789012-${body(40)}`],
  ['Slack token', 'a workflow token', `xw${'fp-'}${body(40)}`],
  ['Slack token', 'a token that changes', `xoxe${'.xoxp-1-'}${body(160)}`],
  ['npm token', 'an access token', `npm${'_'}${body(36)}`],
  ['OpenAI key', 'a project key', `sk${'-proj-'}${body(74)}T3BlbkFJ${body(74)}`],
  ['OpenAI key', 'a service account key', `sk${'-svcacct-'}${body(58)}T3BlbkFJ${body(58)}`],
  ['OpenAI key', 'an admin key', `sk${'-admin-'}${body(58)}T3BlbkFJ${body(58)}`],
  ['OpenAI key', 'an earlier key', `sk${'-'}${body(20)}T3BlbkFJ${body(20)}`],
  ['Anthropic key', 'an API key', `sk${'-ant-api03-'}${body(93)}AA`],
  ['Anthropic key', 'an admin key', `sk${'-ant-admin01-'}${body(93)}AA`],
  ['Private key', 'PKCS#8', pem('')],
  ['Private key', 'RSA', pem('RSA ')],
  [
    'Private key',
    'OpenSSH, whose first line has many equal letters',
    pem('OPENSSH ', '\n', `b3BlbnNzaC1r${'A'.repeat(12)}${body(40)}`),
  ],
  ['Private key', 'one in a JSON file, on one line', pem('', '\\n')],
];

test('each known form is found whole, in a sentence and in code', () => {
  for (const [name, what, token] of found)
    for (const [before, after] of [
      ['', ''],
      ['Use this: ', '. Then publish.'],
      ['TOKEN="', '" make release'],
      ['curl -H "PRIVATE-TOKEN: ', '"\nnext line'],
      ['(', ')'],
      ['one line\n', '\n'],
    ]) {
      const text = before + token + after;
      assert.deepEqual(
        findTokens(text),
        [{ name, start: before.length, end: before.length + token.length }],
        `${what} in ${JSON.stringify(before)}…${JSON.stringify(after)}`,
      );
    }
});

test('a password in an address is found without the address, whatever the scheme', () => {
  for (const [text, password] of [
    ['git clone https://deploy:Wq7-rT.x2@git.example.com/a/b.git', 'Wq7-rT.x2'],
    ['https://user:s3cr3t@host', 's3cr3t'],
    ['DATABASE_URL=postgres://app:Hj%2F9:kk@db:5432/app', 'Hj%2F9:kk'],
    ['redis://:Pq8rT@cache:6379', 'Pq8rT'],
  ]) {
    const start = text.indexOf(password);
    assert.deepEqual(findTokens(text), [{ name: 'URL password', start, end: start + password.length }], text);
  }
});

test('what stands for a token is not one', () => {
  for (const text of [
    'glpat-xxxxxxxx',
    `gl${'pat-'}${'x'.repeat(20)}`,
    `gl${'pat-'}XXXX-XXXXXXXXXXXXXXX`,
    `gl${'pat-'}your-access-goes-here`,
    `gl${'pat-'}<token>`,
    '<token>',
    '$GITLAB_TOKEN and ${{ secrets.GITHUB_TOKEN }}',
    `gh${'p_'}${'x'.repeat(36)}`,
    `gh${'p_'}${'*'.repeat(36)}`,
    'ghp_…',
    `AK${'IA'}IOSFODNN7EXAMPLE`,
    `AI${'za'}${'0'.repeat(35)}`,
    `xo${'xb-'}your-bot-token-goes-here`,
    `np${'m_'}${'X'.repeat(36)}`,
    `sk${'-ant-api03-'}${'x'.repeat(95)}`,
    `sk${'-proj-'}${'.'.repeat(60)}`,
    '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----',
    `-----BEGIN PRIVATE KEY-----\n${'x'.repeat(64)}\n-----END PRIVATE KEY-----`,
    'https://user:password@host',
    'https://user:PASSWORD@host',
    'https://user:<password>@host',
    'https://oauth2:$TOKEN@gitlab.example.com',
    'https://oauth2:${TOKEN}@gitlab.example.com',
    'https://oauth2:{{ token }}@gitlab.example.com',
    'https://user:***@host',
    'https://user:xxxx@host',
    'https://user:xxx@host',
    'https://user:REDACTED@example.com',
    'https://user:[REDACTED]@example.com',
    'https://user:example@host',
    'https://user:placeholder@host',
    'https://user:your-password@host',
    'https://<user>:<password>@host',
    'https://user:${PASSWORD}@host',
  ])
    assert.deepEqual(findTokens(text), [], text);
});

test('ordinary text and code have none', () => {
  for (const text of [
    '',
    'The glpat- prefix, ghp_ and sk- are for tokens.',
    'npm_config_registry=https://registry.npmjs.org npm_package_version_that_is_long_enough',
    'http://localhost:3000/@scope/package',
    'http://localhost:8080?mail=a@b.example',
    'http://localhost:8080 and mail@example.com',
    '[the page](http://localhost:8080) from a@b.example',
    'docker://alpine:3.19@sha256:abc',
    'connect(http://localhost:8080,alice@example.com)',
    'connect(http://localhost:8080;alice@example.com)',
    'open(http://localhost:8080)alice@example.com',
    'github_pat_rotation_is_in_the_handbook_of_the_team_that_runs_the_service_and_its_backups',
    'xapp-settings-page-of-the-mobile-client',
    'ssh://git@host:22/group/project.git and git@host:group/project.git',
    '3f786850e387550fdab836ed7e6dc881de23001b',
    'a/task-proj-with-a-name-that-is-longer-than-forty-characters-in-all',
    `data:image/png;base64,${body(4000)}`,
    `-----BEGIN CERTIFICATE-----\n${body(64)}\n-----END CERTIFICATE-----`,
    `-----BEGIN PUBLIC KEY-----\n${body(64)}\n-----END PUBLIC KEY-----`,
    `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${body(43)} me@host`,
  ])
    assert.deepEqual(findTokens(text), [], text);
});

const gitlab = `gl${'pat-'}${body(20)}`;
const npm = `npm${'_'}${body(36)}`;

test('a token in an address has its own name', () => {
  assert.equal(tokenNames(findTokens(`https://oauth2:${gitlab}@gitlab.example.com`)), 'GitLab token');
  assert.equal(tokenNames(findTokens(`https://${gitlab}@gitlab.example.com`)), 'GitLab token');
});

test('each name is said once, in the order of the text', () => {
  assert.equal(tokenNames([]), '');
  assert.equal(tokenNames(findTokens(`${npm} ${gitlab} ${gitlab}`)), 'npm token and GitLab token');
});

test('each token gives way to its name, and the caret stays at its place in the words', () => {
  const text = `Use ${gitlab}, then ${npm} to publish.`;
  const out = 'Use [GitLab token], then [npm token] to publish.';
  const at = (words: string, end = false) => text.indexOf(words) + (end ? words.length : 0);
  const caretIn = (words: string, end = false) => out.indexOf(words) + (end ? words.length : 0);
  assert.deepEqual(takeOut(text, text.length), { text: out, caret: out.length });
  assert.equal(takeOut(text, 2).caret, 2);
  assert.equal(takeOut(text, at(gitlab)).caret, caretIn('[GitLab token]'));
  // In the middle of a token: after its name.
  assert.equal(takeOut(text, at(gitlab) + 9).caret, caretIn('[GitLab token]', true));
  assert.equal(takeOut(text, at(', then', true)).caret, caretIn(', then', true));
  assert.equal(takeOut(text, at(' to publish')).caret, caretIn(' to publish'));
  assert.equal(takeOut('git clone https://me:Wq7rTx2@host/a', 0).text, 'git clone https://me:[URL password]@host/a');
  assert.deepEqual(findTokens(takeOut(`https://me:Wq7rTx2@host ${text}\n${pem('RSA ')}`, 0).text), []);
  assert.deepEqual(takeOut('No token here.', 5), { text: 'No token here.', caret: 5 });
});

test('200 KB of text costs a key press nothing that a person sees', () => {
  const size = 200_000;
  const fill = (part: string) => part.repeat(Math.ceil(size / part.length)).slice(0, size);
  for (const [what, text] of Object.entries({
    prose: fill('The probe reads the terminal, waits for a reply and prints one row. '),
    base64: body(size),
    dashes: fill('-'),
    prefixes: fill('glpat- ghp_ sk-ant- sk-proj- xoxb- npm_ AIza AKIA '),
    addresses: fill('https://a:b https://'),
    'open keys': fill('-----BEGIN PRIVATE KEY-----\n'),
    'one open key': `-----BEGIN PRIVATE KEY-----${fill('a-')}`,
    tokens: fill(`${gitlab} `),
  })) {
    findTokens(text);
    const start = performance.now();
    for (let i = 0; i < 5; i++) findTokens(text);
    const ms = (performance.now() - start) / 5;
    // Far above what it takes (below 2 ms), as other tests share the processor: it guards against a form that goes back over the text.
    assert.ok(ms < 60, `${what}: ${ms.toFixed(1)} ms`);
  }
});
