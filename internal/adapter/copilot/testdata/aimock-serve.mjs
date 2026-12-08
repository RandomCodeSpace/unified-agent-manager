// Serves a fixture file with aimock as its CLI does with `-f <file> --strict`,
// except that a fixture's userMessage and toolCallId are matched past the
// <system_reminder> user message the Copilot CLI ends each request with (it
// names the tools behind tool search). aimock itself reads the last message,
// which would be that reminder. Usage: node aimock-serve.mjs <aimock index.js> <fixtures.json>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [, , aimock, file] = process.argv;
const { LLMock } = await import(pathToFileURL(aimock).href);

const text = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
      : '';
const withoutReminders = (req) =>
  req.messages.filter((m) => !(m.role === 'user' && text(m.content).startsWith('<system_reminder>')));

// A fixture file writes a tool call's arguments as an object; the library takes them as JSON text, as its CLI makes them.
const response = (r) =>
  r.toolCalls
    ? {
        ...r,
        toolCalls: r.toolCalls.map((c) => ({
          ...c,
          arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}),
        })),
      }
    : r;

const fixtures = JSON.parse(readFileSync(file, 'utf8')).fixtures.map(({ match, ...fixture }) => {
  const { userMessage, toolCallId, ...rest } = match;
  return {
    ...fixture,
    response: response(fixture.response),
    match: {
      ...rest,
      predicate: (req) => {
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
console.log(`listening on ${mock.url}`);
