'use client';

import { useState } from 'react';
import { Download, ImageOff, RefreshCw, Paperclip } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { AiGeneratedAssetView } from '@shared/ai-images';
import { Button } from '@/components/ui/button';
import { AiImageAttach } from './AiImageAttach';
import { assetFileName, saveBlob } from './image-helpers';
import { useAssetImage } from './useAssetImage';

type Props = {
  assetId: string;
  asset?: AiGeneratedAssetView | null;
  /** Opens the image form with this image's prompt, so a new estimate is shown first. */
  onRegenerate?: (asset: AiGeneratedAssetView) => void;
  onProposed: () => void;
};

/** One generated image with preview, Regenerate, Download and Attach to product. */
export function AiImageCard({ assetId, asset: known, onRegenerate, onProposed }: Props) {
  const t = useTranslations('ai');
  const [attempt, setAttempt] = useState(0);
  const [attaching, setAttaching] = useState(false);
  const { asset, blob, url, status } = useAssetImage(assetId, known, attempt);

  return (
    <figure
      data-testid="ai-image-card"
      className="space-y-2 rounded-xl border border-border bg-background p-2 text-xs"
    >
      {status === 'ready' && url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a blob: preview; next/image cannot load it
        <img
          src={url}
          alt={t('imageAlt', { prompt: asset?.prompt ?? '' })}
          className="max-h-64 w-full rounded-lg object-contain"
        />
      ) : status === 'failed' ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-2 rounded-lg bg-muted p-3 text-muted-foreground"
        >
          <span className="flex items-center gap-1.5">
            <ImageOff size={14} aria-hidden />
            {t('imageLoadFailed')}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAttempt((n) => n + 1)}
          >
            {t('retry')}
          </Button>
        </div>
      ) : (
        <div
          role="status"
          className="h-32 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
        >
          <span className="sr-only">{t('imageLoading')}</span>
        </div>
      )}
      {asset && (
        <figcaption className="text-muted-foreground" dir="auto">
          {asset.prompt}
        </figcaption>
      )}
      <div className="flex flex-wrap gap-2">
        {asset && onRegenerate && (
          <Button type="button" size="sm" variant="outline" onClick={() => onRegenerate(asset)}>
            <RefreshCw size={13} className="me-1" aria-hidden />
            {t('imageRegenerate')}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!blob || !asset}
          onClick={() => blob && asset && saveBlob(blob, assetFileName(asset))}
        >
          <Download size={13} className="me-1" aria-hidden />
          {t('imageDownload')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!blob}
          aria-expanded={attaching}
          onClick={() => setAttaching((open) => !open)}
        >
          <Paperclip size={13} className="me-1" aria-hidden />
          {t('imageAttach')}
        </Button>
      </div>
      {attaching && blob && (
        <AiImageAttach
          assetId={assetId}
          blob={blob}
          defaultProductId={asset?.sourceProductId}
          onProposed={onProposed}
          onClose={() => setAttaching(false)}
        />
      )}
    </figure>
  );
}
