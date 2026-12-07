import { capturePostHogBoundaryError } from '@/lib/posthog-client';

export interface ReportRendererErrorResult {
  readonly sent: boolean;
  readonly correlationId?: string;
}

/** Forwards caught render exceptions to anonymous telemetry via Electron IPC;
 * returns delivery status and authoritative correlationId without rejecting. */
export async function reportRendererError(
  error: Error & { digest?: string },
  route?: string,
  correlationId?: string,
): Promise<ReportRendererErrorResult> {
  capturePostHogBoundaryError(error);
  try {
    const result = await window.electronAPI?.reportRendererError?.({
      message: error.message,
      stack: error.stack,
      digest: error.digest,
      route: route ?? (typeof window !== 'undefined' ? window.location.pathname : undefined),
      ...(correlationId ? { correlationId } : {}),
    });
    return {
      sent: result?.success ?? false,
      ...(typeof result?.correlationId === 'string' && result.correlationId.length > 0
        ? { correlationId: result.correlationId }
        : {}),
    };
  } catch {
    return { sent: false };
  }
}
