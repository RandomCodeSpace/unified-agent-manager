import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  assistedUnavailable,
  modelCatalog,
  provider,
  type Model,
  type PermissionMode,
  type ProviderInfo,
  type TaskDefaults,
} from '../api';
import { firstSentence } from '../lib/firstSentence';
import { effortLabel, modelChoices } from '../lib/models';
import { MODE_TEXT, contextReason, effortReason, sizeLabel } from './Composer';
import { Note, useApp } from './common';
import { formatCount } from '../lib/cost';
import { cn } from '../lib/cn';
import { Button } from './ui/button';
import { Select } from './ui/select';
import { HelpTip } from './ui/tooltip';
import { Switch } from './ui/switch';

/** A model in a menu: its name, with the note ("hidden in Settings", "not offered now") in parentheses. */
export const choiceLabel = (name: string, note?: string): string => (note ? `${name} (${note.toLowerCase()})` : name);

/**
 * Settings reserve 13rem for short choices plus the 1.5rem gap, so switches share their left edge.
 * The label column stops growing at 28rem. A card header with a control uses the same layout.
 * Its first child is the label, its last the control. It wraps on the card's width, not the viewport's: the control
 * drops below its label when the label would get less than 12rem beside it (a narrow card at 1024 wide).
 */
export const ROW_GRID =
  'flex flex-wrap items-start gap-x-6 gap-y-2 *:min-w-0 [&>:first-child]:grow [&>:first-child]:basis-full sm:[&>:first-child]:max-w-[clamp(12rem,100%_-_14.5rem,28rem)] sm:[&>:first-child]:basis-48 max-sm:[&>:last-child]:grow';

/**
 * A Settings row: the label and its help in the label column, the control beside it, both centred on a 32px line.
 * `note` stays visible under the label while the rest of the help is behind its tip. `helpVisible` keeps the first
 * sentence of the help in sight, and a longer one whole behind the tip.
 */
export function Row({
  id,
  label,
  htmlFor,
  help,
  helpVisible = false,
  note,
  children,
}: Readonly<{
  id: string;
  label: string;
  htmlFor?: string;
  help: ReactNode;
  helpVisible?: boolean;
  note?: string;
  children: ReactNode;
}>) {
  const Label = htmlFor ? 'label' : 'span';
  const control = Children.toArray(children)[0];
  const brief = helpVisible && typeof help === 'string' ? firstSentence(help) : help;
  const tip = !helpVisible || brief !== help;
  return (
    // A switch sits at the end of its label's line on a phone too, not on a line of its own.
    <div
      data-setting={id}
      className={cn(
        ROW_GRID,
        isValidElement(control) &&
          control.type === Switch &&
          'max-sm:flex-nowrap max-sm:[&>:first-child]:basis-0 max-sm:[&>:last-child]:grow-0',
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-h-8 items-center gap-1">
          <Label id={`${id}-label`} htmlFor={htmlFor} className="text-ui font-medium text-ink">
            {label}
          </Label>
          {tip && (
            <HelpTip label={label} id={`${id}-help`}>
              {help}
            </HelpTip>
          )}
        </div>
        {/* With a tip, a screen reader has the whole help there already. */}
        {helpVisible && (
          <Note id={tip ? undefined : `${id}-help`} quiet={tip}>
            {brief}
          </Note>
        )}
        {note && <Note id={`${id}-note`}>{note}</Note>}
      </div>
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** The header slot of the enclosing Settings card, where its Add button sits (DESIGN.md Settings view). */
export const SectionActionSlot = createContext<HTMLElement | null | undefined>(undefined);

/** Renders its children at the right of the enclosing Settings card's header (null until it mounts); in place outside a card. */
export function SectionAction({ children }: Readonly<{ children: ReactNode }>) {
  const slot = useContext(SectionActionSlot);
  if (slot === undefined) return children;
  return slot ? createPortal(children, slot) : null;
}

const FIELD = 'input, textarea, select, [role="combobox"]';

// The button clicked last (a keyboard press clicks too). Chrome blurs a focused button the moment it turns disabled,
// as a row's Edit does when its form opens, so focus alone cannot say what opened the form.
let lastClicked: HTMLElement | null = null;
document.addEventListener(
  'click',
  (e) => {
    lastClicked = e.target instanceof Element ? e.target.closest('button') : null;
  },
  true,
);

/**
 * An inline Add or Edit form in Settings: its first field takes focus when it opens, Escape cancels it (not while a
 * menu or tooltip of its own is open), and when it closes focus goes back to the button that opened it, or to the
 * card's Add button when that one was replaced. `open` is for a parent that keeps the hook while its form comes and goes.
 */
export function useInlineForm<T extends HTMLElement>(onCancel: () => void, open = true) {
  const ref = useRef<T>(null);
  const opener = useRef<HTMLElement | null>(null);
  const opened = useRef<HTMLElement | null>(null);
  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  });
  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    // Taken once per form element: the second StrictMode run must not take the first field for the opener.
    if (opened.current !== form) {
      opened.current = form;
      const active =
        document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : lastClicked;
      opener.current = active?.isConnected && !form.contains(active) ? active : null;
    }
    const first = [...form.querySelectorAll<HTMLElement & { disabled?: boolean; type?: string }>(FIELD)].find(
      (el) => !el.disabled && el.type !== 'hidden' && el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true',
    );
    first?.focus();
    const card = form.closest('section');
    // A native listener: a menu's popup is portalled out of the form, so its own Escape never reaches here.
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        target.getAttribute('aria-expanded') === 'true' ||
        document.querySelector('[data-popup="tooltip"]')
      )
        return;
      e.preventDefault();
      // The dialog around the form closes on any Escape that reaches the document.
      e.stopPropagation();
      cancel.current();
    };
    form.addEventListener('keydown', onKeyDown);
    return () => {
      form.removeEventListener('keydown', onKeyDown);
      window.setTimeout(() => {
        const back = opener.current;
        const target =
          back?.isConnected && !back.matches(':disabled')
            ? back
            : card?.querySelector<HTMLElement>('[data-section-add]:not(:disabled)');
        const active = document.activeElement;
        if (target && (!active || active === document.body || !active.isConnected)) target.focus();
      });
    };
  }, [open]);
  return ref;
}

