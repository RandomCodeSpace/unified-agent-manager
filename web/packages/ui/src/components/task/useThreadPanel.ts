import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { isBehind } from '../../lib/behind';
import { useApi } from '../../ApiContext';
import type { Project, SessionDetail } from '../../api';
import type { CommandOutput } from '../../lib/commandOutput';
import { registerRealWorkdir } from '../../lib/filePaths';
import { ownTerminal, useCommandRuns } from '../../lib/terminals';
import { THREAD_ACTIONS, inPanels } from '../../lib/overlays';
import type { OpenPreview } from '../../lib/previewContext';
import { NARROW } from '../../lib/usePageSize';
import {
  closePanel,
  drop,
  leavePanel,
  openFile as withFile,
  openFolder,
  openOutput as withOutput,
  recallPanel,
  rememberPanel,
  showOpened,
  showTab,
  type FileTarget,
  type PanelTab,
} from '../../lib/threadPanel';
import { useVisit } from '../../lib/visit';
import type { ChangesTurn } from '../Changes';
import { useChanges } from '../changes/useChanges';
import { IMAGE_FILE, useMedia } from '../common';

/** The panel at the right of a Thread: which of its four tabs is in front, and what opens and closes it. */
export function useThreadPanel({
  session,
  project,
  live,
  active,
  inline,
  changesRequest,
  scrollerRef,
}: {
  session: SessionDetail;
  project?: Project;
  live: boolean;
  active: boolean;
  /** Beside the conversation, not over the page. */
  inline: boolean;
  changesRequest?: { id: string; at: number } | null;
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const api = useApi();
  const id = useId();
  // Over the page it never comes back by itself: it would cover the Thread.
  const [panel, setPanel] = useState(() => recallPanel(session.id, inline));
  const visit = useVisit();
  const [seen, setSeen] = useState(visit);
  if (visit !== seen) {
    setSeen(visit);
    if (!inline) setPanel((p) => leavePanel(closePanel(p)));
  }
  useEffect(() => rememberPanel(session.id, panel), [session.id, panel]);
  const { front } = panel;
  /** It covers the page. That ends as it closes, and where it has no room beside it anyway. */
  const [wide, setWide] = useState(false);
  const expands = !useMedia(NARROW);
  const expanded = wide && expands && front !== null;
  if (wide && !expanded) setWide(false);
  /** An image over the page: it is no part of the panel, which stays under it. */
  const [image, setImage] = useState<{ target: FileTarget; opener: HTMLElement | null; open: boolean } | null>(null);
  // Paths written through the folder's real path (symbolic links resolved) name the same files.
  registerRealWorkdir(session.workdir, session.real_workdir);

  // Where the focus goes as the panel closes: what opened it.
  const opener = useRef<Element | null>(null);
  const remember = useCallback((given?: Element | null) => {
    const from = given ?? document.activeElement;
    if (!inPanels(from)) opener.current = from;
  }, []);
  const giveBack = useCallback(
    (tab: PanelTab) => {
      const from = opener.current;
      opener.current = null;
      const focus = () => {
        let back: HTMLElement | null = from instanceof HTMLElement && from.isConnected ? from : null;
        if (!back || back === document.body)
          back =
            tab === 'changes'
              ? (document.getElementById('changes-link') ?? document.getElementById(THREAD_ACTIONS))
              : scrollerRef.current;
        // The work column is hidden under the panel until the panel's place is given back.
        if (back?.closest('[hidden]')) requestAnimationFrame(() => back.focus({ preventScroll: true }));
        else back?.focus({ preventScroll: true });
      };
      // What opened it is inert until the wide panel gives the conversation back.
      if (from && isBehind(from)) requestAnimationFrame(focus);
      else focus();
    },
    [scrollerRef],
  );

  const openFile = useCallback<OpenPreview>(
    (target, from) => {
      if (!active) return;
      if (target.folder !== undefined) {
        remember(from);
        const { folder } = target;
        return setPanel((p) => openFolder(p, folder));
      }
      if (target.image || IMAGE_FILE.test(target.name))
        // One known by its name alone is a file, which is asked for as well.
        return setImage({
          target: { ...target, image: true, file: target.file ?? !target.image },
          opener: from ?? null,
          open: true,
        });
      remember(from);
      setPanel((p) => withFile(p, { target, opener: from ?? null }));
    },
    [active, remember],
  );
  const closeImage = useCallback(() => {
    setImage((i) => i && { ...i, open: false });
    const from = image?.opener;
    if (!image) return;
    if (from?.isConnected) from.focus({ preventScroll: true });
    else scrollerRef.current?.focus({ preventScroll: true });
  }, [image, scrollerRef]);
  const dropImage = useCallback(() => setImage(null), []);

  /** Brings a tab to the front, from its button or from a menu. */
  const show = useCallback(
    (tab: PanelTab, focus: 'panel' | 'tab' = 'panel') => {
      remember();
      setPanel((p) => showTab(p, tab, focus));
    },
    [remember],
  );
  const press = useCallback((tab: PanelTab) => setPanel((p) => showTab(p, tab, 'tab')), []);
  /** For a button outside the panel, which keeps the focus. */
  const bring = useCallback((tab: PanelTab) => setPanel((p) => showTab(p, tab)), []);
  const close = useCallback(() => {
    if (!front) return;
    setPanel(closePanel);
    giveBack(front);
  }, [front, giveBack]);
  /** Closes it where the focus goes elsewhere; with a tab only while that is in front. */
  const leave = useCallback(
    (only?: PanelTab) => setPanel((p) => (only === undefined || p.front === only ? closePanel(p) : p)),
    [],
  );
  const dropClosed = useCallback(() => setPanel(leavePanel), []);
  const showFile = useCallback(
    (key: string | null) => setPanel((p) => ({ ...p, files: showOpened(p.files, key), focus: undefined })),
    [],
  );
  const closeFile = useCallback(
    (key: string) => setPanel((p) => ({ ...p, files: drop(p.files, key), focus: 'tab' })),
    [],
  );
  const showOutput = useCallback(
    (key: string | null) => setPanel((p) => ({ ...p, outputs: showOpened(p.outputs, key), focus: undefined })),
    [],
  );
  const openOutput = useCallback(
    (output: CommandOutput) => {
      remember();
      setPanel((p) => withOutput(p, output));
    },
    [remember],
  );
  /** What a command typed in the message field printed: beside the conversation the field keeps the focus. */
  const showPrinted = useCallback(
    (output: CommandOutput) => {
      remember();
      setPanel((p) => ({ ...withOutput(p, output), focus: undefined }));
    },
    [remember],
  );
  /** The owner's own terminal; again on it closes the panel. */
  const toggleTerminal = useCallback(() => {
    if (front === 'terminal' && panel.outputs.shown === null) return close();
    remember(document.getElementById('terminal-link'));
    setPanel((p) => showTab({ ...p, outputs: showOpened(p.outputs, null) }, 'terminal', 'panel'));
  }, [front, panel.outputs.shown, close, remember]);

  // It goes on behind another tab and without the panel, which must not hide that.
  const commandRuns = useCommandRuns(ownTerminal(session, project));

  const { changes, changesError, refreshChanges } = useChanges(session, live, front === 'changes' && active);
  // A turn's "View changes" opens Changes on that turn's edits; the header's button opens it where this Thread left it.
  const [changesTurn, setChangesTurn] = useState<ChangesTurn | null>(null);
  const openTurnChanges = useCallback(
    (turn: { files: string[]; latest: boolean; line?: number }) => {
      setChangesTurn({ ...turn, at: Date.now() });
      show('changes');
    },
    [show],
  );
  // The work column opens Changes on one of its files, or (no file) where this Thread left it.
  const openChanges = useCallback(() => {
    setChangesTurn(null);
    show('changes');
  }, [show]);
  const openChangesAt = useCallback(
    (path?: string) => (path ? openTurnChanges({ files: [path], latest: true }) : openChanges()),
    [openChanges, openTurnChanges],
  );
  // A fresh request for this Thread (a settle guard's) opens Changes once, also when it arrives as the Thread opens.
  const handled = useRef(0);
  useEffect(() => {
    if (
      !changesRequest ||
      changesRequest.id !== session.id ||
      changesRequest.at === handled.current ||
      Date.now() - changesRequest.at > 5000
    )
      return;
    handled.current = changesRequest.at;
    openChanges();
  }, [changesRequest, session.id, openChanges]);
  // A changed file opens whole in Files, its changes marked (Lens).
  const openChangedFile = useCallback(
    (path: string, from: HTMLElement) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      openFile(
        {
          url: api.viewFileUrl(session.id, path),
          name,
          description: path,
          path,
          frameable: true,
          fromChanges: inPanels(from),
        },
        from,
      );
    },
    [openFile, api, session.id],
  );
  /** The list of the files with the published pages. */
  const openFiles = useCallback(() => {
    remember();
    setPanel((p) => openFolder(p, ''));
  }, [remember]);

  // Warm the code of the panel once the Thread is on screen, so the first press opens at once. What does not come is
  // asked for by that press.
  useEffect(() => {
    const timer = window.setTimeout(() => void import('../panel/panelTabs').catch(() => {}), 2000);
    return () => window.clearTimeout(timer);
  }, []);

  return {
    /** The start of the ids of its tabs. */
    id,
    panel,
    anyOpen: front !== null,
    expanded,
    setExpanded: expands ? setWide : undefined,
    show,
    press,
    bring,
    close,
    leave,
    dropClosed,
    openFile,
    openFiles,
    showFile,
    closeFile,
    openOutput,
    showPrinted,
    showOutput,
    toggleTerminal,
    /** A command runs in the owner's own terminal. */
    commandRuns,
    image,
    closeImage,
    dropImage,
    changes,
    changesError,
    refreshChanges,
    changesTurn,
    openChanges,
    openChangesAt,
    openTurnChanges,
    openChangedFile,
  };
}

export type ThreadPanelControl = ReturnType<typeof useThreadPanel>;
