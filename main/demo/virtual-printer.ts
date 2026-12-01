/**
 * Where every print job and drawer pulse goes in Demo mode: an on-screen preview
 * and a watermarked PDF inside the demo directory. Nothing reaches a device.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import type { VirtualPrint } from '../../shared/demo';
import { escPosToText } from '../printers/thermal';
import { renderHtmlToPdfBuffer } from '../services/html-to-pdf';
import { isDemoMode } from './runtime';

export const VIRTUAL_PRINT_RETENTION = 50;
const MAX_TEXT_LENGTH = 20_000;
const ID_PATTERN = /^[0-9a-f-]{36}$/;

const jobs: VirtualPrint[] = [];

export function virtualPrintDirectory(): string {
  return path.join(app.getPath('userData'), 'virtual-prints');
}

function includesCommand(data: Buffer, command: readonly number[]): boolean {
  return data.includes(Buffer.from(command));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function virtualPrintHtml(
  job: Pick<VirtualPrint, 'target' | 'created_at' | 'text'>,
): string {
  return `<!doctype html><meta charset="utf-8"><style>
    body{font:12px/1.35 monospace;margin:24px}
    pre{white-space:pre-wrap}
  </style>
  <p>DEMO - ${escapeHtml(job.target)} - ${escapeHtml(job.created_at)}</p>
  <pre dir="auto">${escapeHtml(job.text)}</pre>`;
}

async function writePdf(job: VirtualPrint): Promise<void> {
  try {
    const pdf = await renderHtmlToPdfBuffer({ html: virtualPrintHtml(job), pageSize: 'A4' });
    // The demo may have been reset while the page rendered.
    if (!isDemoMode()) return;
    fs.writeFileSync(path.join(virtualPrintDirectory(), `DEMO-print-${job.id}.pdf`), pdf);
    job.pdf = true;
  } catch (error) {
    console.warn('[Demo] Could not render a virtual print to PDF:', error);
  }
}

export function recordVirtualPrint(data: Buffer | Uint8Array, target: string): VirtualPrint {
  if (!isDemoMode()) throw new Error('The virtual printer exists only in Demo mode');
  const bytes = Buffer.from(data);
  const job: VirtualPrint = {
    id: randomUUID(),
    created_at: new Date().toISOString(),
    target: target.slice(0, 120),
    bytes: bytes.length,
    text: escPosToText(bytes).slice(0, MAX_TEXT_LENGTH),
    drawer_pulse: includesCommand(bytes, [0x1b, 0x70]),
    has_graphics: includesCommand(bytes, [0x1d, 0x76, 0x30]),
    pdf: false,
  };
  jobs.unshift(job);
  const directory = virtualPrintDirectory();
  fs.mkdirSync(directory, { recursive: true });
  for (const old of jobs.splice(VIRTUAL_PRINT_RETENTION)) {
    fs.rmSync(path.join(directory, `DEMO-print-${old.id}.pdf`), { force: true });
  }
  void writePdf(job);
  return job;
}

export function listVirtualPrints(): VirtualPrint[] {
  return jobs.slice();
}

export function readVirtualPrintPdf(id: string): Buffer | null {
  if (!ID_PATTERN.test(id) || !jobs.some((job) => job.id === id)) return null;
  try {
    return fs.readFileSync(path.join(virtualPrintDirectory(), `DEMO-print-${id}.pdf`));
  } catch {
    return null;
  }
}

export function clearVirtualPrints(): void {
  jobs.length = 0;
}
