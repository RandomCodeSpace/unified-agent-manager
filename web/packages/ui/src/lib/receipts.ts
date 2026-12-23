import type { ApiClient, Item, TurnReceipts } from '../api';
import { toolKind } from './transcript.ts';

// Receipts (DESIGN.md Receipts): the service judges what a turn's last reply claims against the turn's
// record (internal/web/receipts.go); the page asks for its judgement and draws it.

/** The replies one request names at most (the service's maxReceiptReplies). */
const BATCH = 64;

interface Ask {
  api: Pick<ApiClient, 'receipts'>;
  session: string;
  reply: string;
  done: (receipts?: TurnReceipts) => void;
}
let asks: Ask[] = [];

function send() {
  let rest = asks;
  asks = [];
  while (rest.length) {
    const { api, session } = rest[0];
    const batch = rest.filter((ask) => ask.api === api && ask.session === session).slice(0, BATCH);
    rest = rest.filter((ask) => !batch.includes(ask));
    api.receipts(session, [...new Set(batch.map((ask) => ask.reply))]).then(
      (receipts) => batch.forEach((ask) => ask.done(receipts[ask.reply])),
      // A failed read marks nothing.
      () => batch.forEach((ask) => ask.done()),
    );
  }
}

/** One reply's receipts; the turns that ask in the same moment, as when a Thread opens, share a request. Undefined when they cannot be read. */
export function askReceipts(api: Ask['api'], session: string, reply: string): Promise<TurnReceipts | undefined> {
  return new Promise((done) => {
    asks.push({ api, session, reply, done });
    if (asks.length === 1) queueMicrotask(send);
  });
}

/** Only the last matching command in this turn. Counts can also be Go packages, so never label them as individual tests. */
export function checkReceipt(items: readonly Item[]) {
  let item: Item | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const candidate = items[i];
    const t = candidate.tool;
    if (candidate.kind !== 'tool' || candidate.agent_id || !t || toolKind(t.name.toLowerCase()) !== 'command') continue;
    if (t.tests || t.test_tool) {
      item = candidate;
      break;
    }
  }
  const tool = item?.tool;
  if (!item || !tool) return null;
  const result = (text: string, tone: 'success' | 'error' | 'muted' | 'warning') => ({ id: item.id, text, tone });
  if (tool.budget_stopped || tool.status === 'stopped') return result('Test command stopped', 'muted');
  if (tool.status === 'pending') return result('Tests pending', 'warning');
  if (tool.status === 'running') return result('Test result pending', 'warning');
  // A failure names the test runner with the counts, so the receipts under the reply need not say it again.
  const runner = tool.test_tool || 'Tests';
  if (tool.tests?.failed) return result(`${runner}: ${tool.tests.failed} failed`, 'error');
  if (tool.status === 'failed' || tool.exit_code)
    return result(`${runner} failed${tool.exit_code ? ` · exit ${tool.exit_code}` : ''}`, 'error');
  if (tool.status === 'completed' && !item.clipped && tool.tests?.passed)
    return result(`Last check · ${tool.tests.passed} passed`, 'success');
  // An exit code describes the shell, not necessarily the test command in a pipeline.
  return tool.exit_code === 0 ? result('Test command · exit 0', 'muted') : result('No test result', 'muted');
}
