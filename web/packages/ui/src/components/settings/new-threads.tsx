// New threads: what a thread starts with in every project, the instructions for its agent, and the output styles.
import { Field, InlineForm, List, ListCell, ListItem, PlusIcon, SettingGroup } from '@nodaic/ui';
import { useState } from 'react';
import {
  DEFAULT_COMPACT_THRESHOLD,
  PROVIDER_LABEL,
  PROVIDER_STYLE,
  assistedUnavailable,
  type OutputStyle,
  type PermissionMode,
  type Settings,
  type TaskDefaults,
} from '../../api';
import { effortLabel, modelChoices } from '../../lib/models';
import { DEFAULT_AGENT_PROMPT } from '../../api/agent-prompt';
import { contextReason, effortReason } from '../Composer';
import { firstLine } from '../OutputStyles';
import { choiceLabel } from '../TaskDefaults';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import { Textarea } from '../ui/textarea';
import { Instructions } from './instructions';
import {
  CatalogError,
  Fault,
  ListGroup,
  Page,
  PageLists,
  RowAnswer,
  SettingRow,
  SwitchRow,
  type Catalog,
} from './parts';
import { useKept, useLeft, useRows } from './save';
import { COMPACT_THRESHOLDS, newThreadDefaults } from './names';

/** The limits of the service (output_style.go). */
const MAX_TEXT = 2000;
const MAX_NAME = 40;
const MAX_STYLES = 20;

const labelOf = (items: { value: string; label: string }[], value: string) =>
  items.find((item) => item.value === value)?.label;

/** The default model, effort and mode, once the defaults are known. */
export function newThreadsState(meta: Catalog, settings: Settings): string | undefined {
  const now = newThreadDefaults(meta, settings);
  if (!now) return undefined;
  const { value, model, modes } = now;
  return [model?.name ?? 'Provider default', effortLabel(value.effort), labelOf(modes, value.mode)]
    .filter(Boolean)
    .join(', ');
}

export function NewThreadsPage() {
  const { meta, metaError } = useApp();
  return (
    <Page ready={!!meta || !!metaError}>
      <CatalogError />
      <StartWith />
      <AgentInstructions />
      <PageLists
        label="Output styles"
        lists={[
          { id: 'styles', title: 'Output styles', content: <OutputStyles builtin={meta?.output_styles ?? []} /> },
        ]}
      />
    </Page>
  );
}

function StartWith() {
  const { settings, meta } = useApp();
  const { save } = useRows();
  const now = newThreadDefaults(meta, settings);
  const threshold = settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD;
  return (
    <SettingGroup
      split
      title="Start with"
      info="For all projects. The message field can still change each one before the first message."
    >
      {/* The model fields need the catalog; without it they are left out, never saved from a guess. */}
      {now && <Defaults {...now} saved={settings.task_defaults} />}
      <SettingRow
        id="compact-threshold"
        full
        title="Compact the conversation when its context reaches"
        help="Earlier keeps answers fast and cheap, but drops older detail sooner."
        more="A thread that is open now takes a change when it opens again."
      >
        <Select
          className="sm:w-56"
          value={String(threshold)}
          items={COMPACT_THRESHOLDS.map((n) => ({
            value: String(n),
            label: n === DEFAULT_COMPACT_THRESHOLD ? `${n}% (default)` : `${n}%`,
          }))}
          onValueChange={(v) =>
            void save('compact-threshold', {
              compact_threshold: Number(v) === DEFAULT_COMPACT_THRESHOLD ? null : Number(v),
            })
          }
        />
      </SettingRow>
      <SwitchRow
        id="open-issues"
        full
        title="Open issues on the new thread page"
        help="Lists the repository's open issues, and those assigned to you. UAM never writes to an issue."
        more="For a project with a GitHub or GitLab remote. The issues assigned to you come from all projects of GitLab, where you can also paste the link of an issue. Select one or more to start a thread from each. UAM reads a list only when it shows, with your account."
        on={!!settings.open_issues}
        patch={(open_issues) => ({ open_issues })}
      />
    </SettingGroup>
  );
}

