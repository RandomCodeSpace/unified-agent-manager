/** It plays on neither behind another tab nor once it is closed. */
const stopsWhenGone = (media: HTMLMediaElement | null) => () => media?.pause();

/** A PDF, audio or video file shown in place, with the browser's own viewer or player; null for any other kind. */
export function FileMedia({ kind, url, name }: Readonly<{ kind: string; url: string; name: string }>) {
  if (kind === 'pdf')
    return (
      <iframe src={url} title={`Preview ${name}`} referrerPolicy="no-referrer" className="min-h-96 w-full flex-1" />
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
        className="max-h-[70vh] w-full"
        aria-label={name}
      />
    );
  if (kind === 'audio')
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <audio ref={stopsWhenGone} src={url} controls preload="metadata" className="w-full" aria-label={name} />;
  return null;
}
