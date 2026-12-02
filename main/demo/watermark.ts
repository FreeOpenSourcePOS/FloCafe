/** Marks every document rendered in Demo mode, so training paper cannot pass as real. */
import { isDemoMode } from './runtime';

const WATERMARK =
  '<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
  'pointer-events:none;z-index:2147483647;font:700 96px sans-serif;color:rgba(190,24,93,.18);' +
  'transform:rotate(-30deg)">DEMO</div>';

export function watermarkForDemo(html: string): string {
  if (!isDemoMode()) return html;
  const end = html.lastIndexOf('</body>');
  return end === -1 ? `${html}${WATERMARK}` : `${html.slice(0, end)}${WATERMARK}${html.slice(end)}`;
}