/** The switch for UAM's own instructions, and their text while it is on. */
function AgentInstructions() {
  const { settings } = useApp();
  const { save } = useRows();
  return (
    <SettingGroup
      title="Instructions for the agent"
      info="For the main agent of each thread. A thread that is open now takes a change when it opens again."
    >
      <SwitchRow
        id="own-prompt"
        title="Use the instructions of UAM"
        help="A shorter text in place of Copilot's own working rules, so each request costs less."
        more="Your AGENTS.md files, the skills, the output style and Copilot's safety rules stay. Subagents keep Copilot's instructions."
        on={!!settings.own_prompt}
        patch={(own_prompt) => ({ own_prompt })}
      />
      {settings.own_prompt && (
        <SettingGroup>
          <Instructions
            id="agent-prompt"
            title="Instructions"
            long
            placeholder={DEFAULT_AGENT_PROMPT}
            saved={settings.agent_prompt ?? ''}
            onSave={(agent_prompt) => save('agent-prompt', { agent_prompt })}
          />
        </SettingGroup>
      )}
    </SettingGroup>
  );
}

/** Mode, model, effort and context size. A new model brings the effort and the context size that it can keep. */
function Defaults({
  value,
  chosen,
  catalog,
  model,
  modes,
  sizes,
  efforts,
  saved,
}: NonNullable<ReturnType<typeof newThreadDefaults>> & Readonly<{ saved?: TaskDefaults }>) {
  const { settings } = useApp();
  const { save } = useRows();
  const hiddenIds = settings.hidden_models?.[value.provider] ?? [];
  // The saved model gave way to another one here: it is hidden, or not offered any more.
  const other = saved?.provider === value.provider && saved.model !== value.model ? saved : undefined;
  const hidden = other && hiddenIds.includes(other.model) ? catalog.find((m) => m.id === other.model) : undefined;
  /**
   * A change of another field keeps a saved model that is only hidden, with its effort and context size. One that is no
   * longer offered gives way to the model that stands here, as the service refuses it.
   */
  const change = (id: string, next: Partial<TaskDefaults>) =>
    void save(id, {
      task_defaults: { ...(other && catalog.some((m) => m.id === other.model) ? other : value), ...next },
    });
  const waits = hidden ? 'Choose a model first.' : '';
  const noEffort = waits || effortReason(model);
  const noContext = waits || contextReason(model, !!chosen?.capabilities.context_size);
  const noAssisted = value.mode === 'assisted' ? assistedUnavailable(chosen) : '';
  return (
    <>
      <SettingRow
        id="new-threads-mode"
        title="Approval mode"
        help="Safe asks you before each command that is not known. Allow all never asks."
        fact={
          noAssisted && `Assisted is not available now (${noAssisted}): new threads start in Safe until it is offered.`
        }
      >
        <Segmented
          value={value.mode}
          onValueChange={(mode) => change('new-threads-mode', { mode: mode as PermissionMode })}
          items={modes}
        />
      </SettingRow>
      {hidden && (
        <Fault
          tone="warning"
          title={`You hid your default model, ${hidden.name}`}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void save('new-threads-model', {
                  hidden_models: {
                    ...settings.hidden_models,
                    [value.provider]: hiddenIds.filter((id) => id !== hidden.id),
                  },
                })
              }
            >
              Show it again
            </Button>
          }
        >
          New threads start on {model?.name ?? value.model} until you show it again or choose another model.
        </Fault>
      )}
      {catalog.length > 0 && (
        <SettingRow id="new-threads-model" title="Model">
          <Select
            className="sm:w-56"
            value={value.model}
            // Without a model the field asks for one. It is always in the list, hidden, so the field never loses the
            // item that it starts on.
            items={[
              { value: '', label: 'Choose a model', hidden: true },
              ...modelChoices(catalog, hiddenIds, value.model).map(({ model: m, note }) => ({
                value: m.id,
                label: choiceLabel(m.name, note),
                hidden: !!note,
              })),
            ]}
            onValueChange={(id) => {
              const next = catalog.find((m) => m.id === id);
              change('new-threads-model', {
                model: id,
                effort: next?.efforts?.includes(value.effort) ? value.effort : '',
                context_size: next?.context_sizes?.some((s) => s.id === value.context_size)
                  ? value.context_size
                  : 'default',
              });
            }}
          />
        </SettingRow>
      )}
      <SettingRow id="new-threads-effort" title="Effort" fact={noEffort}>
        <Select
          className="sm:w-56"
          value={value.effort}
          disabled={!!noEffort}
          items={efforts}
          onValueChange={(effort) => change('new-threads-effort', { effort: effort ?? '' })}
        />
      </SettingRow>
      <SettingRow id="new-threads-context" title="Context size" help="Long context may cost more." fact={noContext}>
        <Select
          className="sm:w-56"
          value={value.context_size || 'default'}
          disabled={!!noContext}
          items={sizes}
          onValueChange={(size) => change('new-threads-context', { context_size: size ?? 'default' })}
        />
      </SettingRow>
    </>
  );
}

