import { app, BrowserWindow, ipcMain } from 'electron';
import log from 'electron-log/main';
import * as path from 'node:path';
import {
  isRasterRenderRequest,
  isRasterRenderResult,
  type RasterIpcResultMessage,
  type RasterRenderRequest,
  type RasterRenderResult,
  type RasterStyle,
  type RasterSemanticUnit,
  type RasterSemanticLineGroup,
  type RasterTextLayout,
} from '../../shared/print/raster';
import { applyTextSizeToLine, type PrinterTextSize } from '../../shared/print/text-size';
import {
  isThermalTextRepresentable,
  type ThermalPrinterCapabilities,
} from '../../shared/print/thermal-capabilities';
import { paintRasterRequest } from '../../shared/print/raster-canvas';

const DEFAULT_RENDER_TIMEOUT_MS = 15_000;
const MAX_RENDER_TIMEOUT_MS = 2_147_483_647;
export const RASTER_READY_TIMEOUT_DETAIL = 'Raster surface readiness timed out';

/** Self-contained page with no navigation, network access, or Node integration. */
export function rasterRendererHtml(): string {
  return `<!doctype html><meta charset="utf-8"><title>Flo raster surface</title>
<style>html,body{margin:0;padding:0;background:#fff}canvas{display:block}</style>
<script>
const paintRasterRequest = ${paintRasterRequest.toString()};
(() => {
  const api = window.__floRaster;
  if (!api) return;
  const familyName = (value) => /^[A-Za-z0-9 _-]{1,64}$/.test(value);
  const makeFailure = (request, code, detail) => ({ version: 1, requestId: request.requestId, ok: false, code, detail });
  const loadedFonts = new Map();
  const render = async (request) => {
    if (!request || request.version !== 1 || typeof request.text !== 'string' || typeof request.financial !== 'boolean' || (request.bundledFont !== undefined && (!request.bundledFont || !familyName(request.bundledFont.family)))) {
      return makeFailure(request || { requestId: '' }, 'invalid-request', 'Raster request failed validation');
    }
    try {
      if (request.bundledFont) {
        const fontKey = request.bundledFont.family + '|' + request.bundledFont.dataUrl;
        let font = loadedFonts.get(fontKey);
        if (!font) {
          font = new FontFace(request.bundledFont.family, 'url(' + request.bundledFont.dataUrl + ')');
          try {
            await font.load();
            document.fonts.add(font);
            loadedFonts.set(fontKey, font);
          } catch (error) {
            return makeFailure(request, 'font-unavailable', error instanceof Error ? error.message : String(error));
          }
        }
      }
      return paintRasterRequest(request, () => document.createElement('canvas'));
    } catch (error) {
      return makeFailure(request, 'render-failed', error instanceof Error ? error.message : String(error));
    }
  };
  api.onRequest(async (message) => {
    const request = message && message.request;
    api.sendResult({ version: 1, result: await render(request) });
  });
})();
</script>`;
}

type RasterSurface = Pick<
  BrowserWindow,
  'isDestroyed' | 'close' | 'on' | 'removeListener' | 'webContents'
>;

export interface RasterRendererOptions {
  readonly preloadPath?: string;
  readonly windowFactory?: (options: Electron.BrowserWindowConstructorOptions) => RasterSurface;
  readonly ipc?: Pick<Electron.IpcMain, 'on' | 'removeListener'>;
  readonly timeoutMs?: number;
  readonly onActivity?: () => void;
}

