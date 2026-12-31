import { X } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { askAgain } from '../lib/lazyAgain';
import { Button } from './ui/button';

type Props = Readonly<{
  fallback: ReactNode | ((error: unknown) => ReactNode);
  /** A change shows the children again after a throw. */ resetKey?: unknown;
  onFail?: () => void;
  children: ReactNode;
}>;

/**
 * A drawn visual (a test strip, a table's bars) over content that reads without it: a throw while
 * drawing shows `fallback`, today's plain row or cell, and never takes the transcript down. A
 * function fallback gets what was thrown (the app's own boundary shows its message). React logs
 * the error to the console either way.
 */
export class VisualBoundary extends Component<Props, { failed: boolean; error?: unknown }> {
  state: { failed: boolean; error?: unknown } = { failed: false };

  static getDerivedStateFromError(error: unknown): { failed: boolean; error: unknown } {
    return { failed: true, error };
  }

  private failedFor: unknown;

  componentDidCatch(error: unknown) {
    this.failedFor = this.props.resetKey;
    askAgain(error);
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
    if (this.state.failed) this.setState({ failed: false, error: undefined });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { fallback } = this.props;
    return typeof fallback === 'function' ? fallback(this.state.error) : fallback;
  }
}

/**
 * One part of the page (a transcript row, the conversation, a side panel) that fails alone: one muted line in its place until `of` changes.
 * A panel closed only from inside itself passes its close (`close`), which the line then offers.
 */
export function Contained({
  what,
  of,
  close,
  onFail,
  children,
}: Readonly<{
  what: string;
  of: unknown;
  close?: { label: string; onClose: () => void };
  onFail?: () => void;
  children: ReactNode;
}>) {
  return (
    <VisualBoundary
      resetKey={of}
      onFail={onFail}
      fallback={
        <p className="flex items-center gap-2 text-ui text-muted">
          {what} could not be shown.
          {close && (
            <Button size="icon-md" aria-label={close.label} tone="neutral" onClick={close.onClose}>
              <X />
            </Button>
          )}
        </p>
      }
    >
      {children}
    </VisualBoundary>
  );
}
