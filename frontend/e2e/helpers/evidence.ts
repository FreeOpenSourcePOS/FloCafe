import fs from 'node:fs';
import path from 'node:path';
import type { Page, PageScreenshotOptions } from '@playwright/test';

export function getEvidenceDir(): string {
  return (process.env.E2E_EVIDENCE_DIR || '').trim();
}

export async function captureEvidenceScreenshot(
  page: Page,
  filename: string,
  options?: Omit<PageScreenshotOptions, 'path'>,
): Promise<void> {
  const dir = getEvidenceDir();
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({
    ...options,
    path: path.join(dir, filename),
  });
}
