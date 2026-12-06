import { Note } from '../common';
import { Field } from '../TaskDefaults';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { TextArea } from './DocumentViewer';
import { HOOK_EVENTS, HOOK_MATCHERS, type DraftFieldProps } from './model';

export function HookPrimaryFields({ prefix, draft, busy, locked, change }: Readonly<DraftFieldProps>) {
  return (
    <>
      <Field id={`${prefix}-event`} label="Event">
        <Select
          id={`${prefix}-event`}
          value={draft.event}
          disabled={busy || locked}
          items={HOOK_EVENTS.map((value) => ({ value, label: value }))}
          onValueChange={(event) => change({ event })}
        />
      </Field>
      {draft.hookType === 'http' ? (
        <Field
          id={`${prefix}-url`}
          label="Webhook URL"
          hint="Receives a POST with the hook event. HTTPS is required for permission events or header environment variables."
        >
          <Input
            id={`${prefix}-url`}
            type="url"
            required
            pattern={
              draft.allowedEnv.trim() || ['preToolUse', 'permissionRequest'].includes(draft.event)
                ? 'https://.+'
                : 'https?://.+'
            }
            value={draft.url}
            disabled={busy || locked}
            onChange={(e) => change({ url: e.target.value })}
          />
        </Field>
      ) : draft.execution === 'exec' ? (
        <Field id={`${prefix}-exec`} label="Executable" hint="Runs directly without shell expansion.">
          <Input
            id={`${prefix}-exec`}
            required
            value={draft.executable}
            disabled={busy || locked}
            onChange={(e) => change({ executable: e.target.value })}
          />
        </Field>
      ) : (
        <Field id={`${prefix}-bash`} label="Bash command" hint="Runs on Linux and macOS as the service user.">
          <TextArea
            id={`${prefix}-bash`}
            rows={3}
            disabled={busy || locked}
            value={draft.bash}
            required={!draft.powershell.trim() && !draft.command.trim()}
            onChange={(e) => change({ bash: e.target.value })}
          />
        </Field>
      )}
    </>
  );
}

export function HookAdvancedFields({ prefix, draft, busy, locked, change }: Readonly<DraftFieldProps>) {
  return (
    <>
      <Field id={`${prefix}-type`} label="Hook type">
        <Select
          id={`${prefix}-type`}
          value={draft.hookType}
          disabled={busy || locked}
          items={[
            { value: 'command', label: 'Command' },
            { value: 'http', label: 'HTTP request' },
          ]}
          onValueChange={(hookType) => change({ hookType })}
        />
      </Field>
      {draft.hookType === 'command' ? (
        <>
          <Field id={`${prefix}-execution`} label="Command mode">
            <Select
              id={`${prefix}-execution`}
              value={draft.execution}
              disabled={busy || locked}
              items={[
                { value: 'shell', label: 'Shell commands' },
                { value: 'exec', label: 'Direct executable' },
              ]}
              onValueChange={(execution) => change({ execution })}
            />
          </Field>
          {draft.execution === 'shell' ? (
            <>
              <Field id={`${prefix}-powershell`} label="PowerShell command" hint="Runs on Windows.">
                <TextArea
                  id={`${prefix}-powershell`}
                  rows={3}
                  disabled={busy || locked}
                  value={draft.powershell}
                  onChange={(e) => change({ powershell: e.target.value })}
                />
              </Field>
              <Field
                id={`${prefix}-command`}
                label="Fallback command"
                hint="Used on either platform when its Bash or PowerShell command is absent."
              >
                <TextArea
                  id={`${prefix}-command`}
                  rows={3}
                  disabled={busy || locked}
                  value={draft.command}
                  onChange={(e) => change({ command: e.target.value })}
                />
              </Field>
            </>
          ) : (
            <Field
              id={`${prefix}-args`}
              label="Executable arguments (optional JSON)"
              hint="A JSON array of strings, passed without shell interpretation."
            >
              <TextArea
                id={`${prefix}-args`}
                rows={3}
                value={draft.args}
                placeholder={'["--check", "file name"]'}
                disabled={busy || locked}
                onChange={(e) => change({ args: e.target.value })}
              />
            </Field>
          )}
          <Field id={`${prefix}-cwd`} label="Working folder (optional)">
            <Input
              id={`${prefix}-cwd`}
              value={draft.cwd}
              disabled={busy || locked}
              onChange={(e) => change({ cwd: e.target.value })}
            />
          </Field>
          <Field
            id={`${prefix}-env`}
            label="Environment variables (optional JSON)"
            hint="Values are stored in the native hook file and visible to anyone signed in. Use variable references instead of credentials."
          >
            <TextArea
              id={`${prefix}-env`}
              rows={3}
              placeholder={'{"LOG_LEVEL": "info"}'}
              value={draft.env}
              disabled={busy || locked}
              onChange={(e) => change({ env: e.target.value })}
            />
          </Field>
        </>
      ) : (
        <>
          <Field
            id={`${prefix}-headers`}
            label="HTTP headers (optional JSON)"
            hint="Use environment variable references for credentials."
          >
            <TextArea
              id={`${prefix}-headers`}
              rows={3}
              value={draft.headers}
              disabled={busy || locked}
              onChange={(e) => change({ headers: e.target.value })}
            />
          </Field>
          <Field id={`${prefix}-allowed-env`} label="Header environment variables (one per line)">
            <TextArea
              id={`${prefix}-allowed-env`}
              rows={3}
              value={draft.allowedEnv}
              disabled={busy || locked}
              onChange={(e) => change({ allowedEnv: e.target.value })}
            />
          </Field>
          <Note>
            Copilot accepts HTTPS by default. Localhost HTTP also needs COPILOT_HOOK_ALLOW_LOCALHOST=1 on the service.
          </Note>
        </>
      )}
      <Note>
        Only the selected hook type and command mode are saved. Switching modes keeps your other inputs for switching
        back.
      </Note>
      <Field id={`${prefix}-timeout`} label="Timeout (seconds)" hint="Leave empty for Copilot's 30-second default.">
        <Input
          id={`${prefix}-timeout`}
          type="number"
          min="1"
          placeholder="30"
          value={draft.timeout}
          disabled={busy || locked}
          onChange={(e) => change({ timeout: e.target.value })}
        />
      </Field>
      {HOOK_MATCHERS[draft.event] && (
        <Field
          id={`${prefix}-matcher`}
          label="Event matcher (optional regex)"
          hint={`Matches the complete ${HOOK_MATCHERS[draft.event]} value. Leave empty for all events.`}
        >
          <Input
            id={`${prefix}-matcher`}
            value={draft.matcher}
            disabled={busy || locked}
            onChange={(e) => change({ matcher: e.target.value })}
          />
        </Field>
      )}
      <label htmlFor={`${prefix}-disable-hooks`} className="flex items-center gap-2 text-ui">
        <Checkbox
          id={`${prefix}-disable-hooks`}
          checked={draft.disableHooks}
          disabled={busy || locked}
          onCheckedChange={(disableHooks) => change({ disableHooks })}
        />
        Disable hooks in this file
      </label>
      <Note>
        Prompt hooks require a new interactive Copilot CLI session. They can be kept in the full document, but are not
        guaranteed to run in UAM.
      </Note>
    </>
  );
}