const ID = 'output-styles';
interface StyleDraft extends OutputStyle {
  /** The saved name of the style; none for a new one. */
  original?: string;
}

/** Copilot's own style, the built-in ones and the owner's, with the default one. */
function OutputStyles({ builtin }: Readonly<{ builtin: readonly OutputStyle[] }>) {
  const { settings } = useApp();
  const { save, takeBack, waits, answerOf } = useRows();
  const own = settings.output_styles ?? [];
  const [draft, setDraft] = useKept<StyleDraft | null>(ID, null);
  /** The removed ones too, while their rows offer "Undo". */
  const [removed, setRemoved] = useState<{ style: OutputStyle; wasDefault: boolean }[]>([]);
  const { rows, leave, leftOf, forget } = useLeft(own.map((s) => s.name));
  const current = settings.output_style ?? '';
  const makeDefault = (name: string) => void save(`style ${name}`, { output_style: name });
  function remove(style: OutputStyle) {
    setRemoved([...removed.filter((r) => r.style.name !== style.name), { style, wasDefault: current === style.name }]);
    leave(style.name);
    void save(`style ${style.name}`, { output_styles: own.filter((s) => s !== style) }).then(
      (ok) => ok || forget(style.name),
    );
  }
  function putBack(style: OutputStyle) {
    const all = rows.flatMap((name) => (name === style.name ? style : (own.find((s) => s.name === name) ?? [])));
    forget(style.name);
    // The service forgets a default that goes.
    const wasDefault = removed.some((r) => r.style.name === style.name && r.wasDefault);
    void takeBack(`style ${style.name}`, { output_styles: all, ...(wasDefault ? { output_style: style.name } : {}) });
  }
  const isDefault = (name: string) =>
    current === name ? (
      <span className="px-2.5 text-caption text-muted">Default</span>
    ) : (
      <Button
        size="sm"
        variant="secondary"
        aria-label={`Make ${name || PROVIDER_LABEL} the default`}
        onClick={() => makeDefault(name)}
      >
        Make default
      </Button>
    );
  const form = draft && <StyleForm draft={draft} setDraft={setDraft} own={own} builtin={builtin} busy={waits(ID)} />;
  return (
    <ListGroup
      data-setting={ID}
      title="Output styles"
      info="How agents write their replies. A project or a thread can choose another one. A thread that has started keeps its style."
      aside={
        <Button
          size="sm"
          variant="secondary"
          disabled={!!draft || own.length >= MAX_STYLES}
          onClick={() => setDraft({ name: '', text: '' })}
        >
          <PlusIcon />
          Add style
        </Button>
      }
    >
      {draft && !draft.original && form}
      <SettingRow id="style " title={PROVIDER_LABEL} fact="No instructions from UAM">
        {isDefault('')}
      </SettingRow>
      {builtin.map((s) => (
        <SettingRow
          key={s.name}
          id={`style ${s.name}`}
          title={s.name}
          help={<span className="whitespace-pre-line">{s.text}</span>}
          fact="Built in"
        >
          {isDefault(s.name)}
        </SettingRow>
      ))}
      <List columns aria-label="Your output styles">
        {rows.map((name) => {
          const style = own.find((s) => s.name === name) ?? removed.find((r) => r.style.name === name)?.style;
          if (!style) return null;
          if (draft?.original === name)
            return (
              <ListItem key={name} title={null}>
                {form}
              </ListItem>
            );
          return (
            <ListItem
              key={name}
              title={name}
              gone={leftOf(name, () => putBack(style))}
              answer={answerOf(`style ${name}`)}
              cells={<ListCell width="s">{current === name ? 'Default' : ''}</ListCell>}
              actions={
                <>
                  {current !== name && isDefault(name)}
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Edit ${name}`}
                    disabled={!!draft}
                    onClick={() => setDraft({ ...style, original: name })}
                  >
                    Edit
                  </Button>
                  <Button size="sm" variant="secondary" aria-label={`Remove ${name}`} onClick={() => remove(style)}>
                    Remove
                  </Button>
                </>
              }
            >
              {firstLine(style.text)}
            </ListItem>
          );
        })}
      </List>
    </ListGroup>
  );
}

function StyleForm({
  draft: d,
  setDraft,
  own,
  builtin,
  busy,
}: Readonly<{
  draft: StyleDraft;
  setDraft: (draft: StyleDraft | null) => void;
  own: OutputStyle[];
  builtin: readonly OutputStyle[];
  busy: boolean;
}>) {
  const { save } = useRows();
  const { settings } = useApp();
  const name = d.name.trim();
  const text = d.text.trim();
  const taken = [PROVIDER_STYLE, ...[...builtin, ...own.filter((s) => s.name !== d.original)].map((s) => s.name)];
  const clash = taken.some((n) => n.toLowerCase() === name.toLowerCase());
  const close = () => setDraft(null);
  const saved = own.find((s) => s.name === d.original);
  function submit() {
    if (busy || !name || !text || clash) return;
    const style = { name, text };
    const patch = {
      output_styles: d.original ? own.map((s) => (s.name === d.original ? style : s)) : [...own, style],
      // The default is saved by its name.
      ...(d.original && settings.output_style === d.original ? { output_style: name } : {}),
    };
    void save(ID, patch, true).then((ok) => ok && close());
  }
  return (
    <InlineForm
      aria-label={d.original ? `Edit ${d.original}` : 'Add a style'}
      onCancel={() => name === (saved?.name ?? '') && text === (saved?.text ?? '') && close()}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      actions={
        <>
          <Button type="submit" variant="primary" loading={busy} disabled={!name || !text || clash}>
            Save style
          </Button>
          <Button variant="secondary" disabled={busy} onClick={close}>
            Cancel
          </Button>
        </>
      }
    >
      <Field label="Style name" error={clash ? 'Another style has this name.' : undefined}>
        <Input
          className="w-80 max-w-full"
          maxLength={MAX_NAME}
          readOnly={busy}
          value={d.name}
          onChange={(e) => setDraft({ ...d, name: e.target.value })}
        />
      </Field>
      <Field
        label="Style text"
        info="It takes the place of Copilot's own style instructions, so it costs only its own length in the context."
      >
        <Textarea
          rows={5}
          maxLength={MAX_TEXT}
          spellCheck={false}
          placeholder="Terse. Lead with the answer, then the evidence. No filler."
          readOnly={busy}
          value={d.text}
          onChange={(e) => setDraft({ ...d, text: e.target.value })}
        />
      </Field>
      <RowAnswer id={ID} />
    </InlineForm>
  );
}
