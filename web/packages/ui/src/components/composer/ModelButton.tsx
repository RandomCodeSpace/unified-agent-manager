import { ChoiceButton, type ChoiceMark } from '@nodaic/ui';
import { Check, Cpu, Repeat2 } from 'lucide-react';
import type { ComponentProps, ReactNode, Ref } from 'react';
import type { PermissionMode } from '../../api';
import { effortLabel } from '../../lib/composer';
import { ModelIcon } from '../ModelIcon';
import { Tip } from '../ui/tooltip';
import type { permissionFace } from './permissionFace';

const SHIELDS: Record<PermissionMode | 'unknown', Pick<ChoiceMark, 'tone' | 'icon'>> = {
  safe: { tone: 'success' },
  assisted: { tone: 'info', icon: <Check strokeWidth={4} /> },
  yolo: { tone: 'attention', icon: '!' },
  unknown: { tone: 'warning', icon: '?' },
};

/**
 * Who works on the next message, how hard, and what it may do: the model's logo, over it a shield for the permission
 * and a mark for Autopilot, then the model and its effort. The tip and a screen reader say the marks in words.
 */
export function ModelButton({
  model,
  name,
  effort,
  mode,
  face: { permission, allowed, work, risk },
  why,
  ref,
  ...rest
}: Readonly<
  Pick<ComponentProps<'button'>, 'id' | 'className'> & {
    model: string;
    name: string;
    effort: string;
    mode: PermissionMode | 'unknown';
    face: ReturnType<typeof permissionFace>;
    /** More lines of the tip: why nothing here can change, or the model that the last turn ran on. */
    why?: ReactNode;
    ref?: Ref<HTMLButtonElement>;
  }
>) {
  const permissions = `Permissions: ${[mode === 'unknown' ? 'unknown' : permission, ...(allowed ? [`${allowed} allowed`] : [])].join(', ')}`;
  const marks: ChoiceMark[] = [{ shape: 'shield', label: permissions, ...SHIELDS[mode] }];
  if (work)
    marks.push({
      shape: 'circle',
      label: work.text,
      tone: work.stale ? 'warning' : work.autopilot ? 'attention' : 'neutral',
      icon: work.autopilot ? <Repeat2 strokeWidth={3} /> : '?',
    });
  return (
    <Tip
      {...rest}
      label={
        <>
          {effort ? `${name}, ${effortLabel(effort)} effort` : name}
          <span className="block">{[permissions, ...(work ? [work.text] : [])].join(' · ')}</span>
          <span className="block text-muted">{risk.text}</span>
          {why && <span className="block text-muted">{why}</span>}
        </>
      }
    >
      <ChoiceButton
        ref={ref}
        size="small"
        variant="quiet"
        icon={<ModelIcon model={model} fallback={<Cpu aria-hidden="true" className="text-faint" />} />}
        marks={marks}
        detail={effort && effortLabel(effort)}
        // In the narrowest row the arrow goes, and the logo with its marks stays in the button.
        className="justify-start overflow-x-clip"
      >
        {name}
      </ChoiceButton>
    </Tip>
  );
}
