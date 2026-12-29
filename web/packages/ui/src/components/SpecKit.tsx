import { ArrowRight, ChevronRight, FileText, ListTree, X } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import type { SpecFeature, SpecKitChoice } from '../api';
import { cn } from '../lib/cn';
import { INSTALL_SPECIFY, SPEC_KIT_CHOICES, SPEC_KIT_SENTENCE } from '../lib/specKit';
import { Button } from './ui/button';
import { Meter } from './ui/meter';
import { Segmented } from './ui/segmented';
import { Head, ROW, SECTION } from './workColumn/parts';

/** Spec Kit's line on top of the message box. On a phone the sentence, then the choice, go below the name. */
function Row({ sentence, children }: Readonly<{ sentence: string; children: ReactNode }>) {
  return (
    <>
      <div
        role="group"
        aria-label="Spec Kit"
        className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-t-lg py-2 pr-2 pl-3.5"
      >
        <span className="flex shrink-0 items-center gap-1.5 text-ui font-semibold text-ink max-sm:order-first">
          <ListTree aria-hidden="true" className="size-4 text-accent" />
          Spec Kit
        </span>
        <p className="min-w-56 flex-1 text-ui text-body max-sm:order-last max-sm:basis-full">{sentence}</p>
        {children}
      </div>
      <div className="fade-rule" aria-hidden="true" />
    </>
  );
}

const Cross = ({ label, onClick }: Readonly<{ label: string; onClick: () => void }>) => (
  <Button
    size="icon-sm"
    className="-ml-2 max-sm:order-first max-sm:ml-auto"
    tone="neutral"
    aria-label={label}
    onClick={onClick}
  >
    <X />
  </Button>
);

/** The draft's row: Use, then what happens and how far it goes. `missing`: the server cannot put Spec Kit in the project. */
export function SpecKitRow({
  choice,
  onChoice,
  missing,
}: Readonly<{ choice: SpecKitChoice | null; onChoice: (choice: SpecKitChoice | null) => void; missing: boolean }>) {
  if (!choice)
    return (
      <Row sentence="Write a specification, a plan and tasks before the code.">
        <Button size="sm" variant="secondary" className="max-sm:ml-auto" onClick={() => onChoice('all')}>
          Use
        </Button>
      </Row>
    );
  return (
    <Row sentence={SPEC_KIT_SENTENCE[choice]}>
      <Segmented
        aria-label="How far Spec Kit goes"
        className="max-sm:order-last max-sm:w-full"
        value={choice}
        onValueChange={(v) => onChoice(v as SpecKitChoice)}
        items={[...SPEC_KIT_CHOICES]}
      />
      <Cross label="Leave Spec Kit out" onClick={() => onChoice(null)} />
      {missing && (
        <p role="status" className="order-last basis-full text-caption text-warning">
          UAM does not find <code className="font-mono text-code-sm">specify</code>, which this project needs once.
          Install it on the server:
          <code className="block font-mono text-code-sm [overflow-wrap:anywhere]">{INSTALL_SPECIFY}</code>
        </p>
      )}
    </Row>
  );
}

/** Once the thread has written its tasks and nothing runs. The block and the count line have the numbers. */
export function BuildRow({
  feature,
  onBuild,
  onHide,
}: Readonly<{ feature: SpecFeature; onBuild: () => void; onHide: () => void }>) {
  return (
    <Row sentence={`${feature.tasks?.done ? 'Some tasks are open' : 'The plan is ready'}: ${feature.name}.`}>
      <Button size="sm" variant="primary" className="max-sm:order-first max-sm:ml-auto" onClick={onBuild}>
        Build it
        <ArrowRight />
      </Button>
      <Button size="icon-sm" className="-ml-2 max-sm:order-first" tone="neutral" aria-label="Hide" onClick={onHide}>
        <X />
      </Button>
    </Row>
  );
}

/** The work column's block of the feature that this thread wrote: its documents, and its tasks. */
export const SpecSection = memo(function SpecSection({
  feature,
  onOpen,
}: Readonly<{ feature: SpecFeature; onOpen: (path: string, opener: HTMLElement) => void }>) {
  const { tasks } = feature;
  return (
    <section data-work-section="spec" aria-label="Spec" className={SECTION}>
      <Head label="Spec" right={tasks && `${tasks.done} of ${tasks.total} tasks`} />
      <p className="truncate text-ui font-medium text-ink" title={feature.folder}>
        {feature.name}
      </p>
      {tasks && <Meter share={tasks.done / tasks.total} fill="bg-positive" className="my-1.5 w-full" />}
      <ul className="flex flex-col">
        {feature.files.map((f) => (
          <li key={f}>
            <button
              type="button"
              className={cn(ROW, 'items-center')}
              onClick={(e) => onOpen(`${feature.folder}/${f}`, e.currentTarget)}
            >
              <FileText aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
              <span translate="no" className="min-w-0 flex-1 truncate text-body">
                {f}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
});

/** The part that the service added to a message, folded to one quiet line. */
export function SpecKitNote({ added, choice }: Readonly<{ added: string; choice: SpecKitChoice }>) {
  return (
    <details className="group/spec text-caption text-muted">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm hover:text-ink pointer-coarse:min-h-11">
        <ListTree aria-hidden="true" className="size-3.5" />
        Spec Kit: {choice === 'all' ? 'all steps' : 'stop after the tasks'}
        <ChevronRight aria-hidden="true" className="size-3 text-faint group-open/spec:rotate-90" />
      </summary>
      <p className="pt-1 whitespace-pre-wrap">{added}</p>
    </details>
  );
}
