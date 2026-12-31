// What a thread has for the pages "Context and usage" and "Agent and MCP servers": the message field and Work offer only
// the pages with something on them.

import { readOnly, type SessionDetail } from '../../api';
import { sandboxLine } from '../TaskAgent';

export const hasUsage = ({ capabilities, context, usage }: SessionDetail) =>
  !!(
    usage ||
    capabilities.usage_metrics ||
    capabilities.usage ||
    capabilities.context_breakdown ||
    (context && context.limit > 0)
  );

/** A started, active Thread's connection to its MCP servers. */
export const hasServers = (s: SessionDetail) => !!s.id && !readOnly(s) && !!s.capabilities.mcp;

export const hasSetup = (s: SessionDetail) =>
  !!s.id &&
  !!(
    hasServers(s) ||
    s.capabilities.custom_agents ||
    (s.open && !readOnly(s)) ||
    s.output_style ||
    s.skills ||
    s.skills_loaded?.length ||
    sandboxLine(s.sandbox) ||
    (s.conversation_id && s.capabilities.directory_grants)
  );
