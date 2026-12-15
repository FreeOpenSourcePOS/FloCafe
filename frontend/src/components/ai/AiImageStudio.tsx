'use client';

import { useEffect, useId, useRef } from 'react';
import { CircleAlert, ImagePlus, Loader2, X } from 'lucide-react';
import { useLocale, useTranslations } from 'use-intl';
import { AI_IMAGE_OPERATIONS, type AiGeneratedAssetView } from '@shared/ai-images';
import { Button } from '@/components/ui/button';
import { aiErrorPresentation } from './ai-errors';
import { AiImageCard } from './AiImageCard';
import { formatCredits } from '@/lib/ai-credits';
import { formatEstimateUsd } from './image-helpers';
import { useAiImageStudio, type ImageFailure } from './useAiImageStudio';

const FIELD =
  'w-full rounded-lg border border-border bg-background p-2 text-sm disabled:opacity-60';

const OP_KEYS = {
  generate: 'imageOpGenerate',
  edit: 'imageOpEdit',
  remove_background: 'imageOpRemoveBackground',
} as const;
const STYLE_KEYS = {
  product: 'imageStyleProduct',
  poster: 'imageStylePoster',
  banner: 'imageStyleBanner',
  social: 'imageStyleSocial',
  artwork: 'imageStyleArtwork',
} as const;

function failureKey(failure: ImageFailure) {
  switch (failure.code) {
    case 'capability_unavailable':
      return 'imagesUnavailable';
    case 'unsupported_operation':
    case 'unsupported_aspect':
      return 'imageErrUnsupported';
    case 'unknown_cost_unacknowledged':
      return 'imageUnknownAckNeeded';
    case 'content_blocked':
      return 'imageErrBlocked';
    case 'claim_unsupported':
      return 'imageErrClaim';
    default:
      return aiErrorPresentation(failure.code).messageKey ?? 'imageErrGeneric';
  }
}

type Props = { active: boolean; onProposed: () => void; seed: AiGeneratedAssetView | null };