/** Main-process owner for the dedicated, hidden Chromium raster surface. */
export class ChromiumRasterRenderer {
  private readonly surface: RasterSurface;
  private readonly timeoutMs: number;
  private readonly ipc: Pick<Electron.IpcMain, 'on' | 'removeListener'>;
  private readonly onActivity?: () => void;
  private readonly pending = new Map<
    string,
    { resolve: (result: RasterRenderResult) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private ready: Promise<void>;
  private readyResolve!: () => void;
  private readyTimer!: ReturnType<typeof setTimeout>;
  private readySettled = false;
  private readyError: string | null = null;
  private destroyed = false;
  private activeRenders = 0;
  private readonly onResult = (event: Electron.IpcMainEvent, result: unknown): void => {
    if (!this.isSurfaceSender(event.sender) || !result || typeof result !== 'object') return;
    const message = result as Partial<RasterIpcResultMessage>;
    const candidate: unknown = message.result;
    if (!candidate || typeof candidate !== 'object') return;
    const candidateRecord = candidate as { version?: unknown; requestId?: unknown };
    if (
      message.version !== 1 ||
      candidateRecord.version !== 1 ||
      typeof candidateRecord.requestId !== 'string'
    )
      return;
    const requestId = candidateRecord.requestId;
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.resolve(
      isRasterRenderResult(candidate)
        ? candidate
        : {
            version: 1,
            requestId,
            ok: false,
            code: 'render-failed',
            detail: 'Raster renderer returned an invalid result',
          },
    );
  };
  private readonly createdAt = Date.now();
  /** Milliseconds from window creation to each start-up step that happened. */
  private readonly startupSteps: { preload?: number; loaded?: number; preloadError?: number } = {};
  private readonly markStep = (step: keyof typeof this.startupSteps): void => {
    this.startupSteps[step] ??= Date.now() - this.createdAt;
  };
  private readonly onPreload = (event: Electron.IpcMainEvent): void => {
    if (this.isSurfaceSender(event.sender)) this.markStep('preload');
  };
  private readonly onLoaded = (): void => this.markStep('loaded');
  private readonly onPreloadError = (): void => this.markStep('preloadError');
  private readonly onReady = (event: Electron.IpcMainEvent): void => {
    if (this.isSurfaceSender(event.sender)) this.settleReady();
  };
  private readonly onLoadFailure = (
    _event: Electron.Event,
    errorCode: number,
    errorDescription: string,
  ): void => {
    this.failSurface(`Raster surface failed to load (${errorCode}): ${errorDescription}`);
  };
  private readonly onSurfaceClosed = (): void => {
    this.failSurface('Raster surface was closed');
  };
  private readonly onRenderProcessGone = (): void => {
    this.failSurface('Raster renderer process exited');
  };
  private readonly onBlockedNavigation = (event: Electron.Event): void => {
    event.preventDefault();
  };

  constructor(options: RasterRendererOptions = {}) {
    const configuredTimeoutMs = Number(process.env.RASTER_RENDER_TIMEOUT_MS);
    const renderTimeoutMs =
      Number.isFinite(configuredTimeoutMs) &&
      Number.isInteger(configuredTimeoutMs) &&
      configuredTimeoutMs > 0 &&
      configuredTimeoutMs <= MAX_RENDER_TIMEOUT_MS
        ? configuredTimeoutMs
        : DEFAULT_RENDER_TIMEOUT_MS;
    this.timeoutMs = options.timeoutMs ?? renderTimeoutMs;
    this.ipc = options.ipc ?? ipcMain;
    this.onActivity = options.onActivity;
    this.ready = new Promise<void>((resolve) => {
      this.readyResolve = resolve;
    });
    const windowFactory =
      options.windowFactory ?? ((windowOptions) => new BrowserWindow(windowOptions));
    this.surface = windowFactory({
      show: false,
      width: 1,
      height: 1,
      webPreferences: {
        preload: options.preloadPath ?? path.join(__dirname, '../raster-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.ipc.on('flo:raster-preload', this.onPreload);
    this.ipc.on('flo:raster-ready', this.onReady);
    this.ipc.on('flo:raster-result', this.onResult);
    this.surface.on('closed', this.onSurfaceClosed);
    this.surface.webContents.on('did-finish-load', this.onLoaded);
    this.surface.webContents.on('preload-error', this.onPreloadError);
    this.surface.webContents.on('did-fail-load', this.onLoadFailure);
    this.surface.webContents.on('render-process-gone', this.onRenderProcessGone);
    this.surface.webContents.on('will-navigate', this.onBlockedNavigation);
    this.surface.webContents.on('will-redirect', this.onBlockedNavigation);
    this.surface.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    this.readyTimer = setTimeout(() => {
      this.logStartupTimeout();
      this.failSurface(RASTER_READY_TIMEOUT_DETAIL);
    }, this.timeoutMs);
    void this.surface.webContents.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(rasterRendererHtml())}`,
    );
  }

  private isSurfaceSender(sender: Electron.WebContents): boolean {
    // Reading webContents on a closed window throws, so check the surface first.
    if (this.isDestroyed()) return false;
    return sender === this.surface.webContents;
  }

  /** Local app.log only: which start-up step was reached, and when. No receipt content. */
  private logStartupTimeout(): void {
    const { preload, loaded, preloadError } = this.startupSteps;
    const ms = (value: number | undefined): string => (value === undefined ? 'never' : `${value}`);
    log.warn(
      `[Print] raster surface not ready after ${Date.now() - this.createdAt} ms: ` +
        `preload_ms=${ms(preload)} preload_error_ms=${ms(preloadError)} page_loaded_ms=${ms(loaded)}`,
    );
  }

  private settleReady(error?: string): void {
    if (error && !this.readyError) this.readyError = error;
    if (this.readySettled) return;
    this.readySettled = true;
    clearTimeout(this.readyTimer);
    this.readyResolve();
  }

  private failSurface(detail: string): void {
    this.destroyed = true;
    this.settleReady(detail);
    for (const [requestId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({ version: 1, requestId, ok: false, code: 'render-failed', detail });
    }
    this.pending.clear();
    this.ipc.removeListener('flo:raster-preload', this.onPreload);
    this.ipc.removeListener('flo:raster-ready', this.onReady);
    this.ipc.removeListener('flo:raster-result', this.onResult);
    if (!this.surface.isDestroyed()) {
      this.surface.removeListener('closed', this.onSurfaceClosed);
      this.surface.webContents.removeListener('did-finish-load', this.onLoaded);
      this.surface.webContents.removeListener('preload-error', this.onPreloadError);
      this.surface.webContents.removeListener('did-fail-load', this.onLoadFailure);
      this.surface.webContents.removeListener('render-process-gone', this.onRenderProcessGone);
      this.surface.webContents.removeListener('will-navigate', this.onBlockedNavigation);
      this.surface.webContents.removeListener('will-redirect', this.onBlockedNavigation);
      try {
        this.surface.close();
      } catch {}
    }
  }

  async render(request: unknown): Promise<RasterRenderResult> {
    if (!isRasterRenderRequest(request)) {
      const requestId =
        request &&
        typeof request === 'object' &&
        'requestId' in request &&
        typeof request.requestId === 'string'
          ? request.requestId
          : '';
      return {
        version: 1,
        requestId,
        ok: false,
        code: 'invalid-request',
        detail: 'Raster request failed validation',
      };
    }
    if (this.destroyed || this.surface.isDestroyed()) {
      return {
        version: 1,
        requestId: request.requestId,
        ok: false,
        code: 'render-failed',
        detail: this.readyError ?? 'Raster surface is unavailable',
      };
    }
    this.activeRenders += 1;
    try {
      this.onActivity?.();
      await this.ready;
      if (this.readyError)
        return {
          version: 1,
          requestId: request.requestId,
          ok: false,
          code: 'render-failed',
          detail: this.readyError,
        };
      return await new Promise<RasterRenderResult>((resolve) => {
        if (this.pending.has(request.requestId)) {
          resolve({
            version: 1,
            requestId: request.requestId,
            ok: false,
            code: 'render-failed',
            detail: 'Duplicate raster request ID',
          });
          return;
        }
        const timer = setTimeout(() => {
          this.pending.delete(request.requestId);
          resolve({
            version: 1,
            requestId: request.requestId,
            ok: false,
            code: 'render-failed',
            detail: 'Raster rendering timed out',
          });
        }, this.timeoutMs);
        this.pending.set(request.requestId, { resolve, timer });
        try {
          this.surface.webContents.send('flo:raster-request', { version: 1, request });
        } catch (error) {
          clearTimeout(timer);
          this.pending.delete(request.requestId);
          resolve({
            version: 1,
            requestId: request.requestId,
            ok: false,
            code: 'render-failed',
            detail: error instanceof Error ? error.message : 'Raster surface is unavailable',
          });
        }
      });
    } finally {
      this.activeRenders = Math.max(0, this.activeRenders - 1);
    }
  }

  hasActiveRenders(): boolean {
    return this.activeRenders > 0 || this.pending.size > 0;
  }

  isDestroyed(): boolean {
    return this.destroyed || this.surface.isDestroyed();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.failSurface('Raster surface was closed');
  }
}

export const DEFAULT_RASTER_IDLE_TIMEOUT_MS = 300_000;

let sharedRasterRenderer: ChromiumRasterRenderer | null = null;
let sharedRasterIdleTimer: ReturnType<typeof setTimeout> | null = null;
let sharedRasterIdleTimeoutMs = DEFAULT_RASTER_IDLE_TIMEOUT_MS;

function resetSharedRasterIdleTimer(): void {
  if (sharedRasterIdleTimer) {
    clearTimeout(sharedRasterIdleTimer);
    sharedRasterIdleTimer = null;
  }
  if (sharedRasterRenderer && !sharedRasterRenderer.isDestroyed()) {
    sharedRasterIdleTimer = setTimeout(() => {
      sharedRasterIdleTimer = null;
      if (!sharedRasterRenderer || sharedRasterRenderer.isDestroyed()) return;
      if (sharedRasterRenderer.hasActiveRenders()) {
        resetSharedRasterIdleTimer();
        return;
      }
      destroySharedRasterRenderer();
    }, sharedRasterIdleTimeoutMs);
  }
}

/** Wait for Electron readiness, since a BrowserWindow cannot exist before it. */
export async function whenRasterRendererReady(
  targetApp: Partial<Pick<Electron.App, 'isReady' | 'whenReady'>> | undefined = app,
): Promise<void> {
  if (
    targetApp &&
    typeof targetApp.isReady === 'function' &&
    typeof targetApp.whenReady === 'function' &&
    !targetApp.isReady()
  ) {
    await targetApp.whenReady();
  }
}

/** Obtain the warm shared Chromium raster singleton, recreating if needed. */
export function getSharedRasterRenderer(
  options?: RasterRendererOptions & { idleTimeoutMs?: number },
): ChromiumRasterRenderer {
  if (!sharedRasterRenderer || sharedRasterRenderer.isDestroyed()) {
    sharedRasterIdleTimeoutMs = options?.idleTimeoutMs ?? DEFAULT_RASTER_IDLE_TIMEOUT_MS;
    const userOnActivity = options?.onActivity;
    sharedRasterRenderer = new ChromiumRasterRenderer({
      ...options,
      onActivity: () => {
        userOnActivity?.();
        resetSharedRasterIdleTimer();
      },
    });
  } else if (options?.idleTimeoutMs !== undefined) {
    sharedRasterIdleTimeoutMs = options.idleTimeoutMs;
  }
  resetSharedRasterIdleTimer();
  return sharedRasterRenderer;
}

/** Teardown the shared raster singleton if active. */
export function destroySharedRasterRenderer(): void {
  if (sharedRasterIdleTimer) {
    clearTimeout(sharedRasterIdleTimer);
    sharedRasterIdleTimer = null;
  }
  sharedRasterIdleTimeoutMs = DEFAULT_RASTER_IDLE_TIMEOUT_MS;
  if (sharedRasterRenderer) {
    const renderer = sharedRasterRenderer;
    sharedRasterRenderer = null;
    renderer.destroy();
  }
}

/**
 * Per-print renderer that replaces a renderer retired by a readiness timeout at most once.
 * Nothing is dispatched to the printer before rendering ends, so the retry cannot double print.
 */
export function createPrintRasterRenderer(
  obtain: () => Pick<ChromiumRasterRenderer, 'render'> = getSharedRasterRenderer,
): Pick<ChromiumRasterRenderer, 'render'> {
  let renderer: Pick<ChromiumRasterRenderer, 'render'> | undefined;
  let retried = false;
  const acquire = async (): Promise<Pick<ChromiumRasterRenderer, 'render'>> => {
    await whenRasterRendererReady();
    return obtain();
  };
  return {
    render: async (request) => {
      renderer ??= await acquire();
      const used = renderer;
      const result = await used.render(request);
      if (result.ok || retried || result.code !== 'render-failed') return result;
      if (result.detail !== RASTER_READY_TIMEOUT_DETAIL) return result;
      retried = true;
      if (renderer === used) renderer = await acquire();
      return await renderer.render(request);
    },
  };
}

/** Attach the semantic financial boundary only after a successful full render. */
export async function renderRasterSemanticUnit(
  renderer: Pick<ChromiumRasterRenderer, 'render'>,
  request: RasterRenderRequest,
  financial: boolean,
): Promise<
  | { ok: true; unit: RasterSemanticUnit }
  | { ok: false; code: string; detail: string; financial: boolean }
> {
  const result = await renderer.render(request);
  if (!result.ok) return { ok: false, code: result.code, detail: result.detail, financial };
  if (!result.unit.complete || result.unit.bands.length === 0) {
    return {
      ok: false,
      code: 'render-failed',
      detail: 'Raster renderer returned an incomplete semantic unit',
      financial,
    };
  }
  return { ok: true, unit: { ...result.unit, financial, complete: true } };
}

export interface RasterLineRenderFailure {
  readonly lineIndex: number;
  readonly lineCount: number;
  readonly text: string;
  readonly financial: boolean;
  readonly code: string;
  readonly detail: string;
}

interface RasterSemanticLineGroupWithLines extends RasterSemanticLineGroup {
  readonly groupId: string;
  readonly lineIndex: number;
  readonly lines: readonly string[];
}

interface RasterPhysicalSourceLine {
  readonly lineIndex: number;
  readonly lineCount: number;
  readonly sourceIndex?: number;
  readonly controlLine: string;
}

function mapPhysicalSourceLines(
  group: RasterSemanticLineGroupWithLines,
): RasterPhysicalSourceLine[] | null {
  if (!group.sourceLines) {
    return Array.from({ length: group.lineCount }, (_, offset) => ({
      lineIndex: group.lineIndex + offset,
      lineCount: 1,
      controlLine: group.lines[offset] ?? '',
    }));
  }
  const controlLines = group.sourceControlLines;
  if (!controlLines) {
    return group.sourceLines.length === group.lineCount
      ? group.sourceLines.map((_, sourceIndex) => ({
          lineIndex: group.lineIndex + sourceIndex,
          lineCount: 1,
          sourceIndex,
          controlLine: group.lines[sourceIndex] ?? '',
        }))
      : null;
  }
  if (controlLines.length !== group.sourceLines.length || controlLines.length === 0) return null;
  const starts: number[] = [];
  let cursor = 0;
  for (const controlLine of controlLines) {
    const start = group.lines.indexOf(controlLine, cursor);
    if (start < 0 || (starts.length === 0 && start !== 0)) return null;
    starts.push(start);
    cursor = start + 1;
  }
  const ranges = starts.map((start, sourceIndex) => ({
    lineIndex: group.lineIndex + start,
    lineCount: (starts[sourceIndex + 1] ?? group.lines.length) - start,
    sourceIndex,
    controlLine: controlLines[sourceIndex],
  }));
  return ranges.every((range) => range.lineCount > 0) &&
    ranges.at(-1)!.lineIndex + ranges.at(-1)!.lineCount === group.lineIndex + group.lineCount
    ? ranges
    : null;
}

function semanticLineGroups(lines: readonly string[]): RasterSemanticLineGroupWithLines[] {
  const groups: RasterSemanticLineGroupWithLines[] = [];
  for (let lineIndex = 0; lineIndex < lines.length;) {
    const line = lines[lineIndex];
    const kotItem =
      line.includes('{DOUBLE_HEIGHT}') && line.includes('{BOLD}') && !line.includes('{/CENTER}');
    if (kotItem) {
      const end = lineIndex + 1;
      let next = end;
      while (next < lines.length) {
        const candidate = lines[next];
        if (candidate.includes('{CUT}') || /^[-=]{8,}$/.test(candidate)) break;
        if (
          kotItem &&
          candidate.includes('{DOUBLE_HEIGHT}') &&
          candidate.includes('{BOLD}') &&
          !/^\s/.test(stripRasterControlTokens(candidate))
        )
          break;
        next += 1;
      }
      groups.push({
        groupId: `kot-item-${lineIndex}`,
        lineIndex,
        lineCount: next - lineIndex,
        lines: lines.slice(lineIndex, next),
      });
      lineIndex = next;
      continue;
    }
    groups.push({
      groupId: `line-${lineIndex}`,
      lineIndex,
      lineCount: 1,
      lines: [line],
      ...(line.includes('{FINANCIAL}') ? { financial: true } : {}),
    });
    lineIndex += 1;
  }
  return groups;
}

/** Enlarges raster input lines and the control lines that group metadata matches against. */
export function applyTextSizeToRasterInput(
  lines: readonly string[],
  groups: readonly RasterSemanticLineGroup[] | undefined,
  textSize: PrinterTextSize,
): { lines: readonly string[]; groups: readonly RasterSemanticLineGroup[] | undefined } {
  if (textSize === 'normal') return { lines, groups };
  const enlarge = (line: string) => applyTextSizeToLine(line, textSize);
  return {
    lines: lines.map(enlarge),
    groups: (groups ?? semanticLineGroups(lines)).map((group) => ({
      ...group,
      ...(group.sourceControlLines
        ? { sourceControlLines: group.sourceControlLines.map(enlarge) }
        : {}),
    })),
  };
}

const RASTER_CONTROL_TOKEN_RE =
  /\{(?:\/?(?:CENTER|BOLD|DOUBLE_HEIGHT|DOUBLE_WIDTH|FONT_B)|INIT|CUT|FEED|STORE_NAME|FINANCIAL)\}/g;

function stripRasterControlTokens(line: string): string {
  if (line.startsWith('{RAW_BYTES:')) return '';
  return line.replace(RASTER_CONTROL_TOKEN_RE, '');
}

function controlMetadataLine(line: string, sourceText?: string): string {
  if (sourceText === undefined) return line;
  if (sourceText.length === 0) return line;
  let sourceIndex = line.indexOf(sourceText);
  while (sourceIndex >= 0) {
    const tokenStart = line.lastIndexOf('{', sourceIndex);
    const tokenEnd = tokenStart >= 0 ? line.indexOf('}', tokenStart) : -1;
    if (tokenStart < 0 || tokenStart === sourceIndex || tokenEnd < sourceIndex) {
      return line.slice(0, sourceIndex) + line.slice(sourceIndex + sourceText.length);
    }
    sourceIndex = line.indexOf(sourceText, sourceIndex + sourceText.length);
  }
  let metadataLine = line;
  for (const token of sourceText.match(RASTER_CONTROL_TOKEN_RE) ?? []) {
    const tokenIndex = metadataLine.lastIndexOf(token);
    if (tokenIndex >= 0)
      metadataLine =
        metadataLine.slice(0, tokenIndex) + metadataLine.slice(tokenIndex + token.length);
  }
  return metadataLine;
}

function requestForRasterLine(
  line: string,
  lineIndex: number,
  capabilities: ThermalPrinterCapabilities,
  requestId: string,
  financial: boolean,
  sourceText?: string,
  layout?: RasterTextLayout,
): RasterRenderRequest | null {
  const metadataLine = controlMetadataLine(line, sourceText);
  if (
    line.startsWith('{RAW_BYTES:') ||
    metadataLine.startsWith('{RAW_BYTES:') ||
    metadataLine.includes('{INIT}') ||
    metadataLine.includes('{CUT}') ||
    metadataLine.includes('{FEED}')
  )
    return null;
  const text = sourceText !== undefined ? sourceText || ' ' : stripRasterControlTokens(line) || ' ';
  const styles: RasterStyle[] = [
    metadataLine.includes('{BOLD}') ? 'bold' : null,
    metadataLine.includes('{DOUBLE_HEIGHT}') ? 'double-height' : null,
    metadataLine.includes('{DOUBLE_WIDTH}') ? 'double-width' : null,
    metadataLine.includes('{FONT_B}') ? 'font-b' : null,
  ].filter((style): style is RasterStyle => style !== null);
  return {
    version: 1,
    requestId: `${requestId}-${lineIndex}`,
    text,
    widthDots: capabilities.raster.widthDots,
    maxBandHeight: capabilities.raster.maxBandHeight,
    direction: /[\u0590-\u08FF\uFB50-\uFEFF]/.test(text) ? 'rtl' : 'ltr',
    align:
      metadataLine.includes('{CENTER}') && metadataLine.includes('{/CENTER}') ? 'center' : 'left',
    ...(layout ? { layout } : {}),
    style: metadataLine.includes('{DOUBLE_HEIGHT}')
      ? 'double-height'
      : metadataLine.includes('{DOUBLE_WIDTH}')
        ? 'double-width'
        : metadataLine.includes('{FONT_B}')
          ? 'font-b'
          : metadataLine.includes('{BOLD}')
            ? 'bold'
            : 'normal',
    ...(styles.length > 0 ? { styles } : {}),
    financial,
    maxLines: 256,
    ...(capabilities.raster.font ? { bundledFont: capabilities.raster.font } : {}),
  };
}

export async function renderUnsupportedRasterLines(
  renderer: Pick<ChromiumRasterRenderer, 'render'>,
  lines: readonly string[],
  capabilities: ThermalPrinterCapabilities,
  requestPrefix: string,
  rasterGroups?: readonly RasterSemanticLineGroup[],
): Promise<{
  units: Array<{ lineIndex: number; lineCount: number; unit: RasterSemanticUnit }>;
  failures: RasterLineRenderFailure[];
}> {
  const units: Array<{ lineIndex: number; lineCount: number; unit: RasterSemanticUnit }> = [];
  const failures: RasterLineRenderFailure[] = [];
  const groups = rasterGroups
    ? rasterGroups.flatMap((group) => {
        const valid =
          Number.isSafeInteger(group.lineIndex) &&
          Number.isSafeInteger(group.lineCount) &&
          group.lineIndex >= 0 &&
          group.lineCount > 0 &&
          group.lineIndex + group.lineCount <= lines.length;
        if (!valid) {
          failures.push({
            lineIndex: Number.isSafeInteger(group.lineIndex) ? group.lineIndex : 0,
            lineCount:
              Number.isSafeInteger(group.lineCount) && group.lineCount > 0 ? group.lineCount : 1,
            text: (group.sourceLines ?? []).filter(Boolean).join('\n'),
            financial: group.financial === true,
            code: 'invalid-range',
            detail: 'Raster semantic group range is outside the print document',
          });
          return [];
        }
        return [
          { ...group, lines: lines.slice(group.lineIndex, group.lineIndex + group.lineCount) },
        ];
      })
    : semanticLineGroups(lines);
  const overlappingGroups = new Set<RasterSemanticLineGroupWithLines>();
  for (let leftIndex = 0; leftIndex < groups.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < groups.length; rightIndex += 1) {
      const left = groups[leftIndex];
      const right = groups[rightIndex];
      if (
        left.lineIndex < right.lineIndex + right.lineCount &&
        right.lineIndex < left.lineIndex + left.lineCount
      ) {
        overlappingGroups.add(left);
        overlappingGroups.add(right);
      }
    }
  }
  for (const group of overlappingGroups) {
    failures.push({
      lineIndex: group.lineIndex,
      lineCount: group.lineCount,
      text: (group.sourceLines ?? group.lines.map(stripRasterControlTokens))
        .filter(Boolean)
        .join('\n'),
      financial: group.financial === true,
      code: 'invalid-range',
      detail: 'Raster semantic groups overlap in the print document',
    });
  }
  const covered = new Set<number>(
    groups.flatMap((group) =>
      Array.from({ length: group.lineCount }, (_, offset) => group.lineIndex + offset),
    ),
  );
  const completeGroups: RasterSemanticLineGroupWithLines[] = groups.filter(
    (group) => !overlappingGroups.has(group),
  );
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    if (!covered.has(lineIndex))
      completeGroups.push({
        groupId: `line-${lineIndex}`,
        lineIndex,
        lineCount: 1,
        lines: [lines[lineIndex]],
        ...(lines[lineIndex].includes('{FINANCIAL}') ? { financial: true } : {}),
      });
  }
  completeGroups.sort((left, right) => left.lineIndex - right.lineIndex);
  const semanticGroups = Array.from(
    completeGroups.reduce((groups, group) => {
      const ranges = groups.get(group.groupId) ?? [];
      ranges.push(group);
      groups.set(group.groupId, ranges);
      return groups;
    }, new Map<string, RasterSemanticLineGroupWithLines[]>()),
  )
    .map(([, ranges]) => ranges)
    .sort((left, right) => left[0].lineIndex - right[0].lineIndex);
  for (const ranges of semanticGroups) {
    const group = ranges[0];
    const groupText = ranges
      .flatMap((range) =>
        range.sourceLines
          ? Array.from(range.sourceLines)
          : range.lines.map(stripRasterControlTokens),
      )
      .filter(Boolean)
      .join('\n');
    const needsRaster = ranges.some((range) =>
      (range.sourceLines ?? range.lines).some((line) => {
        const text = range.sourceLines ? line : stripRasterControlTokens(line);
        return text.length > 0 && !isThermalTextRepresentable(text, capabilities);
      }),
    );
    if (!needsRaster) continue;
    const financial = ranges.some(
      (range) =>
        range.financial === true || range.lines.some((line) => line.includes('{FINANCIAL}')),
    );
    const renderedRanges: Array<{
      lineIndex: number;
      lineCount: number;
      bands: RasterSemanticUnit['bands'];
    }> = [];
    let failure: RasterLineRenderFailure | null = null;
    for (const range of ranges) {
      const renderedUnits: RasterSemanticUnit[] = [];
      const physicalSourceLines = mapPhysicalSourceLines(range);
      if (!physicalSourceLines) {
        failure = {
          lineIndex: range.lineIndex,
          lineCount: range.lineCount,
          text: groupText,
          financial,
          code: 'invalid-range',
          detail: 'Raster semantic source rows do not map to physical print lines',
        };
        break;
      }
      for (const physicalSourceLine of physicalSourceLines) {
        const sourceText =
          physicalSourceLine.sourceIndex === undefined
            ? undefined
            : range.sourceLines![physicalSourceLine.sourceIndex];
        const layoutFinancial =
          physicalSourceLine.sourceIndex === undefined
            ? financial
            : (range.financialSourceLines?.[physicalSourceLine.sourceIndex] ?? financial);
        const layout =
          sourceText !== undefined
            ? range.sourceLayouts?.[physicalSourceLine.sourceIndex!]
            : undefined;
        const request = requestForRasterLine(
          physicalSourceLine.controlLine,
          physicalSourceLine.lineIndex,
          capabilities,
          requestPrefix,
          layoutFinancial,
          sourceText,
          layout,
        );
        if (!request) continue;
        let result: Awaited<ReturnType<typeof renderRasterSemanticUnit>>;
        try {
          result = await renderRasterSemanticUnit(renderer, request, layoutFinancial);
        } catch (error) {
          result = {
            ok: false,
            code: 'render-failed',
            detail: error instanceof Error ? error.message : String(error),
            financial: layoutFinancial,
          };
        }
        if (!result.ok) {
          failure = {
            lineIndex: range.lineIndex,
            lineCount: range.lineCount,
            text: groupText,
            financial: result.financial,
            code: result.code,
            detail: result.detail,
          };
          break;
        }
        renderedUnits.push(result.unit);
      }
      if (failure) break;
      renderedRanges.push({
        lineIndex: range.lineIndex,
        lineCount: range.lines.length,
        bands: renderedUnits.flatMap((unit) => unit.bands),
      });
    }
    if (failure) {
      const groupFailure = failure;
      failures.push(
        ...ranges.map((range) => ({
          ...groupFailure,
          lineIndex: range.lineIndex,
          lineCount: range.lines.length,
        })),
      );
      continue;
    }
    units.push(
      ...renderedRanges.map((range) => ({
        lineIndex: range.lineIndex,
        lineCount: range.lineCount,
        unit: {
          unitId: ranges.length === 1 ? group.groupId : `${group.groupId}-${range.lineIndex}`,
          financial,
          complete: true,
          bands: range.bands,
        },
      })),
    );
  }
  return { units, failures };
}
