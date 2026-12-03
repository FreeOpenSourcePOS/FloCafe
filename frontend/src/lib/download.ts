import { DEMO_FILE_PREFIX } from '@shared/demo';
import { isDemoMode } from './demo';

export function downloadBlob(data: Blob, filename: string): void {
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download =
    isDemoMode() && !filename.startsWith(DEMO_FILE_PREFIX)
      ? `${DEMO_FILE_PREFIX}${filename}`
      : filename;
  link.click();
  URL.revokeObjectURL(url);
}