/** Create, edit or clean up a picture: the cost is shown first and nothing is spent until Generate. */
export function AiImageStudio({ active, onProposed, seed }: Props) {
  const t = useTranslations('ai');
  const locale = useLocale();
  const studio = useAiImageStudio(active);
  const { options, form, patch, estimate, busy, failure } = studio;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const batchId = useId();
  const promptId = useId();
  const { seedFrom } = studio;
  useEffect(() => {
    if (seed) seedFrom(seed);
  }, [seed, seedFrom]);

  if (!options) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('imageLoading')}
      </p>
    );
  }
  if (!options.available) {
    return (
      <p
        role="note"
        data-testid="ai-images-unavailable"
        className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground"
      >
        {t('imagesUnavailable')}
      </p>
    );
  }

  const supports = (op: (typeof AI_IMAGE_OPERATIONS)[number]) => options.operations.includes(op);
  const needsPhoto = form.operation !== 'generate';
  const hasSource = Boolean(form.upload || form.assetId || form.productId);
  const inCredits = estimate?.basis === 'credits';
  const cost = estimate && !inCredits ? formatEstimateUsd(estimate.costMicros, locale) : null;
  const creditsCost =
    estimate && inCredits && typeof estimate.creditsMicro === 'number'
      ? formatCredits(estimate.creditsMicro, locale)
      : null;
  const unknownOk =
    !estimate || inCredits || estimate.costMicros !== null || studio.unknownAcknowledged;
  const batchOk = form.count === 1 || studio.batchConfirmed;
  const canGenerate =
    !busy &&
    Boolean(estimate) &&
    form.prompt.trim().length > 0 &&
    supports(form.operation) &&
    (!needsPhoto || hasSource) &&
    batchOk &&
    unknownOk;

  return (
    <div className="space-y-3" data-testid="ai-image-studio">
      <p className="text-xs text-muted-foreground">{t('imagesHint')}</p>
      <div className="space-y-2">
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('imageOperation')}</span>
          <select
            className={FIELD}
            disabled={busy}
            value={form.operation}
            onChange={(event) => patch({ operation: event.target.value as typeof form.operation })}
          >
            {AI_IMAGE_OPERATIONS.map((op) => (
              <option key={op} value={op} disabled={!supports(op)}>
                {t(OP_KEYS[op])}
                {supports(op) ? '' : ` — ${t('imageOpNotSupported')}`}
              </option>
            ))}
          </select>
        </label>
        {AI_IMAGE_OPERATIONS.some((op) => !supports(op)) && (
          <p role="note" className="text-xs text-muted-foreground">
            {t('imageUnsupportedNote', { provider: options.provider, model: options.model })}
          </p>
        )}
        <label className="block text-sm" htmlFor={promptId}>
          <span className="mb-1 block font-medium">{t('imagePrompt')}</span>
        </label>
        <textarea
          id={promptId}
          rows={3}
          maxLength={2000}
          dir="auto"
          className={FIELD}
          disabled={busy}
          value={form.prompt}
          onChange={(event) => patch({ prompt: event.target.value })}
        />
        {needsPhoto && (
          <div className="space-y-1 text-sm">
            <span className="block font-medium">{t('imagePhoto')}</span>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-label={t('imageUpload')}
              disabled={busy}
              onChange={(event) => {
                studio.pickUpload(event.target.files?.[0] ?? null);
                event.target.value = '';
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlus size={14} className="me-1" aria-hidden />
                {t('imageUpload')}
              </Button>
              {(form.upload || form.assetId || form.productId) && (
                <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs">
                  <span className="max-w-40 truncate" dir="auto">
                    {form.upload?.name ?? t('imagePhotoCarried')}
                  </span>
                  <button
                    type="button"
                    aria-label={t('imageRemovePhoto')}
                    onClick={() => patch({ upload: null, assetId: null, productId: null })}
                  >
                    <X size={12} aria-hidden />
                  </button>
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{t('imageUploadHint')}</p>
            {studio.uploadError && (
              <p role="alert" className="text-xs text-destructive">
                {t('imageUploadInvalid')}
              </p>
            )}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('imageAspect')}</span>
            <select
              className={FIELD}
              disabled={busy}
              value={form.aspect}
              onChange={(event) => patch({ aspect: event.target.value as typeof form.aspect })}
            >
              <option value="">{t('imageAspectDefault')}</option>
              {options.aspects.map((aspect) => (
                <option key={aspect} value={aspect}>
                  {aspect}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('imageStyle')}</span>
            <select
              className={FIELD}
              disabled={busy}
              value={form.style}
              onChange={(event) => patch({ style: event.target.value as typeof form.style })}
            >
              <option value="">{t('imageStyleNone')}</option>
              {options.styles.map((style) => (
                <option key={style} value={style}>
                  {t(STYLE_KEYS[style])}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('imageCount')}</span>
            <select
              className={FIELD}
              disabled={busy}
              value={form.count}
              onChange={(event) => patch({ count: Number(event.target.value) })}
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div
        role="status"
        aria-live="polite"
        data-testid="ai-image-estimate"
        className="rounded-lg border border-border bg-muted/40 p-2 text-xs"
      >
        {estimate ? (
          <>
            <p className="font-medium">
              {inCredits
                ? creditsCost
                  ? t('imageCreditsEstimated', { credits: creditsCost })
                  : t('imageCreditsUnknown')
                : cost
                  ? t('costEstimated', { cost })
                  : t('imageCostUnknown')}
            </p>
            <p className="text-muted-foreground" dir="auto">
              {estimate.provider} · {estimate.model}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">
            {needsPhoto && !hasSource
              ? t('imageEstimateNeedsPhoto')
              : form.prompt.trim()
                ? t('imageEstimating')
                : t('imageEstimateWaiting')}
          </p>
        )}
      </div>

      {estimate && !inCredits && estimate.costMicros === null && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            disabled={busy}
            checked={studio.unknownAcknowledged}
            onChange={(event) => studio.setUnknownAcknowledged(event.target.checked)}
          />
          <span>{t('imageUnknownAck')}</span>
        </label>
      )}

      {form.count > 1 && (
        <label htmlFor={batchId} className="flex items-start gap-2 text-sm">
          <input
            id={batchId}
            type="checkbox"
            disabled={busy}
            checked={studio.batchConfirmed}
            onChange={(event) => studio.setBatchConfirmed(event.target.checked)}
          />
          <span>{t('imageBatchConfirm', { count: form.count })}</span>
        </label>
      )}

      {failure && (
        <div
          role="alert"
          data-testid="ai-image-error"
          className="flex items-start gap-1.5 text-sm text-destructive"
        >
          <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>{t(failureKey(failure))}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!canGenerate} onClick={() => void studio.generate()}>
          {failure?.retryable && estimate ? t('retry') : t('imageGenerate')}
        </Button>
        {busy && (
          <Button type="button" variant="outline" onClick={studio.stop}>
            {t('stop')}
          </Button>
        )}
      </div>
      {busy && (
        <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden />
          {t('imageGenerating')}
        </p>
      )}

      {studio.incomplete && (
        <p
          role="status"
          data-testid="ai-image-incomplete"
          className="text-sm text-amber-700 dark:text-amber-400"
        >
          {t('imageIncomplete', studio.incomplete)}
        </p>
      )}

      {studio.results.length > 0 && (
        <section className="space-y-2" aria-label={t('imagesTitle')}>
          {studio.results.map((asset) => (
            <AiImageCard
              key={asset.id}
              assetId={asset.id}
              asset={asset}
              onRegenerate={studio.seedFrom}
              onProposed={onProposed}
            />
          ))}
        </section>
      )}
      {studio.recent.length > 0 && (
        <section className="space-y-2" aria-label={t('imageRecent')}>
          <h3 className="text-sm font-medium">{t('imageRecent')}</h3>
          {studio.recent.map((asset) => (
            <AiImageCard
              key={asset.id}
              assetId={asset.id}
              asset={asset}
              onRegenerate={studio.seedFrom}
              onProposed={onProposed}
            />
          ))}
        </section>
      )}
    </div>
  );
}
