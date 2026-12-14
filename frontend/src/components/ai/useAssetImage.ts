'use client';

import { useEffect, useState } from 'react';
import type { AiGeneratedAssetView } from '@shared/ai-images';
import { fetchAsset, fetchAssetBlob } from './image-helpers';

export type AssetImageState = {
  asset: AiGeneratedAssetView | null;
  blob: Blob | null;
  url: string | null;
  status: 'loading' | 'ready' | 'failed';
};

/** One generated image: its record and an object URL for the preview, revoked on unmount. */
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
    let objectUrl: string | null = null;
    void Promise.all([
      known ? Promise.resolve(known) : fetchAsset(id),
      fetchAssetBlob(id, abort.signal).catch(() => null),
    ]).then(([asset, blob]) => {
      if (abort.signal.aborted) return;
      if (!blob) {
        setState({ asset, blob: null, url: null, status: 'failed', request });
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      setState({ asset, blob, url: objectUrl, status: 'ready', request });
    });
    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, known, request]);

  return state.request === request ? state : { ...state, status: 'loading' };
}
