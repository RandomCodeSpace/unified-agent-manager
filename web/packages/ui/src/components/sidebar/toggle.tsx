import { ContextMenu } from '@nodaic/ui';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { ServiceStatus } from '../../api';
import { useApp } from '../common/primitives';
import { Button } from '../ui/button';
import { useWindows } from '../ui/late';
import { Tip } from '../ui/tooltip';
import { UamMark } from '../ui/uam';
import type { TipSide } from './controls';
import type { RestartQuestion } from './logoMenu';

/**
 * The sidebar toggle (Ctrl/Cmd+B). In the sidebar header it hides the sidebar; at the start
 * of the rail, once hidden, it brings it back.
 */
export const SidebarToggle = memo(function SidebarToggle({
  id,
  open,
  onToggle,
  size = 'icon',
  inHeader = false,
  phone = false,
  side,
  onSuggestSettle,
}: Readonly<{
  id?: string;
  open: boolean;
  onToggle: () => void;
  size?: 'icon' | 'icon-md';
  inHeader?: boolean;
  /** A phone has no sidebar: there the logo shows all threads. */
  phone?: boolean;
  side?: TipSide;
  /** Gives the logo a right-click (long-press) menu, with no visible hint: Suggest auto settle, then a short line on what it started. */
  onSuggestSettle?: () => Promise<number>;
}>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const label = phone ? 'Show all threads' : open ? 'Hide sidebar' : 'Show sidebar';
  const [shell, setShell] = useState<HTMLSpanElement | null>(null);
  const metaService = meta?.service ?? null;
  const [fetchedService, setFetchedService] = useState<ServiceStatus | null>(null);
  const [prevMetaService, setPrevMetaService] = useState(metaService);
  if (metaService !== prevMetaService) {
    setPrevMetaService(metaService);
    setFetchedService(metaService);
  }
  const service = fetchedService ?? metaService;
  const latestService = useRef<ServiceStatus | null>(service);
  useEffect(() => {
    latestService.current = service;
  }, [service]);
  const pendingRead = useRef<Promise<ServiceStatus | null> | null>(null);
  const readService = (show: boolean) => {
    if (!show) return;
    if (!metaService) return;
    const read = api
      .service()
      .then((s) => {
        setFetchedService(s);
        return s;
      })
      .catch(() => null);
    pendingRead.current = read;
    void read.finally(() => {
      if (pendingRead.current === read) pendingRead.current = null;
    });
  };
  const newest = useCallback(async () => (await pendingRead.current) ?? latestService.current, []);
  const [question, onQuestion] = useState<RestartQuestion | null>(null);
  // What the menu holds and does (logoMenu.tsx). A restart can also start in Settings.
  const [asked, setAsked] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const windows = useWindows(asked || service?.restart === 'restarting', menuOpen, () => {
    setAsked(false);
    setMenuOpen(false);
  });
  const logo = {
    api,
    shell,
    side,
    service,
    onService: setFetchedService,
    newest,
    question,
    onQuestion,
    refreshMeta,
    onSuggestSettle,
  };

  const toggle = (
    <Tip
      side={side}
      label={
        <>
          <span className="block">UAM</span>
          {label}
          {!phone && <span className="block text-muted">Ctrl+B</span>}
        </>
      }
    >
      <Button
        id={id}
        size={inHeader ? 'icon-md' : size}
        aria-label={label}
        aria-expanded={phone ? undefined : open}
        aria-keyshortcuts={phone ? undefined : 'Control+B Meta+B'}
        onClick={onToggle}
      >
        <UamMark className="size-5 text-ink" />
      </Button>
    </Tip>
  );
  if (!onSuggestSettle && (!service || service.error)) return toggle;
  return (
    <span ref={setShell} className="relative inline-flex">
      <ContextMenu
        trigger={<span className="inline-flex">{toggle}</span>}
        // It opens with its entries, at the place of the press.
        open={menuOpen && !!windows}
        onOpenChange={(opens) => {
          setMenuOpen(opens);
          if (opens) setAsked(true);
          readService(opens);
        }}
      >
        {windows && <windows.LogoMenu {...logo} />}
      </ContextMenu>
      {windows && <windows.LogoRestart {...logo} />}
    </span>
  );
});
