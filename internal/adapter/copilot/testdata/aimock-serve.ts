// Serves a fixture file with aimock as its CLI does with `-f <file> --strict`,
// except that a fixture's userMessage and toolCallId are matched past the
// <system_reminder> user message the Copilot CLI ends each request with (it
// names the tools behind tool search). aimock itself reads the last message,
// which would be that reminder. The journal also keeps each request body
// whole: aimock replaces a body over 64 KB with a marker, and the CLI's
// requests pass that size. Usage: node --experimental-strip-types aimock-serve.ts <aimock index.js> <fixtures.json>
import type { ChatCompletionRequest, FixtureFile } from '@copilotkit/aimock';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [, , aimock, file] = process.argv;
const { LLMock, normalizeResponse }: typeof import('@copilotkit/aimock') = await import(pathToFileURL(aimock).href);

const text = (content: unknown) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
      : '';
const withoutReminders = (req: ChatCompletionRequest) =>
  req.messages.filter((m) => !(m.role === 'user' && text(m.content).startsWith('<system_reminder>')));

const input: FixtureFile = JSON.parse(readFileSync(file, 'utf8'));
const fixtures = input.fixtures.map(({ match, ...fixture }) => {
  const { userMessage, toolCallId, ...rest } = match;
  return {
    ...fixture,
    response: normalizeResponse(fixture.response),
    match: {
      ...rest,
      predicate: (req: ChatCompletionRequest) => {
        const messages = withoutReminders(req);
        const last = messages.at(-1);
        return (
          (userMessage === undefined ||
            text(messages.findLast((m) => m.role === 'user')?.content).includes(userMessage)) &&
          (toolCallId === undefined || (last?.role === 'tool' && last.tool_call_id === toolCallId))
        );
      },
    },
  };
});

const mock = new LLMock({ host: '127.0.0.1', port: 0, strict: true, logLevel: 'info' });
mock.addFixtures(fixtures);
await mock.start();
const { journal } = mock;
const add = journal.add.bind(journal);
journal.add = (entry, matched) => Object.assign(add(entry, matched), { body: entry.body });
console.log(`listening on ${mock.url}`);
