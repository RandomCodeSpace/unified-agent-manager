import { Popover } from '@nodaic/ui';
import { Bot, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { PROVIDER_STYLE, type SessionDetail, type SessionSummary } from '../../api';
import { plural } from '../../lib/plural';
import { StyleChoices } from '../OutputStyles';
import { SkillChoices } from '../SkillChoices';
import { AgentChoices, useTaskAgents } from '../TaskAgent';
import { NewBudget } from '../Budget';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { PanelSection } from '../ui/panel';
import { Tip } from '../ui/tooltip';

/**
 * Who does the work of a new Thread, and within which limits, in one menu: its agent, the style of the answers, its
 * skills and its budget. The style and the skills stay as they are once it has started.
 */
export function StartAgent({
  session,
  onChange,
}: Readonly<{ session: SessionDetail; onChange: (change: Partial<SessionSummary>) => void }>) {
  const { settings, meta } = useApp();
  const [open, setOpen] = useState(false);
  // Read again at each opening, so that an agent added since is there.
  const { agents, error } = useTaskAgents(session, !!session.capabilities.custom_agents, open);
  const { agent = '', output_style: style, skills, budget } = session;
  const own = agents?.find((a) => a.id === agent);
  const builtin = meta?.output_styles ?? [];
  const name = agent ? own?.display_name || own?.name || agent : 'Default agent';
  const more = [
    style && (style === PROVIDER_STYLE ? "Copilot's own style" : style),
    skills && (skills.length ? plural(skills.length, 'skill') : 'no skills'),
    budget && 'with a budget',
  ].filter(Boolean);
  const face = [name, ...more].join(', ');
  return (
    <Popover
      side="bottom"
      align="start"
      aria-label="Agent, style, skills and budget"
      open={open}
      onOpenChange={setOpen}
      className="w-[26rem] max-w-[calc(100vw-1.5rem)]"
      trigger={
        <Tip label={face} disabled={open || !more.length}>
          <Button size="sm" tone="neutral" aria-label={`Agent: ${face}`} className="min-w-0 shrink">
            <Bot aria-hidden="true" />
            <span className="max-w-64 truncate">
              {name}
              {more.length > 0 && <span className="text-muted">, {more.join(', ')}</span>}
            </span>
            <ChevronDown aria-hidden="true" className="!size-3 text-faint" />
          </Button>
        </Tip>
      }
    >
      <div className="flex max-h-[min(32rem,calc(100dvh-16rem))] flex-col gap-4 overflow-y-auto px-1.5 pb-1">
        {(agent || agents?.length || error) && (
          <PanelSection label="Agent">
            <AgentChoices
              session={session}
              agents={agents}
              error={error}
              onChange={(next) => onChange({ agent: next || undefined })}
            />
          </PanelSection>
        )}
        {(style || !!settings.output_styles?.length || builtin.length > 0) && (
          <PanelSection
            label="Style of the answers"
            info="Fixed when the thread starts. The project default is in Edit project."
          >
            <StyleChoices
              settings={settings}
              builtin={builtin}
              chosen={style ?? ''}
              onChange={(next) => onChange({ output_style: next })}
            />
          </PanelSection>
        )}
        <PanelSection
          label="Skills"
          info="UAM's own skills are always offered. A skill costs a request only its name. Fixed when the thread starts. The project default is in Edit project."
        >
          <SkillChoices projectId={session.project_id} value={skills} onChange={(next) => onChange({ skills: next })} />
        </PanelSection>
        <NewBudget
          session={session}
          // Held until the launch sets it; both limits zero is none.
          onBudget={({ credits, quota_percent }) =>
            onChange({ budget: credits || quota_percent ? { credits, quota_percent, spent: 0 } : undefined })
          }
        />
      </div>
    </Popover>
  );
}
