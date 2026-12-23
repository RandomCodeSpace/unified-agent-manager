import { useId, useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, type Backups } from '../../../api';
import { backupSize, countsText, jobActive, passphraseProblem, PASSPHRASE_MIN } from '../../../lib/backups';
import { Note } from '../../common';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Heading } from './parts';

/** Make a backup: what goes in, the two options, and the passphrase when keys and tokens go in too. */
export function MakeBackup({ data, refresh }: Readonly<{ data: Backups; refresh: () => Promise<void> }>) {
  const api = useApi();
  const id = useId();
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
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Heading>Make a backup</Heading>
          <p className="text-caption text-muted">
            {countsText(e, ', ')}, settings, daily usage totals and SDD org files.
          </p>
          <p className="text-caption text-muted">
            Copilot session folders can hold secrets from conversations. The passphrase covers only keys and tokens.
          </p>
        </div>
        <Button
          variant="primary"
          loading={busy}
          disabled={jobActive(data.running) || !!problem}
          onClick={() => void make()}
        >
          Make backup
        </Button>
      </div>
      <label htmlFor="backup-usage" className="flex items-start gap-3">
        <Checkbox
          id="backup-usage"
          className="mt-0.5"
          checked={usage}
          onCheckedChange={setUsage}
          aria-describedby={`${id}-usage`}
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-ui text-ink">Include the detailed usage database</span>
          <span id={`${id}-usage`} className="text-caption text-muted">
            Every request since the first install. Adds about {backupSize(e.usage_detail_bytes)} to the file.
          </span>
        </span>
      </label>
      <label htmlFor="backup-keys" className="flex items-start gap-3">
        <Checkbox
          id="backup-keys"
          className="mt-0.5"
          checked={keys}
          onCheckedChange={(on) => {
            setKeys(on);
            if (on) return;
            setPassphrase('');
            setConfirm('');
          }}
          aria-describedby={`${id}-keys`}
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-ui text-ink">Include keys and tokens</span>
          <span id={`${id}-keys`} className="text-caption text-muted">
            Custom provider keys, GitLab tokens, the alert address and MCP server settings, encrypted with a passphrase
            you choose.
          </span>
        </span>
      </label>
      {keys && (
        <div className="flex flex-col gap-2 pl-7">
          <label htmlFor={`${id}-pass`} className="flex flex-col gap-1 text-caption text-muted">
            Passphrase
            <Input
              id={`${id}-pass`}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={`At least ${PASSPHRASE_MIN} characters`}
              value={passphrase}
              onChange={(ev) => setPassphrase(ev.target.value)}
            />
          </label>
          <label htmlFor={`${id}-confirm`} className="flex flex-col gap-1 text-caption text-muted">
            Confirm passphrase
            <Input
              id={`${id}-confirm`}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              aria-invalid={!!shownProblem || undefined}
              value={confirm}
              onChange={(ev) => setConfirm(ev.target.value)}
            />
          </label>
          {shownProblem && (
            <Note tone="error" role="alert">
              {shownProblem}
            </Note>
          )}
          <Note tone="warn">UAM cannot recover this passphrase.</Note>
        </div>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </div>
  );
}
