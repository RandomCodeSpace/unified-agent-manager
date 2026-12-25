import { ExternalLink, ImageIcon, ImageOff } from 'lucide-react';
import { useContext, useState } from 'react';
import { useApi } from '../../ApiContext';
import { PHONE_LINES, cn } from '../../lib/cn';
import { gitLabWebHost } from '../../lib/gitlabRefs';
import { localPath, taskFile } from '../../lib/filePaths';
import { tempFile } from '../../lib/preview';
import { TempRootContext, usePreview } from '../../lib/previewContext';
import { Lightbox } from '../Attachments';
import { GitLabItemsContext } from '../GitLabStrip';
import { buttonVariants } from '../ui/button';
import { MdBaseContext, SessionContext, WorkdirContext } from './codeBlock';
import { FileLink, InLinkContext } from './fileLink';
import { keptMap } from '../../lib/kept';

/** Natural sizes of local images that loaded, by URL, so a block parsed again reserves the same box before the bytes arrive. */
const imageSizes = keptMap<{ width: number; height: number }>(500);

const IMAGE_NOTE =
  'inline-flex max-w-full items-center gap-1.5 rounded-sm bg-sunken px-2 py-1 align-middle text-caption text-body';

/** A compact stand-in where an image cannot show: the alt text and the path, never a broken-image glyph. */
function ImageNote({ alt, detail, href }: { alt: string; detail: string; href?: string }) {
  const body = (
    <>
      <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{alt || 'Image'}</span>
      <span className={cn('truncate text-muted', PHONE_LINES)}>{detail}</span>
    </>
  );
  return href ? (
    <a href={href} rel="noopener noreferrer" target="_blank" className={cn(IMAGE_NOTE, 'hover:underline')}>
      {body}
    </a>
  ) : (
    <span className={IMAGE_NOTE}>{body}</span>
  );
}

/** It plays on neither behind another tab nor once it is closed. */
const stopsWhenGone = (media: HTMLMediaElement | null) => () => media?.pause();

/** A PDF, audio or video file shown in place, with the browser's own viewer or player; null for any other kind. */
export function FileMedia({ kind, url, name }: Readonly<{ kind: string; url: string; name: string }>) {
  if (kind === 'pdf')
    return (
      <iframe
        src={url}
        title={`Preview ${name}`}
        referrerPolicy="no-referrer"
        className="min-h-96 w-full flex-1 rounded-sm bg-raised"
      />
    );
  // A file the agent made carries no caption track to offer.
  if (kind === 'video')
    return (
      // eslint-disable-next-line jsx-a11y/media-has-caption
      <video
        ref={stopsWhenGone}
        src={url}
        controls
        preload="metadata"
        className="max-h-[70vh] w-full rounded-sm bg-sunken"
        aria-label={name}
      />
    );
  if (kind === 'audio')
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <audio ref={stopsWhenGone} src={url} controls preload="metadata" className="w-full" aria-label={name} />;
  return null;
}

/**
 * An image the agent named by path, from the raw file route. Lazy, never wider than the
 * column; one that fails (outside the Task's folder, missing, not an image) becomes a note.
 * Clicking it opens the lightbox with the file's name.
 */
function LocalImage({ sessionId, path, alt }: Readonly<{ sessionId: string; path: string; alt: string }>) {
  const api = useApi();
  const preview = usePreview();
  const url = api.rawFileUrl(sessionId, path);
  // Keyed to the URL: a new file or connection generation gets a fresh attempt.
  const [failedUrl, setFailed] = useState<string | null>(null);
  const [size, setSize] = useState(() => imageSizes.get(url));
  const [open, setOpen] = useState(false);
  const inLink = useContext(InLinkContext);
  if (failedUrl === url) return <ImageNote alt={alt} detail={path} />;
  const name = path.split('/').pop() || path;
  const image = (
    <img
      src={url}
      alt={alt}
      title={path}
      width={size?.width}
      height={size?.height}
      loading="lazy"
      decoding="async"
      className="block h-auto max-h-[480px] w-auto max-w-full rounded-sm bg-sunken object-contain"
      onError={() => setFailed(url)}
      onLoad={(e) => {
        const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
        if (width && height && !size) {
          imageSizes.set(url, { width, height });
          setSize({ width, height });
        }
      }}
    />
  );
  // Inside a web link it is that link's picture.
  if (inLink) return image;
  return (
    <>
      <button
        type="button"
        className="lift block max-w-full rounded-sm text-left"
        aria-label={`Open ${alt || name}`}
        onClick={(event) =>
          preview
            ? preview({ url, name: alt || name, description: path, image: true, file: true }, event.currentTarget)
            : setOpen(true)
        }
      >
        {image}
      </button>
      {!preview && (
        <Lightbox
          open={open}
          onOpenChange={setOpen}
          title={alt || name}
          description={path}
          src={url}
          alt={alt || name}
          footer={
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'secondary', size: 'md' })}
            >
              <ExternalLink />
              Open original
            </a>
          }
        />
      )}
    </>
  );
}

