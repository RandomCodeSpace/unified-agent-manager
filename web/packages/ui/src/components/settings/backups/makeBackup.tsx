import { Field, SettingGroup } from '@nodaic/ui';
import { useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, type Backups } from '../../../api';
import { backupSize, countsText, jobActive, passphraseProblem, PASSPHRASE_MIN } from '../../../lib/backups';
import { Note } from '../../common';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Refusal } from '../parts';

/** Make a backup: what goes in, the two options, and the passphrase when keys and tokens go in too. */
export function MakeBackup({ data, refresh }: Readonly<{ data: Backups; refresh: () => Promise<void> }>) {
  const api = useApi();
  const [usage, setUsage] = useState(false);
  const [keys, setKeys] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = keys ? passphraseProblem(passphrase, confirm) : null;
  // Said only once both fields have something: an empty form is not wrong yet.
  const shownProblem = keys && passphrase && confirm ? problem : null;
  const e = data.estimate;

  async function make() {
    setBusy(true);
    setError(null);
    try {
      await api.makeBackup({ usage_detail: usage, ...(keys ? { passphrase } : {}) });
      setPassphrase('');
      setConfirm('');
      await refresh();
    } catch (err) {
      setError(`Could not make a backup: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingGroup
      title="Make a backup"
      detail={`${countsText(e, ', ')}, settings and daily usage totals.`}
      aside={
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={jobActive(data.running) || !!problem}
          onClick={() => void make()}
        >
          Make backup
        </Button>
      }
    >
      <div className="flex flex-col items-start gap-1 py-2">
        <Checkbox
          id="backup-usage"
          checked={usage}
          onCheckedChange={setUsage}
          help="Every request since the first installation."
        >
          Include the detailed usage database, about {backupSize(e.usage_detail_bytes)}
        </Checkbox>
        <Checkbox
          id="backup-keys"
          checked={keys}
          onCheckedChange={(on) => {
            setKeys(on);
            if (on) return;
            setPassphrase('');
            setConfirm('');
          }}
          help="Custom provider keys, GitLab tokens, the alert address and MCP server settings."
        >
          Include keys and tokens, encrypted with a passphrase
        </Checkbox>
        {keys && (
          <div className="grid w-full max-w-2xl grid-cols-1 items-start gap-3 pl-7 sm:grid-cols-2">
            <Field label="Passphrase" hint={`At least ${PASSPHRASE_MIN} characters. UAM cannot recover it.`}>
              <Input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={passphrase}
                onChange={(ev) => setPassphrase(ev.target.value)}
              />
            </Field>
            <Field label="Confirm passphrase" error={shownProblem ?? undefined}>
              <Input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={confirm}
                onChange={(ev) => setConfirm(ev.target.value)}
              />
            </Field>
          </div>
        )}
        {error && <Refusal text={error} />}
        <Note>
          The folders of the conversations can hold secrets. The passphrase protects only keys and tokens. The Copilot
          sign-in never leaves this machine.
        </Note>
      </div>
    </SettingGroup>
  );
}
