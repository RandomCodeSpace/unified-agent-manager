import { CodeBlock } from '@nodaic/ui';

/** A piece of text that the owner pastes somewhere else, with its button. */
export function CopyRow({ label, text }: Readonly<{ label?: string; text: string }>) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {label && <span className="w-14 shrink-0 text-caption text-muted">{label}</span>}
      <CodeBlock translate="no" code={text} copyLabel={`Copy ${text}`} wrap="anywhere" className="min-w-0 flex-1" />
    </div>
  );
}

/**
 * Where the box for remote debugging is, the browser that shows UAM first. A browser blocks a link from a web page to
 * these addresses, so they are text to copy.
 */
export function inspectAddresses(agent = navigator.userAgent): { label: string; text: string }[] {
  const edge = { label: 'Edge', text: 'edge://inspect/#remote-debugging' };
  const chrome = { label: 'Chrome', text: 'chrome://inspect/#remote-debugging' };
  return agent.includes('Edg/') ? [edge, chrome] : [chrome, edge];
}
