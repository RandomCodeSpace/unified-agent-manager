import { createContext, useContext, type RefObject } from 'react';

interface PreviewDetails {
  name: string;
  /** The file's path in the Task's folder, when it is one: a Markdown file renders from it. */
  path?: string;
  description?: string;
  /** Only the server's file-view route permits framing; attachments retain external open. */
  frameable?: boolean;
  /** Diagrams retain their existing image-only enlargement. */
  original?: boolean;
  /** A drawing's own size (a diagram): the lightbox scales it up to fill the room. */
  size?: { width: number; height: number };
  temporary?: boolean;
  /** The folder listing a file was opened from ("" is the top): the preview offers a way back to it. */
  from?: string;
  /** The version of a published page that it is: the panel offers its other versions. */
  published?: { artifact: string; version: number };
  /** A short tag after the name, such as "specs repo" for a file outside the Thread's folder. */
  badge?: string;
  /** An image that is a file: it is asked for as well as shown, as only that tells that it is gone or where it is. */
  file?: boolean;
  /** Its link opens this one file, so a page has none of the files beside it. */
  alone?: boolean;
}

export type PreviewTarget = PreviewDetails &
  /** Already displayed images and sandbox-rendered diagrams need no metadata request. */
  (
    | { url: string; image?: boolean; tempPath?: never; hash?: never; folder?: never }
    | { tempPath: string; hash?: string; url?: never; image?: never; folder?: never }
    /** A folder of the Task's folder ("" is its top), listed by the tree route. */
    | { folder: string; url?: never; image?: never; tempPath?: never; hash?: never }
  );

/** Opens a file. The focus goes back to `opener` when the preview closes; without one it stays what it was. */
export type OpenPreview = (target: PreviewTarget, opener?: HTMLElement) => void;
export const PreviewContext = createContext<OpenPreview | null>(null);
export const usePreview = () => useContext(PreviewContext);
export const TempRootContext = createContext<{ temp_root?: string; temp_root_aliases?: readonly string[] } | null>(
  null,
);
/** What scrolls the conversation: a part that lives only near the reader measures its distance from it. */
export const ScrollerContext = createContext<RefObject<HTMLElement | null> | null>(null);
/** The Thread's `artifacts_revision`: artifact cards read the list again when it changes. */
export const ArtifactsRevisionContext = createContext(0);
/** How many charts the Thread's Project has pinned: chart cards read their pin again when it changes. */
export const ChartPinsContext = createContext(0);
