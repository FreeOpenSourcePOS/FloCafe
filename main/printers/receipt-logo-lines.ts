import { encodeGsV0Band, concatBytes, rasterCapabilityEnabled } from '../../shared/print/raster';
import { getLogoRasterBands } from '../../shared/print/image-raster';
import type { BusinessHeaderBlock } from '../../shared/print';
import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import { truncateShapedLine } from './formatting-helpers';

interface LogoLineOptions {
  readonly cols: number;
  readonly capabilities?: ThermalPrinterCapabilities;
  readonly logoCapabilities?: ThermalPrinterCapabilities;
  readonly arabicShaping: boolean;
  readonly language: string;
  /** Compact receipts print the stand-in name at normal size; classic doubles it. */
  readonly compact: boolean;
}

/**
 * Bill header logo lines: the raster bitmap when the printer can print it, otherwise the business
 * name centred as a stand-in when a logo was requested and the name line is hidden.
 */
export function receiptLogoLines(
  header: BusinessHeaderBlock | undefined,
  options: LogoLineOptions,
): string[] {
  if (!header) return [];
  const { cols } = options;
  const logoCapabilities = options.logoCapabilities ?? options.capabilities;
  if (
    header.logoRaster &&
    (logoCapabilities === undefined || rasterCapabilityEnabled(logoCapabilities))
  ) {
    const widthDots = logoCapabilities?.raster?.widthDots ?? (cols <= 32 ? 384 : 576);
    const maxBandHeight = logoCapabilities?.raster?.maxBandHeight ?? 200;
    const bands = getLogoRasterBands(header.logoRaster, widthDots, maxBandHeight);
    if (bands.length > 0) {
      const rawBytes = concatBytes(bands.map((band) => encodeGsV0Band(band, maxBandHeight)));
      return [`{RAW_BYTES:${Buffer.from(rawBytes).toString('base64')}}`];
    }
  }
  if (header.name || !header.logoFallbackName) return [];
  const big = options.compact ? '' : '{DOUBLE_HEIGHT}{DOUBLE_WIDTH}';
  const bigEnd = options.compact ? '' : '{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}';
  const width = options.compact ? cols : Math.floor(cols / 2);
  const text = truncateShapedLine(
    header.logoFallbackName.text,
    width,
    options.arabicShaping,
    options.language,
    options.capabilities,
  );
  return [`{STORE_NAME}{CENTER}{BOLD}${big}${text}${bigEnd}{/BOLD}{/CENTER}`];
}
