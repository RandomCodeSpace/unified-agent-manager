// The forms with no question of the agent: a plan, a value for a command, a link, the owner's browser and their computer.
import { Card, CodeBlock, DescriptionList, InfoTip, InputGroup, Link, ScrollArea, Text, TextInput } from '@nodaic/ui';
import { Eye, EyeOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../ApiContext';
import type { Interaction, PlanReview, SecretRequest } from '../../api';
import { hostKey, isTitle } from '../../lib/requests';
import { Markdown, Note } from '../common';
import { PLAN_ACTION_LABEL, ReadPlan } from '../Plan';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Left } from '../ui/left';
import { Select } from '../ui/select';
import { Since } from '../ui/since';
import { Choices } from './Choices';

export function PlanBody({
  plan,
  sessionId,
  planVersion,
  chosen,
  disabled,
  labelId,
  onChoose,
}: Readonly<{
  plan: PlanReview;
  sessionId: string;
  planVersion?: number;
  chosen: string[];
  disabled: boolean;
  labelId: string;
  onChoose: (choices: string[]) => void;
}>) {
  const { summary, content, truncated, actions = [] } = plan;
  const reader = <ReadPlan key={plan.request_id} plan={plan} sessionId={sessionId} planVersion={planVersion} />;
  return (
    <>
      {/* The head has its first line. A long one scrolls by itself, so that the actions below it stay near. */}
      {!!summary && !isTitle(summary) && (
        <ScrollArea label="Summary" fade more className="max-h-24">
          <Text className="whitespace-pre-line">{summary}</Text>
        </ScrollArea>
      )}
      {content ? (
        <Card title="The plan" aside={reader}>
          <ScrollArea label="The plan" fade more className="max-h-40">
            <Markdown text={content} />
          </ScrollArea>
        </Card>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {reader}
          {!summary && <Text tone="neutral">Choose how to continue, or send feedback to revise the plan.</Text>}
        </div>
      )}
      {truncated && <Note tone="warn">The plan is shortened. Send feedback to request a smaller plan.</Note>}
      {actions.length > 0 && (
        <Choices
          name={`plan-${plan.request_id}`}
          choices={actions}
          labels={PLAN_ACTION_LABEL}
          chosen={chosen}
          onChoose={onChoose}
          aria-labelledby={labelId}
          disabled={disabled || !!truncated}
        />
      )}
    </>
  );
}

/**
 * A command that waits for a password or a token (owner, 2026-12-22, mock B). The value has a field of its own: the message
 * field keeps its text in the tab's storage and can turn an unsent answer into a message to the agent. The exact command
 * shows, because the command can use the value.
 */
