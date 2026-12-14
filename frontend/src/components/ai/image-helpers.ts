import type { AiGeneratedAssetView } from '@shared/ai-images';
import api from '@/lib/api';
import { compressCroppedImage } from '@/lib/image-utils';

/** Loads a generated image with the bearer token; an <img src> cannot authenticate. */
export async function fetchAssetBlob(id: string, signal?: AbortSignal): Promise<Blob> {
  const { data } = await api.get(`/ai/images/${encodeURIComponent(id)}/file`, {
    responseType: 'blob',
    signal,
  });
  return data as Blob;
}

export async function fetchAsset(id: string): Promise<AiGeneratedAssetView | null> {
  try {
    const { data } = await api.get(`/ai/images/${encodeURIComponent(id)}`);
    return (data?.asset as AiGeneratedAssetView) ?? null;
  } catch {
    return null;
  }
}

export function assetFileName(asset: Pick<AiGeneratedAssetView, 'id' | 'mimeType'>): string {
  const ext = asset.mimeType.slice('image/'.length).replace('jpeg', 'jpg');
  return `flo-image-${asset.id.slice(0, 8)}.${ext}`;
}

/** Saves a blob through a temporary link. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The page's CSP allows data: but not blob: images, so previews and resizing use data URIs. */
export function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('image could not be read'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('image failed to load'));
    image.src = url;
  });
}

/**
 * Shrinks a generated image to the product picture limit (about 37 KB as a data URI) with the
 * product form's own encoder, centre-cropped to a square. Null when it cannot be made small enough.
 */
export async function downscaleForProduct(blob: Blob): Promise<string | null> {
  try {
    const image = await loadImage(await blobToDataUri(blob));
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) return null;
    return compressCroppedImage(image, {
      x: (image.naturalWidth - side) / 2,
      y: (image.naturalHeight - side) / 2,
      width: side,
      height: side,
    });
  } catch {
    return null;
  }
}

/** USD estimate for display; null (unknown) is never shown as zero. */
export function formatEstimateUsd(costMicros: number | null, locale: string): string | null {
  if (costMicros === null || !Number.isFinite(costMicros)) return null;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 4,
  }).format(costMicros / 1_000_000);
}