/** Web images the owner chose to load: kept in memory, so a remounted row keeps them. */
const loadedImages = keptMap<true>(500);

/** Whether a web image's address is this uam server or the Thread's GitLab host (exactly). */
function trustedImage(url: URL, gitlabHost: string | undefined): boolean {
  return url.origin === window.location.origin || (!!gitlabHost && url.host === gitlabHost.toLowerCase());
}

/** An https address, or null when it does not parse or is not https. */
function httpsUrl(src: string): URL | null {
  try {
    const url = new URL(src);
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** A web image (`img-src https:`): one from a trusted origin loads at once from its host with no referrer, and links to itself; any other waits for a click; one that fails to load is the link card. Inside a link it holds none of its own. */
function RemoteImage({ src, alt }: Readonly<{ src: string; alt: string }>) {
  const gitlabOrigin = useContext(GitLabItemsContext)?.origin;
  const gitlabHost = gitlabOrigin && gitLabWebHost(gitlabOrigin);
  const inLink = useContext(InLinkContext);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(() => loadedImages.has(src));
  const url = httpsUrl(src);
  if (!url) return <ImageNote alt={alt} detail={src} />;
  if (failed) return <ImageNote alt={alt} detail={src} href={inLink ? undefined : src} />;
  if (!loaded && !trustedImage(url, gitlabHost)) {
    return (
      <span className={IMAGE_NOTE}>
        <ImageIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{alt || 'Image'}</span>
        <a
          href={src}
          rel="noopener noreferrer"
          target="_blank"
          title={src}
          className="truncate text-muted hover:underline"
        >
          {url.host}
        </a>
        <button
          type="button"
          aria-label={`Load image from ${url.host}`}
          title="Images from other sites load only when you ask"
          className="shrink-0 rounded-xs text-link underline decoration-link/40 underline-offset-2 hover:decoration-current transition-[scale] duration-100 active:scale-[0.97]"
          onClick={() => {
            loadedImages.set(src, true);
            setLoaded(true);
          }}
        >
          Load image
        </button>
      </span>
    );
  }
  const image = (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cn('h-auto max-h-[480px] w-auto max-w-full rounded-sm', inLink ? 'inline-block' : 'block')}
    />
  );
  if (inLink) return image;
  return (
    <a href={src} rel="noopener noreferrer" target="_blank" className="inline-block max-w-full">
      {image}
    </a>
  );
}

/** A markdown image: by path from the Task's directory; `data:` inline; an https address loads from its host (`RemoteImage`); anything else is a link card. */
export function MdImage({ src, alt }: Readonly<{ src?: string; alt?: string }>) {
  const preview = usePreview();
  const tempRoots = useContext(TempRootContext);
  const sessionId = useContext(SessionContext);
  const workdir = useContext(WorkdirContext);
  const base = useContext(MdBaseContext);
  const inLink = useContext(InLinkContext);
  const text = alt ?? '';
  const path = localPath(src);
  const file = taskFile(src, workdir, base);
  const temporary = sessionId && preview ? tempFile(src, workdir, tempRoots) : null;
  // A temporary path is an explicit owner choice, never an image or discovery request.
  // A web link holds no button of its own.
  if (temporary && inLink) return <ImageNote alt={text} detail={temporary.path} />;
  if (temporary) return <FileLink kind="temp" path={temporary.path} hash={temporary.hash} label={text || undefined} />;
  if (path)
    return sessionId && file ? (
      <LocalImage sessionId={sessionId} path={file.path} alt={text} />
    ) : (
      <ImageNote alt={text} detail={path} />
    );
  if (src && /^(data|blob):/i.test(src))
    return (
      <img
        src={src}
        alt={text}
        loading="lazy"
        decoding="async"
        className="block h-auto max-h-[480px] w-auto max-w-full rounded-sm"
      />
    );
  if (src && /^https:/i.test(src)) return <RemoteImage key={src} src={src} alt={text} />;
  return <ImageNote alt={text} detail={src ?? ''} href={src && /^https?:/i.test(src) ? src : undefined} />;
}