export function SecretBody({
  interaction,
  secret,
  value,
  disabled,
  note,
  onChange,
  remember,
  onRemember,
}: Readonly<{
  interaction: Interaction;
  secret: SecretRequest;
  value: string;
  disabled: boolean;
  /** Who sees the value: the foot says it too. */
  note: string;
  onChange: (value: string) => void;
  /** Whether UAM remembers the value, and for how many minutes this command then runs without a question. */
  remember: { keep: boolean; quiet: number };
  onRemember: (next: { keep?: boolean; quiet?: number }) => void;
}>) {
  const api = useApi();
  const [shown, setShown] = useState(false);
  const masked = secret.input === 'secret';
  // A program's prompt and the agent's reason: plain text, never Markdown.
  const text = interaction.questions?.[0]?.text ?? '';
  const host = hostKey(text);
  const words = host ? host.more : secret.name || text.trim().includes('\n') ? text : '';
  /** UAM remembers the value: it goes, unless the owner types another one. The browser has only the dots. */
  const saved = value ? undefined : secret.saved;
  const label = secret.name || (masked ? 'Password' : 'Answer');
  return (
    <>
      {host && (
        <DescriptionList
          compact
          items={[
            { key: 'server', label: 'Server', value: <code className="font-mono">{host.server}</code> },
            { key: 'key', label: `${host.kind} key`, value: <code className="font-mono">{host.key}</code> },
          ]}
        />
      )}
      {words && <Text className="whitespace-pre-wrap [overflow-wrap:anywhere]">{words}</Text>}
      {secret.another && <Note tone="warn">The agent says that the saved value does not work. Give another one.</Note>}
      {saved?.used_at && Date.parse(interaction.time) - Date.parse(saved.used_at) < AGAIN_MS && (
        <Note tone="warn">
          This command already used the saved value (<Since at={saved.used_at} />
          ). If it failed, type another one.
        </Note>
      )}
      <div title={secret.cwd && `In ${secret.cwd}`}>
        <CodeBlock translate="no" variant="quiet" copy="none" wrap label="Command" code={secret.command} />
      </div>
      {secret.input !== 'confirm' && (
        <InputGroup
          className="max-w-110"
          end={
            saved ? (
              <>
                <Text as="span" size="s" tone="neutral" className="whitespace-nowrap">
                  saved, <Left until={saved.until} />
                </Text>
                <Button
                  size="icon"
                  variant="ghost"
                  tone="neutral"
                  aria-label="Forget the saved value"
                  disabled={disabled}
                  onClick={() => void api.forgetSecret(saved.id).catch(() => {})}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </>
            ) : (
              masked && (
                <Button
                  size="icon"
                  variant="ghost"
                  tone="neutral"
                  aria-label={shown ? 'Hide the value' : 'Show the value'}
                  aria-pressed={shown}
                  disabled={disabled}
                  onClick={() => setShown((s) => !s)}
                >
                  {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </Button>
              )
            )
          }
        >
          <TextInput
            id="composer-secret"
            type={masked && !shown ? 'password' : 'text'}
            aria-label={label}
            aria-description={saved ? `Saved. Type to use another value. ${note}` : note}
            placeholder={saved ? '••••••••••••' : label}
            // Not a sign-in to UAM: a browser must neither fill it nor offer to save it.
            autoComplete={masked ? 'one-time-code' : 'off'}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore=""
            data-lpignore="true"
            data-bwignore="true"
            data-protonpass-ignore="true"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              // This Enter picks a candidate of an input method; the value is not complete.
              if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
            }}
          />
        </InputGroup>
      )}
      {secret.input !== 'confirm' && (
        <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
          {!saved && (
            <span className="flex items-center gap-1">
              <Checkbox checked={remember.keep} disabled={disabled} onCheckedChange={(keep) => onRemember({ keep })}>
                Remember for 24 hours
              </Checkbox>
              <InfoTip label="what UAM remembers">
                Only in the memory of UAM, for this project: a restart forgets it. Settings, Access, shows all saved
                values.
              </InfoTip>
            </span>
          )}
          {(saved || remember.keep) && !secret.inexact && (
            <span className="flex items-center gap-1">
              <Select
                aria-label="When this command asks"
                value={String(remember.quiet)}
                disabled={disabled}
                items={QUIET}
                onValueChange={(quiet) => onRemember({ quiet: Number(quiet) })}
              />
              <InfoTip label="when this command asks">
                In that time only this same command, in this thread, runs without asking you. The agent can change the
                files that it runs. A failed command asks again.
              </InfoTip>
            </span>
          )}
        </div>
      )}
    </>
  );
}

const QUIET = [
  { value: '0', label: 'Ask each time' },
  { value: '60', label: 'Do not ask for 1 hour' },
  { value: '240', label: 'Do not ask for 4 hours' },
  { value: '1440', label: 'Do not ask for 24 hours' },
];

/** A saved value that the same command got this short ago can be wrong, as it asks again. */
const AGAIN_MS = 10 * 60_000;

/** A link of a server, for the owner to open; only an https one, as the service sends it. */
export function LinkBody({ url, doneLabel = 'Done' }: Readonly<{ url?: string; doneLabel?: string }>) {
  if (!url?.startsWith('https://')) return null;
  return (
    <>
      <Link href={url} target="_blank" rel="noopener noreferrer" className="self-start break-all">
        {url}
      </Link>
      <Text size="s" tone="neutral">
        UAM does not open this link. Open it yourself, then choose {doneLabel}.
      </Text>
    </>
  );
}
