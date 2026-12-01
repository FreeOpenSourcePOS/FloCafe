/**
 * The one switch every feature asks before reaching outside the app or touching a
 * physical device. It has no dependencies so that any module may import it.
 */
import * as path from 'node:path';

export const DEMO_DIRECTORY = 'demo-environment';

let realUserData: string | null = null;

/** True while the process runs against the separate demo environment. */
export function isDemoMode(): boolean {
  return realUserData !== null;
}

export function activateDemoRuntime(realDirectory: string): void {
  realUserData = path.resolve(realDirectory);
}

export function deactivateDemoRuntime(): void {
  realUserData = null;
}

/** The live `userData` directory, known only while Demo mode is active. */
export function realUserDataDirectory(): string | null {
  return realUserData;
}

export function demoDirectory(realDirectory: string): string {
  return path.join(path.resolve(realDirectory), DEMO_DIRECTORY);
}

export class DemoModeError extends Error {
  readonly code = 'demo_mode';

  constructor(feature: string) {
    super(`${feature} is unavailable in Demo mode`);
    this.name = 'DemoModeError';
  }
}