const FieldHelpContext = createContext(false);

/** Settings use compact help; fields in project and task forms retain their inline guidance. */
export function FieldHelpProvider({ children }: Readonly<{ children: ReactNode }>) {
  return <FieldHelpContext value>{children}</FieldHelpContext>;
}

export function Field({
  id,
  label,
  hint,
  hintVisible = false,
  hintId = `${id}-hint`,
  children,
}: Readonly<{
  id: string;
  label: string;
  hint?: string;
  hintVisible?: boolean;
  hintId?: string;
  children: ReactNode;
}>) {
  const compactHelp = useContext(FieldHelpContext) && !hintVisible && !!hint;
  return (
    // On a coarse pointer the help button's 44px stay clear of the field under it.
    <div className={cn('flex min-w-0 flex-col gap-1', compactHelp && 'pointer-coarse:gap-2.5')}>
      {compactHelp ? (
        <div className="flex min-w-0 items-center gap-1">
          <label htmlFor={id} className="text-caption text-muted">
            {label}
          </label>
          <HelpTip label={label} id={hintId}>
            {hint}
          </HelpTip>
        </div>
      ) : (
        <label htmlFor={id} className="text-caption text-muted">
          {label}
        </label>
      )}
      {children}
      {hint && !compactHelp && <Note id={hintId}>{hint}</Note>}
    </div>
  );
}

/** Search and the select must offer exactly the same modes, including an unavailable saved Assisted choice. */
export function modeItems(chosen: ProviderInfo | undefined, mode: PermissionMode) {
  const assisted = mode === 'assisted' || (!!chosen?.capabilities.assisted_permissions && !assistedUnavailable(chosen));
  return [
    { value: 'safe', label: 'Safe' },
    ...(assisted ? [{ value: 'assisted', label: 'Assisted' }] : []),
    { value: 'yolo', label: 'Allow all' },
  ];
}

export function contextItems(model: Model | null | undefined) {
  const sizes = model?.context_sizes ?? [];
  return [
    ...(sizes.some((s) => s.id === 'default') ? [] : [{ value: 'default', label: 'Default' }]),
    ...sizes.map((s) => ({ value: s.id, label: `${sizeLabel(s.id)} · ${formatCount(s.tokens)}` })),
  ];
}

/**
 * The settings a new Task starts with: model, effort, context size and mode (the New tasks section of Settings).
 * `onChange` gets only the fields the owner changed; a new model brings the effort and context size it keeps.
 * `hiddenDefault` names a saved default model the owner hid in Settings: `value` then holds the fallback new
 * threads start on, a note says so, and Effort and Context size wait until a shown model is the default.
 */
