import { useEffect, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type ApiClient, type Artifact, type ArtifactVersion } from '../api';
import { timeAgo } from '../components/common';
import { formatSize } from './attachments';
import { plural } from './plural';
import type { PreviewTarget } from './previewContext';

/** What a version holds and when it was published. */
export const versionFacts = (v: ArtifactVersion) =>
  `${plural(v.files, 'file')} · ${formatSize(v.bytes)} · ${timeAgo(v.at)}`;

/** A version's page in the preview panel, framed as a page of the Thread's folder is. */
export function versionTarget(
  api: ApiClient,
  sessionId: string,
  artifact: Artifact,
  v: ArtifactVersion,
): PreviewTarget {
  return {
    url: api.artifactUrl(sessionId, artifact.id, v.version),
    name: artifact.title,
    description: `${artifact.source}, version ${v.version}`,
    frameable: true,
    published: { artifact: artifact.id, version: v.version },
  };
}

// One list request per Thread and revision while it is in flight, shared by the Thread's cards, column and panels.
const reading = new Map<string, Promise<Artifact[]>>();
function readArtifacts(api: ApiClient, sessionId: string, revision: number): Promise<Artifact[]> {
  const key = `${sessionId}\n${revision}`;
  let list = reading.get(key);
  if (!list) {
    list = api.artifacts(sessionId);
    reading.set(key, list);
    const forget = () => {
      reading.delete(key);
    };
    list.then(forget, forget);
  }
  return list;
}

/** The Thread's published pages, newest first, read again when its `artifacts_revision` changes. */
export function useArtifacts(sessionId: string, revision: number) {
  const api = useApi();
  const [list, setList] = useState<Artifact[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    readArtifacts(api, sessionId, revision).then(
      (next) => {
        if (live) {
          setList(next);
          setError('');
        }
      },
      (err: unknown) => {
        if (live) setError(describeError(err));
      },
    );
    return () => {
      live = false;
    };
  }, [api, sessionId, revision]);
  return { list, setList, error };
}
