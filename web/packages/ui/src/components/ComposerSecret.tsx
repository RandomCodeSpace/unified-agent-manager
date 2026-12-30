import { InputGroup, Note, TextInput } from '@nodaic/ui';
import { Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Interaction, SecretRequest } from '../api';
import { COARSE } from './composer/shared';
import { Button } from './ui/button';

/** What the send button does with the value: it names who gets it. */
export function secretAction(secret: SecretRequest): string {
  if (secret.input === 'confirm') return 'Answer yes';
  return secret.program ? `Send to ${secret.program}` : 'Run with secret';
}

/**
 * A command that waits for a password or a token, on the composer in place of the message box (owner, 2026-12-22,
 * mock B). The value has a field of its own: the message box keeps its text in the tab's storage and can turn an
 * unsent answer into a message to the agent. The exact command shows first, because the command can use the value.
 */
export function ComposerSecret({
  interaction,
  secret,
  value,
  disabled,
  onChange,
}: Readonly<{
  interaction: Interaction;
  secret: SecretRequest;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  const [shown, setShown] = useState(false);
  const [more, setMore] = useState(false);
  const end = useCallback((el: HTMLElement | null) => {
    if (!el?.parentElement) return;
    const observer = new IntersectionObserver(([entry]) => setMore(!entry.isIntersecting), { root: el.parentElement });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const input = useRef<HTMLInputElement>(null);
  const masked = secret.input === 'secret';
  const confirm = secret.input === 'confirm';
  // The message box it replaces gave up the focus; on a touch screen the keyboard would cover the command.
  useEffect(() => {
    if (window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    if (!active || active === document.body) input.current?.focus();
  }, []);
  const label = secret.name || (masked ? 'Password' : 'Answer');
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <span className="text-caption text-muted">{secret.program ? `${secret.program} asks` : 'The agent asks'}</span>
        {/* A program's prompt and the agent's reason: plain text, never markdown. */}
        <p className="max-h-24 overflow-y-auto text-title whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">
          {interaction.questions?.[0]?.text || interaction.title}
        </p>
      </div>
      <Note tone="neutral">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span className="shrink-0 text-caption text-muted">
            Runs once
            {secret.name && (
              <>
                {' with '}
                <code className="font-mono font-semibold text-ink">{secret.name}</code>
              </>
            )}
          </span>
          <code
            title={secret.cwd ? `In ${secret.cwd}` : undefined}
            className="max-h-[min(160px,24dvh)] min-w-0 overflow-y-auto font-mono text-caption whitespace-pre-wrap [overflow-wrap:anywhere] text-ink"
          >
            {secret.command}
            <span ref={end} />
          </code>
          {more && (
            <span className="w-full text-caption font-semibold text-ink">More of the command below: scroll it</span>
          )}
        </div>
      </Note>
      {!confirm && (
        <InputGroup
          start={<KeyRound aria-hidden="true" className="size-3.5" />}
          end={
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
          }
        >
          <TextInput
            ref={input}
            id="composer-secret"
            type={masked && !shown ? 'password' : 'text'}
            aria-label={label}
            aria-describedby="composer-secret-note"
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
      <p id="composer-secret-note" className="flex items-start gap-1.5 text-caption text-muted">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        {masked
          ? 'Hidden from the agent and not saved. This command can use it, so check it first.'
          : 'Goes to this command only, not to the agent. Check the command first.'}
      </p>
    </div>
  );
}
