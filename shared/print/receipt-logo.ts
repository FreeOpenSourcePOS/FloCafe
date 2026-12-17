export interface ReceiptLogoSettings {
  readonly showLogo?: boolean;
  readonly receiptLogo?: string | null;
  readonly receiptLogoRaster?: string | null;
}

export interface ResolvedReceiptLogo {
  /** The merchant wants a logo on this document (toggle on and a logo is stored). */
  readonly requested: boolean;
  readonly logo: string | null;
  readonly logoRaster: string | null;
}

/** Single decision point for whether a bill header carries the stored logo. */
export function resolveReceiptLogo(settings: ReceiptLogoSettings): ResolvedReceiptLogo {
  const show = settings.showLogo === true;
  const logo = show && settings.receiptLogo ? settings.receiptLogo : null;
  const logoRaster = show && settings.receiptLogoRaster ? settings.receiptLogoRaster : null;
  return Object.freeze({ requested: logo !== null || logoRaster !== null, logo, logoRaster });
}

/** Bill header logo fields; `logoFallbackName` is the name printed when a requested logo cannot render. */
export interface ReceiptLogoHeaderFields<N> {
  readonly logo?: string | null;
  readonly logoRaster?: string | null;
  readonly logoFallbackName?: N | null;
}

export function receiptLogoHeaderFields<N>(
  settings: ReceiptLogoSettings,
  businessName: N,
): ReceiptLogoHeaderFields<N> {
  const { requested, logo, logoRaster } = resolveReceiptLogo(settings);
  return { logo, logoRaster, logoFallbackName: requested ? businessName : null };
}
