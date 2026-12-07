import { useState, type FormEvent } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, modelCatalog, resolveTaskDefaults } from '../../api';
import { effortLabel, modelChoices } from '../../lib/models';
import { Field, choiceLabel } from '../TaskDefaults';
import { Note, useApp } from '../common';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Select } from '../ui/select';

export function RunNowDialog({
  open,
  onClose,
  onClosed,
  onStarted,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  onStarted: (threadId: string) => void;
}>) {
  const api = useApi();
  const { meta, settings } = useApp();
  const defaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
  const providers = meta?.providers ?? [];

  const [providerName, setProviderName] = useState(defaults?.provider ?? providers[0]?.name ?? '');
  const [model, setModel] = useState(defaults?.model ?? '');
  const [effort, setEffort] = useState(defaults?.effort ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveProvider = providers.some((p) => p.name === providerName)
    ? providerName
    : (defaults?.provider ?? providers[0]?.name ?? '');
  const catalog = modelCatalog(meta, effectiveProvider);
  const choices = modelChoices(catalog, settings.hidden_models?.[effectiveProvider], model);
  const effectiveModel = choices.some((c) => c.model.id === model) ? model : (choices[0]?.model.id ?? '');
  const selectedModel = catalog.find((m) => m.id === effectiveModel);
  const efforts = selectedModel?.efforts ?? [];
  const effectiveEffort = efforts.includes(effort) ? effort : '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!effectiveProvider || !effectiveModel || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.startMindMapRun({
        provider: effectiveProvider,
        model: effectiveModel,
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
      });
      onClose();
      onStarted(res.thread_id);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onClosed={() => {
        setError(null);
        onClosed?.();
      }}
      title="Run mind map"
      description="Starts a thread in UAM to extract and update your concepts with the provider and model you pick."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="mindmap-run-form"
            variant="primary"
            loading={busy}
            disabled={!effectiveProvider || !effectiveModel}
          >
            Start run
          </Button>
        </>
      }
    >
      <form id="mindmap-run-form" className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        {providers.length === 0 ? (
          <Note>No providers are available yet.</Note>
        ) : (
          <>
            <Field id="mindmap-provider" label="Provider">
              <Select
                id="mindmap-provider"
                value={effectiveProvider}
                disabled={busy}
                items={providers.map((p) => ({
                  value: p.name,
                  label: p.display_name || p.name,
                  disabled: !p.available,
                }))}
                onValueChange={(nextProvider) => {
                  setProviderName(nextProvider);
                  const nextChoices = modelChoices(
                    modelCatalog(meta, nextProvider),
                    settings.hidden_models?.[nextProvider],
                    '',
                  );
                  setModel(nextChoices[0]?.model.id ?? '');
                  setEffort('');
                }}
              />
            </Field>
            <Field id="mindmap-model" label="Model">
              <Select
                id="mindmap-model"
                value={effectiveModel}
                disabled={busy || choices.length === 0}
                items={
                  choices.length > 0
                    ? choices.map(({ model: m, note }) => ({
                        value: m.id,
                        label: choiceLabel(m.name || m.id, note),
                        hidden: !!note,
                      }))
                    : [{ value: '', label: 'No models offered', hidden: true }]
                }
                onValueChange={(nextModel) => {
                  setModel(nextModel);
                  const next = catalog.find((m) => m.id === nextModel);
                  setEffort((cur) => (next?.efforts?.includes(cur) ? cur : ''));
                }}
              />
            </Field>
            {efforts.length > 0 && (
              <Field id="mindmap-effort" label="Effort">
                <Select
                  id="mindmap-effort"
                  value={effectiveEffort}
                  disabled={busy}
                  items={[
                    { value: '', label: 'Default' },
                    ...efforts.map((lv) => ({ value: lv, label: effortLabel(lv) })),
                  ]}
                  onValueChange={(nextEffort) => setEffort(nextEffort ?? '')}
                />
              </Field>
            )}
          </>
        )}
        {error && (
          <Note tone="error" role="alert">
            {error}
          </Note>
        )}
      </form>
    </Dialog>
  );
}
