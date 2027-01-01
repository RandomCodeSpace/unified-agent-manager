import { Heading } from '@nodaic/ui';
import type { ReactNode } from 'react';
import { UamMark } from './ui/uam';

/** A page without the application: the sign in, and the last resort. Its top edge is fixed, so nothing in it jumps. */
export function PlainPage({
  title,
  text,
  alert,
  children,
}: Readonly<{ title: string; text?: ReactNode; alert?: boolean; children: ReactNode }>) {
  return (
    <main className="min-h-dvh px-5 pt-[clamp(2.5rem,26dvh,16rem)] pb-5" role={alert ? 'alert' : undefined}>
      <div className="mx-auto flex w-full max-w-[25rem] flex-col">
        <span role="img" aria-label="UAM" title="UAM">
          <UamMark className="size-8 text-ink" />
        </span>
        <Heading level={1} size="l" className="mt-3.5 [overflow-wrap:anywhere]">
          {title}
        </Heading>
        {text && <p className="mt-1.5 text-body">{text}</p>}
        {children}
      </div>
    </main>
  );
}
