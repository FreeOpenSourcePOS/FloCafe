'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiGeneratedAssetView,
  AiImageAspect,
  AiImageEstimate,
  AiImageOperation,
  AiImageStyle,
} from '@shared/ai-images';
import { AI_IMAGE_SOURCE_MAX_BYTES } from '@shared/ai-images';
import api from '@/lib/api';
import { isCanceledError } from './panel-helpers';

export type ImageOptions =
  | {
      available: true;
      provider: string;
      model: string;
      operations: AiImageOperation[];
      aspects: AiImageAspect[];
      styles: AiImageStyle[];
      allAspects: AiImageAspect[];
    }
  | { available: false; reason?: string; styles: AiImageStyle[]; allAspects: AiImageAspect[] };

export type ImageForm = {
  operation: AiImageOperation;
  prompt: string;
  aspect: AiImageAspect | '';
  style: AiImageStyle | '';
  count: number;
  /** An uploaded photo for an edit, as a data URI. */
  upload: { name: string; dataUri: string } | null;
  /** Source carried from an earlier image, used when nothing is uploaded. */
  assetId: string | null;
  productId: string | null;
};

export const EMPTY_IMAGE_FORM: ImageForm = {
  operation: 'generate',
  prompt: '',
  aspect: '',
  style: '',
  count: 1,
  upload: null,
  assetId: null,
  productId: null,
};

export type ImageFailure = { code: string; message: string; retryable: boolean };
export type EstimateState = { key: string; estimate: AiImageEstimate } | null;

const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp'];

function requestBody(form: ImageForm) {
  return {
    operation: form.operation,
    prompt: form.prompt.trim(),
    count: form.count,
    ...(form.aspect ? { aspect: form.aspect } : {}),
    ...(form.style ? { style: form.style } : {}),
    ...(form.operation !== 'generate'
      ? form.upload
        ? { sourceImage: form.upload.dataUri }
        : {
            ...(form.assetId ? { assetId: form.assetId } : {}),
            ...(form.productId ? { productId: form.productId } : {}),
          }
      : {}),
  };
}

const formKey = (form: ImageForm) => JSON.stringify(requestBody(form));
/** The price does not depend on the photo, so a multi-megabyte upload is not re-sent to estimate. */
function estimateBody(key: string) {
  const body = JSON.parse(key) as Record<string, unknown>;
  // The server only checks that a source was chosen.
  return body.sourceImage ? { ...body, sourceImage: 'attached' } : body;
}
const toFailure = (error: unknown): ImageFailure => {
  const data = (
    error as { response?: { data?: { code?: string; error?: string; retryable?: boolean } } }
  )?.response?.data;
  return {
    code: data?.code ?? 'provider_error',
    message: typeof data?.error === 'string' ? data.error : '',
    retryable: data?.retryable !== false,
  };
};

