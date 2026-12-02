import type { TableQrFormat } from '@shared/table-qr';

export type RenderedCard = { id: string; kind: 'table' | 'counter'; label: string; svg: string };

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

const toDataUrl = (svg: string) =>
  `data:image/svg+xml;base64,${toBase64(new TextEncoder().encode(svg))}`;

/** The cards as a printable page. Each card is an image, so nothing in a design can run code. */
export function buildCardsHtml(
  cards: readonly RenderedCard[],
  format: Extract<TableQrFormat, 'card_a6' | 'sheet_a4' | 'sheet_letter'>,
  title: string,
): string {
  const single = format === 'card_a6';
  const page = single ? '105mm 148mm' : format === 'sheet_a4' ? 'A4' : 'Letter';
  const images = cards
    .map((card) => `<div class="card"><img alt="" src="${toDataUrl(card.svg)}"></div>`)
    .join('');
  const safeTitle = title.replace(/[<>&"]/g, '');
  const css = single
    ? '.card{width:105mm;height:148mm;page-break-after:always}.card img{width:105mm;height:148mm}'
    : '.sheet{display:grid;grid-template-columns:repeat(2,90mm);gap:4mm;justify-content:center;padding:8mm 0}.card{width:90mm;height:126.9mm;break-inside:avoid}.card img{width:90mm;height:126.9mm}';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>@page{size:${page};margin:${single ? '0' : '6mm'}}*{box-sizing:border-box}body{margin:0}${css}</style></head><body>${single ? images : `<div class="sheet">${images}</div>`}</body></html>`;
}

/** Draws one card to a PNG at 10 pixels per millimetre. */
export async function cardToPng(svg: string): Promise<Blob> {
  const image = new Image();
  image.decoding = 'async';
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('The card could not be drawn'));
  });
  image.src = toDataUrl(svg);
  await loaded;
  const canvas = document.createElement('canvas');
  canvas.width = 1050;
  canvas.height = 1480;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The card could not be drawn');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The card could not be saved'))),
      'image/png',
    ),
  );
}

/** A logo scaled to fit the middle of a code, as a small PNG. */
export async function prepareLogo(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png');
}

export const safeFileName = (value: string) =>
  value.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'code';
