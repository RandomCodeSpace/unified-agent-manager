// The page "Agent and MCP servers": who works in the open conversation and with what: its agent, its style, its skills
// and folders, its MCP servers, and Close conversation.

import { Group, InfoTip } from '@nodaic/ui';
import { useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, LIVE, PROVIDER_STYLE, readOnly, type SessionDetail } from '../../api';
import { DirectoryAccess } from '../DirectoryAccess';
import { McpServers } from '../McpTask';
import { useSkillOptions } from '../SkillChoices';
import { AgentChoices, LoadedSkills, sandboxLine, useTaskAgents } from '../TaskAgent';
import { Note, useApp } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { ColumnPage, type PageFrame } from './ColumnPage';
import { Facts, ItemFold, Quiet, type Fact } from './facts';
import { hasServers, hasSetup } from './hasSetup';

export function SetupPage({ session, ...frame }: Readonly<PageFrame & { session: SessionDetail }>) {
  const actions = useTaskActions();
  const { id, capabilities, output_style: style, skills_loaded: loaded, skills } = session;
  const sandbox = sandboxLine(session.sandbox);
  const facts: Fact[] = [
    ...(style ? [{ label: 'Style of the answers', value: style === PROVIDER_STYLE ? "Copilot's own" : style }] : []),
    ...(sandbox ? [{ label: 'Sandbox', value: sandbox }] : []),
  ];
  const folders = !!session.conversation_id && capabilities.directory_grants;
  // To read the servers of a closed conversation opens it, so that waits for a press.
  const [asked, setAsked] = useState(false);
  // Close conversation stays in its place once it has closed it: the focus is at it.
  const [closed, setClosed] = useState(false);
  const [wasOpen, setWasOpen] = useState(session.open);
  if (wasOpen !== session.open) {
    setWasOpen(session.open);
    setAsked(false);
    setClosed(!session.open);
  }
  const still = closed || !!actions.busy[id];
  return (
    <ColumnPage grouped {...frame} title="Agent and MCP servers">
      {(capabilities.custom_agents || facts.length > 0) && (
        <Group
          size="pane"
          level={3}
          role="region"
          title="Agent"
          info={style && 'The style stays as it was when the thread started.'}
        >
          {capabilities.custom_agents && <Agent session={session} />}
          {facts.length > 0 && <Facts rows={facts} />}
        </Group>
      )}
      {(skills || !!loaded?.length || folders) && (
        <Group size="pane" level={3} role="region" title="Skills and folders">
          <div className="flex flex-col">
            {skills && (
              <ItemFold label="Skills offered" right={skills.length}>
                <OfferedSkills projectId={session.project_id} names={skills} />
              </ItemFold>
            )}
            {!!loaded?.length && (
              <ItemFold label="Skills loaded" right={loaded.length}>
                <LoadedSkills skills={loaded} />
              </ItemFold>
            )}
            {folders && (
              <ItemFold label="Folders">
                <DirectoryAccess key={id} id={id} />
              </ItemFold>
            )}
          </div>
        </Group>
      )}
      {hasServers(session) &&
        (session.open || asked ? (
          <McpServers key={id} sessionId={id} snapshot={session.mcp_status} />
        ) : (
          <Group
            size="pane"
            level={3}
            role="region"
            title="MCP servers"
            info="They connect while the conversation is open."
          >
            <Button size="sm" variant="secondary" className="justify-self-start" onClick={() => setAsked(true)}>
              Open the conversation and show them
            </Button>
          </Group>
        ))}
      {(session.open || closed) && !readOnly(session) && (
        <Group
          size="pane"
          level={3}
          role="region"
          title="Conversation"
          info="Close it to disconnect Copilot. Everything stays, and your next message opens it again."
        >
          {closed && <Quiet>Closed. Your next message opens it again.</Quiet>}
          <Button
            size="sm"
            variant="secondary"
            className="justify-self-start"
            aria-disabled={still || undefined}
            onClick={still ? undefined : () => actions.close(id)}
          >
            {closed ? 'Conversation closed' : 'Close conversation…'}
          </Button>
        </Group>
      )}
      {!hasSetup(session) && (
        <div className="px-4.5">
          <Quiet>Nothing to set in this thread.</Quiet>
        </div>
      )}
    </ColumnPage>
  );
}

/** The agent of the Thread, which changes between turns only. */
function Agent({ session }: Readonly<{ session: SessionDetail }>) {
  const api = useApi();
  const { dispatch } = useApp();
  const { agents, error } = useTaskAgents(session, true, session.id);
  const saving = useRef(false);
  const [refused, setRefused] = useState('');
  async function choose(agent: string) {
    // The choices stay on while one is on its way, so that the focus stays at them.
    if (saving.current) return;
    saving.current = true;
    setRefused('');
    try {
      dispatch({ type: 'upsert_session', session: await api.settings(session.id, { agent }) });
    } catch (e) {
      setRefused(describeError(e));
    } finally {
      saving.current = false;
    }
  }
  const reason = readOnly(session)
    ? 'This thread is read-only.'
    : LIVE.includes(session.state)
      ? 'The agent changes between turns.'
      : undefined;
  if (agents?.length === 0 && !session.agent) return <Quiet>This project has no agents of its own.</Quiet>;
  return (
    <>
      <AgentChoices
        inline
        session={session}
        agents={agents}
        error={error}
        reason={reason}
        onChange={(agent) => void choose(agent)}
      />
      {refused && (
        <Note tone="error" role="alert">
          {refused}
        </Note>
      )}
    </>
  );
}

/** The skills that the Thread began with, by name; what each does is read as the fold opens. */
function OfferedSkills({ projectId, names }: Readonly<{ projectId: string; names: readonly string[] }>) {
  const { skills, error } = useSkillOptions(projectId);
  return (
    <>
      <ul aria-label="Skills offered" className="flex flex-col gap-1.5">
        {names.map((name) => {
          const known = skills?.find((s) => s.name === name);
          return (
            <li key={name} className="text-ui">
              <span className="break-words">{name}</span>
              {known?.description && <span className="line-clamp-2 text-caption text-muted">{known.description}</span>}
              {skills && !known && <span className="text-caption text-muted"> (not installed)</span>}
            </li>
          );
        })}
      </ul>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <Quiet>
        What this list has{' '}
        <InfoTip label="what this list has">
          UAM's own skills are always offered. The list stays as it was when the thread started.
        </InfoTip>
      </Quiet>
    </>
  );
}
