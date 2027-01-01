import { ArrowRight, FileText, ListTree, X } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { Code, InfoTip, Progress, Row, Separator } from '@nodaic/ui';
import type { SpecFeature, SpecKitChoice } from '../api';
import { INSTALL_SPECIFY, SPEC_KIT_CHOICES, SPEC_KIT_SENTENCE } from '../lib/specKit';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { Head, ROW, SECTION } from './workColumn/parts';

/**
 * Spec Kit's line on top of the message box. On a phone the sentence, then the choice, go below the name. `info` says what
 * Spec Kit is, behind an info icon after its name, while nothing is chosen.
 */
function SpecKitLine({
  sentence,
  info,
  children,
}: Readonly<{ sentence?: string; info?: string; children: ReactNode }>) {
  return (
    <>
      <div
        role="group"
        aria-label="Spec Kit"
        className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5"
      >
        <span className="flex shrink-0 items-center gap-1.5 text-ui font-semibold text-ink max-sm:order-first">
          <ListTree aria-hidden="true" className="size-4 text-accent" />
          Spec Kit
          {info && <InfoTip label="Spec Kit">{info}</InfoTip>}
        </span>
        {sentence ? (
          <p className="min-w-56 flex-1 text-ui text-body max-sm:order-last max-sm:basis-full">{sentence}</p>
        ) : (
          <span className="flex-1" />
        )}
        {children}
      </div>
      <Separator />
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
      <SpecKitLine info="Write a specification, a plan and tasks before the code.">
        <Button size="sm" variant="secondary" className="max-sm:ml-auto" onClick={() => onChoice('all')}>
          Use
        </Button>
      </SpecKitLine>
    );
  return (
    <SpecKitLine sentence={SPEC_KIT_SENTENCE[choice]}>
      <Segmented
        wide="phone"
        aria-label="How far Spec Kit goes"
        className="max-sm:order-last max-sm:w-full"
        value={choice}
        onValueChange={(v) => onChoice(v as SpecKitChoice)}
        items={[...SPEC_KIT_CHOICES]}
      />
      <Cross label="Leave Spec Kit out" onClick={() => onChoice(null)} />
      {missing && (
        <p role="status" className="order-last basis-full text-caption text-warning">
          UAM does not find <Code>specify</Code>, which this project needs once. Install it on the server:
          <span className="block">
            <Code>{INSTALL_SPECIFY}</Code>
          </span>
        </p>
      )}
    </SpecKitLine>
  );
}

/** Once the thread has written its tasks and nothing runs. The block and the count line have the numbers. */
export function BuildRow({
  feature,
  onBuild,
  onHide,
}: Readonly<{ feature: SpecFeature; onBuild: () => void; onHide: () => void }>) {
  return (
    <SpecKitLine sentence={`${feature.tasks?.done ? 'Some tasks are open' : 'The plan is ready'}: ${feature.name}.`}>
      <Button size="sm" variant="primary" className="max-sm:order-first max-sm:ml-auto" onClick={onBuild}>
        Build it
        <ArrowRight />
      </Button>
      <Button size="icon-sm" className="-ml-2 max-sm:order-first" tone="neutral" aria-label="Hide" onClick={onHide}>
        <X />
      </Button>
    </SpecKitLine>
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
      {tasks && (
        <Progress
          aria-hidden="true"
          label="Spec tasks done"
          value={tasks.done}
          max={tasks.total}
          tone="success"
          className="my-1.5 w-full"
        />
      )}
      <ul className="flex flex-col">
        {feature.files.map((f) => (
          <li key={f}>
            <Row
              size="small"
              className={ROW}
              mark={<FileText aria-hidden="true" className="size-3.5 shrink-0 text-faint" />}
              onClick={(e) => onOpen(`${feature.folder}/${f}`, e.currentTarget)}
            >
              <span translate="no" className="text-body">
                {f}
              </span>
            </Row>
          </li>
        ))}
      </ul>
    </section>
  );
});
