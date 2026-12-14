'use client';

import { useEffect, useState } from 'react';
import type { AiGeneratedAssetView } from '@shared/ai-images';
import { blobToDataUri, fetchAsset, fetchAssetBlob } from './image-helpers';

export type AssetImageState = {
  asset: AiGeneratedAssetView | null;
  blob: Blob | null;
  url: string | null;
  status: 'loading' | 'ready' | 'failed';
};

/** One generated image: its record and a data URI for the preview (the CSP blocks blob: images). */
export function useAssetImage(
  id: string,
  known?: AiGeneratedAssetView | null,
  attempt = 0,
): AssetImageState {
  const request = `${id}:${attempt}`;
  const [state, setState] = useState<AssetImageState & { request: string }>({
    asset: known ?? null,
    blob: null,
    url: null,
    status: 'loading',
    request,
  });

  useEffect(() => {
    const abort = new AbortController();
    void Promise.all([
      known ? Promise.resolve(known) : fetchAsset(id),
      fetchAssetBlob(id, abort.signal).catch(() => null),
    ]).then(async ([asset, blob]) => {
      const url = blob ? await blobToDataUri(blob).catch(() => null) : null;
      if (abort.signal.aborted) return;
      if (!blob || !url) {
        setState({ asset, blob: null, url: null, status: 'failed', request });
        return;
      }
      setState({ asset, blob, url, status: 'ready', request });
    });
    return () => abort.abort();
  }, [id, known, request]);

  return state.request === request ? state : { ...state, status: 'loading' };
}
