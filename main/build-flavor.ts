import { REVIEW_CHANNEL_POLICY, type DistributionChannel } from '../shared/review-prompt';

export function isStoreBuild(): boolean {
  const mas =
    process.env.MAS_BUILD === '1' || (process as NodeJS.Process & { mas?: boolean }).mas === true;
  const msix =
    process.platform === 'win32' && process.execPath.toLowerCase().includes('windowsapps');
  return mas || msix;
}

/** Where this copy came from, which decides the review destination. `isStoreBuild()` is unchanged. */
export function resolveDistributionChannel(): DistributionChannel {
  const processMas = (process as NodeJS.Process & { mas?: boolean }).mas === true;
  if (process.env.MAS_BUILD === '1' || processMas) return 'mas';
  if (process.platform === 'win32' && process.execPath.toLowerCase().includes('windowsapps')) {
    return 'msstore';
  }
  if (process.platform === 'linux') {
    if (process.env.SNAP) return 'snap';
    if (process.env.FLATPAK_ID) return 'flatpak';
    if (process.env.APPIMAGE) return 'appimage';
  }
  return 'direct';
}

/** Help-menu entry for the always-available review button, on channels that show it. */
export function reviewMenuItems(send: () => void): { label: string; click: () => void }[] {
  return REVIEW_CHANNEL_POLICY[resolveDistributionChannel()].persistentButton
    ? [{ label: 'Leave a Review', click: send }]
    : [];
}
