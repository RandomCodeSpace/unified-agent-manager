// The tabs of the popup "Thread details", and which of them a thread has: one with nothing in it is not there.

import { readOnly, type SessionDetail } from '../../api';
import type { PopupTab } from '../../lib/workPages';
import { sandboxLine } from '../TaskAgent';

const hasContext = ({ capabilities, context }: SessionDetail) =>
  !!capabilities.context_breakdown || (!!context && context.limit > 0);

/** With its budget. */
const hasUsage = (s: SessionDetail) =>
  !!(s.usage || s.capabilities.usage_metrics || s.capabilities.usage) || (hasContext(s) && !readOnly(s));

const hasAgent = (s: SessionDetail) =>
  !!(
    s.capabilities.custom_agents ||
    (s.open && !readOnly(s)) ||
    s.output_style ||
    s.skills ||
    s.skills_loaded?.length ||
    sandboxLine(s.sandbox) ||
    (s.conversation_id && s.capabilities.directory_grants)
  );

/** A started, active Thread's connection to its MCP servers. */
const hasServers = (s: SessionDetail) => !readOnly(s) && !!s.capabilities.mcp;

const TABS: readonly { value: PopupTab; label: string; has: (s: SessionDetail) => boolean }[] = [
  { value: 'context', label: 'Context', has: hasContext },
  { value: 'usage', label: 'Usage', has: hasUsage },
  { value: 'agent', label: 'Agent', has: hasAgent },
  { value: 'servers', label: 'MCP servers', has: hasServers },
];

/** `open` stays, also when what it had is gone: the focus can be in it. */
export const popupTabs = (session: SessionDetail, open?: PopupTab) =>
  session.id ? TABS.filter(({ value, has }) => value === open || has(session)) : [];
