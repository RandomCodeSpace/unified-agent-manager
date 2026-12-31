import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { askAgain, lazyAgain } from '../lib/lazyAgain';
import type { Fault } from '../lib/undrawn';

const UndrawnPart = lazyAgain(() => import('./Undrawn').then((m) => ({ default: m.UndrawnPart })));

type Props = Readonly<{
  fallback: ReactNode | ((fault: Fault) => ReactNode);
  /** A change shows the children again after a throw. */ resetKey?: unknown;
  onFail?: () => void;
  children: ReactNode;
}>;

type State = Readonly<{ fault: Fault | null }>;

/**
 * A drawn visual (a test strip, a table's bars) over content that reads without it: a throw while
 * drawing shows `fallback`, today's plain row or cell, and never takes the transcript down. A
 * function fallback gets what was thrown, for its report. React logs
 * the error to the console either way.
 */
export class VisualBoundary extends Component<Props, State> {
  state: State = { fault: null };

  static getDerivedStateFromError(error: unknown): State {
    return { fault: { error } };
  }

  private failedFor: unknown;

  componentDidCatch(error: unknown, { componentStack }: ErrorInfo) {
    this.failedFor = this.props.resetKey;
    askAgain(error);
    if (componentStack) this.setState({ fault: { error, stack: componentStack } });
    this.props.onFail?.();
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey) this.tryAgain();
  }

  /** Also when a thread that stayed ready comes back to the screen: React calls no `componentDidUpdate` then. */
  componentDidMount() {
    if (this.failedFor !== undefined && this.failedFor !== this.props.resetKey) this.tryAgain();
  }

  private tryAgain() {
    if (this.state.fault) this.setState({ fault: null });
  }

  render() {
    const { fault } = this.state;
    if (!fault) return this.props.children;
    const { fallback } = this.props;
    return typeof fallback === 'function' ? fallback(fault) : fallback;
  }
}

/**
 * One part of the page (a transcript row, a side panel) that fails alone: one line in its place until `of` changes, with
 * the way to its text. A panel closed only from inside itself passes its close (`close`), which the line then offers.
 */
export function Contained({
  what,
  of,
  text,
  action,
  close,
  onFail,
  children,
}: Readonly<{
  what: string;
  of: unknown;
  text?: () => string;
  /** Also in the line. */
  action?: ReactNode;
  close?: { label: string; onClose: () => void };
  onFail?: () => void;
  children: ReactNode;
}>) {
  return (
    <VisualBoundary
      resetKey={of}
      onFail={onFail}
      fallback={(fault) => (
        // The line can fail to come: its words are here at once.
        <VisualBoundary fallback={<p className="text-ui text-muted">{what} cannot be drawn.</p>}>
          <Suspense fallback={<p className="text-ui text-muted">{what} cannot be drawn.</p>}>
            <UndrawnPart what={what} fault={fault} text={text} action={action} close={close} />
          </Suspense>
        </VisualBoundary>
      )}
    >
      {children}
    </VisualBoundary>
  );
}