/** State of the image form: options, a fresh estimate per input set, the job and its results. */
export function useAiImageStudio(active: boolean) {
  const [options, setOptions] = useState<ImageOptions | null>(null);
  const [form, setForm] = useState<ImageForm>(EMPTY_IMAGE_FORM);
  const [estimate, setEstimate] = useState<EstimateState>(null);
  const [estimateFailed, setEstimateFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ImageFailure | null>(null);
  const [results, setResults] = useState<AiGeneratedAssetView[]>([]);
  const [recent, setRecent] = useState<AiGeneratedAssetView[]>([]);
  const [batchConfirmed, setBatchConfirmed] = useState(false);
  // The unknown-cost acknowledgement belongs to one input set; changing anything clears it.
  const [ackKey, setAckKey] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<{ made: number; count: number } | null>(null);
  const [uploadError, setUploadError] = useState<'type' | 'size' | 'read' | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadRecent = useCallback(async () => {
    try {
      const { data } = await api.get('/ai/images', { params: { limit: 12 } });
      setRecent(Array.isArray(data?.assets) ? data.assets : []);
    } catch {
      /* the list is a convenience; the form still works */
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api
      .get('/ai/images/options')
      .then(({ data }) => !cancelled && setOptions(data as ImageOptions))
      .catch(() => !cancelled && setOptions({ available: false, styles: [], allAspects: [] }));
    api
      .get('/ai/images', { params: { limit: 12 } })
      .then(({ data }) => !cancelled && setRecent(Array.isArray(data?.assets) ? data.assets : []))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active]);

  // The estimate follows the inputs; a stale one never enables Generate.
  const key = formKey(form);
  const hasSource =
    form.operation === 'generate' || Boolean(form.upload || form.assetId || form.productId);
  const ready = form.prompt.trim().length > 0 && options?.available === true && hasSource;
  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setEstimateFailed(false);
      api
        .post('/ai/images/estimate', estimateBody(key), { signal: abort.signal })
        .then(({ data }) => setEstimate({ key, estimate: data.estimate as AiImageEstimate }))
        .catch((error: unknown) => {
          if (isCanceledError(error)) return;
          setEstimate(null);
          setEstimateFailed(true);
          setFailure(toFailure(error));
        });
    }, 400);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [key, ready]);

  const patch = useCallback((next: Partial<ImageForm>) => {
    setFailure(null);
    setIncomplete(null);
    if ('count' in next) setBatchConfirmed(false);
    setForm((prev) => ({ ...prev, ...next }));
  }, []);

  const pickUpload = useCallback(
    (file: File | null) => {
      setUploadError(null);
      if (!file) return patch({ upload: null });
      if (!ACCEPTED.includes(file.type)) return setUploadError('type');
      if (file.size > AI_IMAGE_SOURCE_MAX_BYTES) return setUploadError('size');
      const reader = new FileReader();
      reader.onload = () =>
        patch({
          upload: { name: file.name, dataUri: String(reader.result) },
          assetId: null,
          productId: null,
        });
      reader.onerror = () => setUploadError('read');
      reader.readAsDataURL(file);
    },
    [patch],
  );

  const generate = useCallback(async () => {
    if (busy || estimate?.key !== key) return;
    const unknownCost = estimate.estimate.costMicros === null;
    if (unknownCost && ackKey !== key) return;
    const abort = new AbortController();
    abortRef.current = abort;
    setBusy(true);
    setFailure(null);
    try {
      const { data } = await api.post(
        '/ai/images/generate',
        {
          ...JSON.parse(key),
          confirmed: true,
          ...(unknownCost ? { acknowledgeUnknownCost: true } : {}),
        },
        { signal: abort.signal, timeout: 200_000 },
      );
      const made = data.assets as AiGeneratedAssetView[];
      setResults((prev) => [...made, ...prev]);
      setIncomplete(
        typeof data.incomplete === 'string' && made.length < form.count
          ? { made: made.length, count: form.count }
          : null,
      );
      void loadRecent();
    } catch (error: unknown) {
      if (!isCanceledError(error)) {
        const next = toFailure(error);
        // The server wants the acknowledgement: show the notice and ask again.
        if (next.code === 'unknown_cost_unacknowledged') setAckKey(null);
        setFailure(next);
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }, [ackKey, busy, estimate, form.count, key, loadRecent]);

  const stop = useCallback(() => abortRef.current?.abort(), []);
  useEffect(() => () => abortRef.current?.abort(), []);

  /** Refill the form from an earlier image; a new estimate is shown before anything is spent. */
  const seedFrom = useCallback((asset: AiGeneratedAssetView) => {
    setFailure(null);
    setIncomplete(null);
    setAckKey(null);
    setBatchConfirmed(false);
    // The estimate is kept: it is matched to the inputs by key, and the same inputs need no refetch.
    setForm({
      ...EMPTY_IMAGE_FORM,
      operation: asset.operation,
      prompt: asset.prompt,
      aspect: asset.aspect ?? '',
      assetId: asset.sourceAssetId,
      productId: asset.sourceProductId,
    });
  }, []);

  return {
    options,
    form,
    patch,
    estimate: estimate?.key === key ? estimate.estimate : null,
    estimateFailed,
    busy,
    failure,
    results,
    recent: recent.filter((item) => !results.some((r) => r.id === item.id)).slice(0, 6),
    uploadError,
    batchConfirmed,
    setBatchConfirmed,
    unknownAcknowledged: ackKey === key,
    setUnknownAcknowledged: (on: boolean) => setAckKey(on ? key : null),
    incomplete,
    pickUpload,
    generate,
    stop,
    seedFrom,
  };
}
