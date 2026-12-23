import { Tabs } from '@base-ui/react/tabs';
import { Copy, Lock, Plug, PowerOff, SlidersHorizontal } from 'lucide-react';
import { useContext, useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { DirectoryAccess } from './DirectoryAccess';
import { useApi } from '../ApiContext';
import { readOnly, type Model, type SessionDetail, type Subagent } from '../api';
import { cn } from '../lib/cn';
import { useCopied } from '../lib/clipboard';
import { specTurnedOff } from '../lib/spec';
import { runLines } from '../lib/subagents';
import { duration } from '../lib/transcript';
import { useLateCode } from '../lib/useLateCode';
import { ContextReport, contextShown } from './ComposerUsage';
import { ContextTab } from './Context';
import { Key } from './InlinePicker';
import { AgentChoices, LoadedSkills, sandboxLine, useTaskAgents } from './TaskAgent';
import { clockTime, Num, useApp } from './common';
import { useCodeLost } from './common/primitives';
import { StyleChoices } from './OutputStyles';
import { SkillChoices } from './SkillChoices';
import { SpecContext, type SpecControl } from './spec/useSpec';
import { PART_TONE, useActions } from './Subagents';
import { Counts, Tile, UsageTab } from './TaskUsage';
import { Button } from './ui/button';
import { PHONE } from './ui/dialog';
import { PanelFoot, PanelHead, PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { useTaskActions } from './taskActions';

const loadMcp = () => import('./McpTask');

export type Tool = 'context' | 'usage' | 'agent' | 'style' | 'skills' | 'folders';
/** What the panel's opener gets: the tabs the Task has, a way to open one, and where the panel anchors. */
export interface ToolsTrigger {
  tools: Tool[];
  /** The custom agent the Thread runs as, by its name; '' for the provider's own. */
  agent: string;
  /** Opens the panel on `tool`, or on the tab it showed last. */
  open: (tool?: Tool) => void;
  anchor: (element: HTMLElement | null) => void;
}
/** Opens the panel on a tab (the `/context` action); false when the Task has no such tab. */
export interface ToolsHandle {
  open: (tool: Tool) => boolean;
}

export const TOOL_LABEL: Record<Tool, string> = {
  context: 'Context',
  usage: 'Usage',
  agent: 'Agent',
  style: 'Style',
  skills: 'Skills',
  folders: 'Folders',
};

/**
 * The composer's Tools: the Task's context, usage and custom agent in one anchored reader (a bottom sheet on phones)
 * with a tab per tool, opened from the ring on the composer's row (`children`). A tool the Task cannot show has no
 * tab (Agent shows only when the Project has a custom agent, the Task names one, the Thread
 * loaded skills, its sandbox is on or turned off for it, a Spec Kit or OpenSpec offer is turned off for the
 * Thread or its Project, or it has MCP servers or an open conversation to close), and a Task with none has no row. Each tab mounts its body only while shown, so a native read happens on open, again when
 * the Task's pushed counts change, and is aborted on close; a change of Task, conversation,
 * selection or stage, or of the owning API, closes the panel; a Thread closing or opening does not. With `subagent` (one
 * shown in the Conversation pane) it is read-only and scoped to it: Usage (tokens, tool calls,
 * time, runs) and Agent (name, type, description); no context meter, as none is reported per subagent.
 */
export function ComposerTools({
  session,
  model,
  agentReason,
  onAgent,
  onStyle,
  styleReason,
  onSkills,
  onBudget,
  subagent,
  ref,
  children,
}: Readonly<{
  session: SessionDetail;
  model?: Model;
  /** Why the agent cannot change now. */
  agentReason?: string;
  onAgent: (agent: string) => void;
  /** Sets a new Thread's output style; the Style tab shows with a style library or a pinned style. */
  onStyle?: (style: string) => void;
  /** Why the style cannot change: a started Thread keeps the style it began with. */
  styleReason?: string;
  /** Sets a new Thread's skill list; the Skills tab shows for a new Thread or a pinned list. A started Thread keeps it, like its style (`styleReason`). */
  onSkills?: (skills: string[] | undefined) => void;
  /** Sets a new Thread's budget, which its launch sets; a started Thread's budget is saved on the service. */
  onBudget?: (budget: { credits: number; quota_percent: number }) => void;
  subagent?: Subagent;
  ref?: Ref<ToolsHandle>;
  /** What opens the panel (the composer's ring), as the panel's anchor. */
  children: (trigger: ToolsTrigger) => ReactNode;
}>) {
  const api = useApi();
  const actions = useTaskActions();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const scope = [
    session.id,
    session.provider,
    session.conversation_id,
    session.model,
    session.effort,
    session.context_size,
    session.stage,
  ].join('\u0000');
  const [reader, setReader] = useState<{ open: boolean; phone: boolean; scope: string; owner: typeof api } | null>(
    null,
  );
  // Each opening reads the Project's agents again, so one added since shows its tab.
  const [opens, setOpens] = useState(0);
  const { agents, error: agentsError } = useTaskAgents(session, !!session.capabilities.custom_agents, opens);
  const agentShown = !!(session.capabilities.custom_agents && (session.agent || agents?.length || agentsError));
  const own = !subagent && session.agent ? agents?.find((a) => a.id === session.agent) : undefined;
  const agent = subagent ? '' : own?.display_name || own?.name || session.agent || '';
  const skills = session.skills_loaded ?? [];
  const sandbox = sandboxLine(session.sandbox);
  const spec = useContext(SpecContext);
  // A read-only Thread cannot change its offers, as its composer row shows none.
  const specOff =
    subagent || !spec || readOnly(session)
      ? null
      : specTurnedOff(spec.state, { draft: spec.draft, choice: spec.choice });
  // A started, active Thread's connection: the MCP servers it sees, and the conversation Copilot holds open.
  const started = !subagent && !!session.id && (session.stage ?? 'active') === 'active';
  const mcp = started && !!session.capabilities.mcp;
  const closes = started && session.open;
  const [mcpOpen, setMcpOpen] = useState(false);
  const codeLost = useCodeLost();
  const servers = useLateCode(mcpOpen && loadMcp, () => {
    setMcpOpen(false);
    codeLost();
  });
  const { settings, meta } = useApp();
  const builtin = meta?.output_styles ?? [];
  // A new Thread picks from what is on offer; a started one only shows the style it pinned.
  const styleShown =
    !!onStyle && (styleReason ? !!session.output_style : !!(settings.output_styles?.length || builtin.length));
  const skillsShown = !!onSkills && (styleReason ? !!session.skills : true);
  const tools: Tool[] = subagent
    ? ['usage', 'agent']
    : [
        ...(contextShown(session) ? ['context' as const] : []),
        ...(session.capabilities.usage || session.capabilities.usage_metrics ? ['usage' as const] : []),
        ...(agentShown || skills.length || sandbox || specOff || mcp || closes ? ['agent' as const] : []),
        ...(styleShown ? ['style' as const] : []),
        ...(skillsShown ? ['skills' as const] : []),
        ...(session.conversation_id && session.capabilities.directory_grants ? ['folders' as const] : []),
      ];
  const [chosen, setChosen] = useState<Tool>('context');
  if (reader && (reader.scope !== scope || reader.owner !== api)) setReader(null);
  const tab = tools.includes(chosen) ? chosen : tools[0];
  // After an Offer again, once the offers change: the shown tab is the chosen one from now on (the Agent tab may
  // have gone with its last offer), and focus goes to the next Offer again, else the tab, else the composer.
  const offersKey = `${specOff?.thread ?? ''}\u0000${specOff?.project ?? ''}\u0000${tab ?? ''}`;
  const [pressed, setPressed] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  if (pressed !== null && pressed !== offersKey) {
    setPressed(null);
    if (tab) setChosen(tab);
    setRefocus((n) => n + 1);
  }
  useEffect(() => {
    if (!refocus) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const next =
      document.querySelector<HTMLElement>('[data-spec-offer-again]') ??
      activeTab.current ??
      document.getElementById('composer-text');
    next?.focus();
  }, [refocus]);
  const show = (tool?: Tool) => {
    if (tool) setChosen(tool);
    setReader({ open: true, phone: window.matchMedia(PHONE).matches, scope, owner: api });
    setOpens((n) => n + 1);
  };
  useImperativeHandle(ref, () => ({
    open: (tool) => {
      if (!tools.includes(tool)) return false;
      show(tool);
      return true;
    },
  }));
  const close = () => setReader((r) => r && { ...r, open: false });
  // A dialog that a row opens comes once the panel is gone and has given its focus back; never for another conversation.
  const next = useRef<(() => void) | null>(null);
  useEffect(() => {
    next.current = null;
  }, [scope, api]);
  const closed = () => {
    setReader(null);
    next.current?.();
    next.current = null;
  };
  const leave = (then: () => void) => {
    next.current = then;
    close();
  };
  const sheet = !!reader?.phone || !anchor;

  const body = (closeButton: ReactNode) => (
    <Tabs.Root value={tab} onValueChange={(v) => setChosen(v as Tool)} className="flex min-h-0 flex-1 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pl-4', sheet ? 'pr-2' : 'pr-3')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          <SlidersHorizontal aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <h2 className={cn('min-w-0 truncate text-title text-ink', !subagent && 'flex-1')}>Tools</h2>
          {subagent && (
            <span className="flex min-w-0 flex-1 items-center gap-1 truncate text-caption text-muted">
              <Lock aria-hidden="true" className="size-3 shrink-0 text-faint" />
              Read only · {subagent.name || 'Subagent'}
            </span>
          )}
          {closeButton}
        </div>
        <Tabs.List activateOnFocus loopFocus aria-label="Tool" className="-ml-1 flex gap-0.5 overflow-x-auto pb-1">
          {tools.map((t) => (
            <Tabs.Tab
              key={t}
              value={t}
              ref={t === tab ? activeTab : undefined}
              className="flex h-7 items-center rounded-sm px-2 text-ui whitespace-nowrap text-muted hover:text-ink focus-visible:-outline-offset-2 data-active:bg-tint-selected data-active:text-ink pointer-coarse:h-11"
            >
              {TOOL_LABEL[t]}
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </PanelHead>
      {/* One fixed height for every tab, so switching never moves or resizes the panel. */}
      <Tabs.Panel
        value={tab}
        className={cn(
          'flex flex-none flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1 pb-4 outline-hidden',
          sheet ? 'h-[60dvh]' : 'h-[min(440px,60vh)]',
        )}
      >
        {subagent ? (
          <SubagentTab subagent={subagent} tab={tab} onRun={close} />
        ) : (
          <>
            {tab === 'context' && (
              <ContextTab session={session}>
                {(compactAt) => <ContextReport session={session} model={model} compactAt={compactAt} />}
              </ContextTab>
            )}
            {tab === 'folders' && <DirectoryAccess key={session.id} id={session.id} />}
            {tab === 'usage' && <UsageTab session={session} onBudget={onBudget} />}
            {tab === 'agent' &&
              (skills.length || sandbox || specOff || mcp || closes ? (
                <>
                  {agentShown && (
                    <PanelSection label="Agent">
                      <AgentChoices
                        session={session}
                        agents={agents}
                        error={agentsError}
                        reason={agentReason}
                        onChange={onAgent}
                      />
                    </PanelSection>
                  )}
                  {sandbox && (
                    <PanelSection label="Sandbox">
                      <p className="text-ui text-ink">{sandbox}</p>
                    </PanelSection>
                  )}
                  {skills.length > 0 && (
                    <PanelSection label="Skills" meta={`${skills.length} loaded`}>
                      <LoadedSkills skills={skills} />
                    </PanelSection>
                  )}
                  {spec && specOff && <SpecOffers control={spec} off={specOff} onAgain={() => setPressed(offersKey)} />}
                  {(mcp || closes) && (
                    <Connection
                      onMcp={mcp ? () => leave(() => setMcpOpen(true)) : undefined}
                      onClose={closes ? () => leave(() => actions.close(session.id)) : undefined}
                      busy={!!actions.busy[session.id]}
                    />
                  )}
                </>
              ) : (
                <AgentChoices
                  session={session}
                  agents={agents}
                  error={agentsError}
                  reason={agentReason}
                  onChange={onAgent}
                />
              ))}
            {tab === 'style' && onStyle && (
              <StyleChoices
                settings={settings}
                builtin={builtin}
                chosen={session.output_style ?? ''}
                reason={styleReason}
                onChange={onStyle}
              />
            )}
            {tab === 'skills' && onSkills && (
              <SkillChoices
                projectId={session.project_id}
                value={session.skills}
                thread
                reason={styleReason}
                onChange={onSkills}
              />
            )}
          </>
        )}
      </Tabs.Panel>
      {!sheet && (
        <PanelFoot>
          {tools.length > 1 && (
            <span className="flex items-center gap-1.5">
              <Key>←</Key>
              <Key>→</Key>switch tab
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <Key>Esc</Key>close
          </span>
        </PanelFoot>
      )}
    </Tabs.Root>
  );

  return (
    <>
      {children({ tools, agent, open: show, anchor: setAnchor })}
      {reader && tab && (
        <AnchoredReader
          id={id}
          open={reader.open}
          sheet={sheet}
          anchor={anchor}
          side="top"
          label="Tools"
          className="w-[480px]"
          initialFocus={activeTab}
          finalFocus={() => anchor}
          onClose={close}
          onClosed={closed}
        >
          {body}
        </AnchoredReader>
      )}
      {servers && (
        <servers.McpTaskDialog sessionId={session.id} snapshot={session.mcp_status} onClose={() => setMcpOpen(false)} />
      )}
    </>
  );
}

/** The Agent tab's last rows: the MCP servers this Thread sees, and Close conversation, which asks first. */
function Connection({ onMcp, onClose, busy }: Readonly<{ onMcp?: () => void; onClose?: () => void; busy: boolean }>) {
  return (
    <PanelSection label="Connection">
      <div className="flex flex-wrap gap-2 pointer-coarse:gap-y-4">
        {onMcp && (
          <Button variant="secondary" size="sm" onClick={onMcp}>
            <Plug />
            MCP servers…
          </Button>
        )}
        {onClose && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            <PowerOff />
            Close conversation…
          </Button>
        )}
      </div>
      {onClose && (
        <p className="text-caption text-muted">
          Disconnects Copilot and keeps everything. Your next message opens it again.
        </p>
      )}
    </PanelSection>
  );
}

/** The Agent tab's last section: the Spec Kit and OpenSpec offers turned off for this Thread or its Project, each with Offer again. */
function SpecOffers({
  control,
  off,
  onAgain,
}: Readonly<{
  control: SpecControl;
  off: NonNullable<ReturnType<typeof specTurnedOff>>;
  /** Before an Offer again: the row it is on will go away. */
  onAgain: () => void;
}>) {
  const rows = [
    ...(off.thread
      ? [
          {
            title: `${off.thread} in this thread`,
            reason: 'Declined: you chose Not now',
            again: control.reoffer,
          },
        ]
      : []),
    ...(off.project
      ? [
          {
            title: `Setup offer · ${control.projectName}`,
            reason: 'Hidden: you chose Not in this Project',
            again: control.offerSetup,
          },
        ]
      : []),
  ];
  return (
    <PanelSection label="Spec Kit and OpenSpec">
      {rows.map((r) => (
        <div key={r.title} className="flex min-w-0 items-center gap-2 rounded-md bg-fill px-2.5 py-2">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-ui font-medium text-ink">{r.title}</span>
            <span className="text-caption text-muted">{r.reason}</span>
          </div>
          {/* Not disabled while busy: a focused button that disables loses its focus. */}
          <Button
            size="sm"
            variant="secondary"
            data-spec-offer-again=""
            aria-label={`Offer ${r.title} again`}
            onClick={() => {
              if (control.busy) return;
              onAgain();
              void r.again();
            }}
          >
            Offer again
          </Button>
        </div>
      ))}
      {control.error && (
        <p role="alert" className="text-caption text-error">
          {control.error}
        </p>
      )}
    </PanelSection>
  );
}

/**
 * A subagent's tab in its read-only Tools: what it used; what kind of agent it is, with Copy agent ID; and, with more
 * than one, its runs, each scrolling the transcript to its first item (paging older history in) and closing Tools (`onRun`).
 */
function SubagentTab({ subagent: s, tab, onRun }: Readonly<{ subagent: Subagent; tab: Tool; onRun: () => void }>) {
  const actions = useActions();
  const [copied, copy] = useCopied();
  if (tab === 'agent') {
    const runs = runLines(s);
    return (
      <>
        <PanelSection
          label="Agent"
          action={
            <Button size="sm" variant="subtle" className="text-body" onClick={() => copy(s.id)}>
              <Copy aria-hidden="true" className="text-muted" />
              {copied ? 'Copied' : 'Copy agent ID'}
            </Button>
          }
        >
          <Counts
            rows={[
              ['Name', s.name || 'Subagent'],
              ['Type', s.type || 'Not reported'],
              ['Description', s.description || '—'],
            ]}
          />
        </PanelSection>
        {runs.length > 0 && (
          <PanelSection label="Runs" meta={`${runs.length}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              {runs.map((r, i) => (
                <span key={i} className="contents">
                  {r.gapBefore && <span className="text-meta text-muted">Earlier runs not kept · latest runs</span>}
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={!r.started_at}
                    title={
                      r.started_at
                        ? `${r.trigger} · ${clockTime(r.started_at)}`
                        : 'When this run started was not recorded, so it cannot be found in the transcript.'
                    }
                    className="rounded-full px-2 text-meta font-normal tabular-nums pointer-coarse:min-h-11"
                    onClick={() => {
                      actions?.seek({ agent: s.id, time: r.started_at!, first: i === 0, running: r.running });
                      onRun();
                    }}
                  >
                    {/* One flex item, so the words keep their own spaces. */}
                    <span>
                      {r.n === null ? 'Run' : `Run ${r.n}`} · <span className={PART_TONE[r.tone]}>{r.outcome}</span>
                    </span>
                  </Button>
                </span>
              ))}
            </div>
          </PanelSection>
        )}
      </>
    );
  }
  // eslint-disable-next-line react/purity -- A running subagent's time is measured to now, on each render.
  const took = s.started_at ? duration(s.started_at, s.ended_at ?? new Date().toISOString()) : '';
  return (
    <PanelSection label="This subagent">
      <div className="grid grid-cols-2 gap-2">
        <Tile
          label="Tokens"
          value={s.tokens ? <Num value={s.tokens} /> : '—'}
          sub="in and out, over all its runs"
          muted={!s.tokens}
        />
        <Tile label="Tool calls" value={s.tool_calls ? String(s.tool_calls) : '—'} muted={!s.tool_calls} />
        <Tile label="Time" value={took || '—'} sub={s.status === 'running' ? 'so far' : undefined} muted={!took} />
        <Tile label="Runs" value={String(Math.max(1, s.runs?.length ?? 0))} />
      </div>
      <p className="mt-2 text-caption text-muted">
        AI credits are counted for the thread as a whole, not per subagent.
      </p>
    </PanelSection>
  );
}