export function TaskDefaultsFields({
  prefix,
  value,
  disabled,
  onChange,
  hiddenDefault,
}: Readonly<{
  prefix: string;
  value: TaskDefaults;
  disabled: boolean;
  onChange: (change: Partial<TaskDefaults>) => void;
  hiddenDefault?: { name: string; onShow: () => void };
}>) {
  const { meta, settings } = useApp();
  const [picking, setPicking] = useState(false);
  const chosen = provider(meta, value.provider);
  const catalog = modelCatalog(meta, value.provider);
  const choices = modelChoices(catalog, settings.hidden_models?.[value.provider], value.model);
  const model = catalog.find((m) => m.id === value.model);
  const waiting = hiddenDefault ? 'Pick a default model first.' : '';
  const noEffort = waiting || effortReason(model);
  const noContext = waiting || contextReason(model, !!chosen?.capabilities.context_size);
  const noAssisted = value.mode === 'assisted' ? assistedUnavailable(chosen) : '';
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-3 max-sm:grid-cols-1">
      {catalog.length > 0 && (
        <div className="col-span-full">
          <Field id={`${prefix}-model`} label="Model">
            {/* Keyed on the list: a model leaving it (hidden in Settings) mounts a new select. Base UI would
                otherwise reset the select to the model it first held, and that reset would be saved. */}
            <Select
              key={choices.map((c) => c.model.id).join('\n')}
              id={`${prefix}-model`}
              value={value.model}
              disabled={disabled}
              open={picking}
              onOpenChange={setPicking}
              // No model yet (defaults saved without one): the trigger asks for one. Always listed, hidden, so
              // the select never loses the item it starts on.
              items={[
                { value: '', label: 'Pick a model', hidden: true },
                ...choices.map(({ model: m, note }) => ({
                  value: m.id,
                  label: choiceLabel(m.name, note),
                  hidden: !!note,
                })),
              ]}
              onValueChange={(id) => {
                const next = catalog.find((m) => m.id === id);
                onChange({
                  model: id,
                  effort: next?.efforts?.includes(value.effort) ? value.effort : '',
                  context_size: next?.context_sizes?.some((s) => s.id === value.context_size)
                    ? value.context_size
                    : 'default',
                });
              }}
            />
          </Field>
          {hiddenDefault && (
            <div className="mt-1.5 flex flex-col gap-1">
              <Note tone="warn" className="rounded-r-sm border-l-2 border-warning/60 bg-warning-wash px-2.5 py-1.5">
                {`You hid your default model, ${hiddenDefault.name}, from the menus. New threads start on ${model?.name ?? value.model} until you show it again or pick another.`}
              </Note>
              <div className="flex flex-wrap gap-x-3">
                <Button variant="link" disabled={disabled} onClick={hiddenDefault.onShow}>
                  Show it again
                </Button>
                <Button variant="link" disabled={disabled} onClick={() => setPicking(true)}>
                  Pick another
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      <Field id={`${prefix}-effort`} label="Effort" hint={noEffort || undefined} hintVisible={!!noEffort}>
        {/* Keyed on the model: a new model's levels mount a new select. Base UI would otherwise reset a level the
            new model lacks to the one the select first held, and that reset would be saved as the owner's pick. */}
        <Select
          key={value.model}
          id={`${prefix}-effort`}
          value={value.effort}
          disabled={disabled || !!noEffort}
          aria-describedby={noEffort ? `${prefix}-effort-hint` : undefined}
          items={[
            { value: '', label: 'Default' },
            ...(model?.efforts ?? []).map((e) => ({ value: e, label: effortLabel(e) })),
          ]}
          onValueChange={(effort) => onChange({ effort: effort ?? '' })}
        />
      </Field>
      <Field
        id={`${prefix}-context-size`}
        label="Context size"
        hintVisible={!!noContext}
        hint={noContext || (value.context_size === 'long_context' ? 'Long context may cost more.' : undefined)}
      >
        <Select
          key={value.model}
          id={`${prefix}-context-size`}
          value={value.context_size || 'default'}
          disabled={disabled || !!noContext}
          aria-describedby={noContext ? `${prefix}-context-size-hint` : undefined}
          items={contextItems(model)}
          onValueChange={(context_size) => onChange({ context_size: context_size ?? 'default' })}
        />
      </Field>
      <div className="col-span-full">
        <Field
          id={`${prefix}-mode`}
          label="Mode"
          hintVisible={!!noAssisted}
          hint={
            noAssisted
              ? `Assisted is unavailable now (${noAssisted}): new threads start in Safe until it is offered.`
              : MODE_TEXT[value.mode]
          }
        >
          <Select
            id={`${prefix}-mode`}
            value={value.mode}
            disabled={disabled}
            items={modeItems(chosen, value.mode)}
            onValueChange={(mode) => onChange({ mode: mode as PermissionMode })}
          />
        </Field>
      </div>
    </div>
  );
}
