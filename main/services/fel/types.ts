export type FelRegime = 'general' | 'pequeno';
export type FelEnvironment = 'pruebas' | 'produccion';
export type FelDocStatus =
  | 'pending'
  | 'certifying'
  | 'certified'
  | 'rejected'
  | 'voiding'
  | 'voided'
  | 'void_rejected';

export interface FelSourceLine {
  code: string;
  description: string;
  quantity: string;
  grossCents: number;
  kind: 'B' | 'S';
}

export interface FelSourceBill {
  billId: number;
  lines: FelSourceLine[];
  billDiscountCents: number;
  expectedTotalCents: number;
}

export interface FelReceiver {
  nit: string;
  name: string;
  address: string;
  isCf: boolean;
}

export interface FelEmitterConfig {
  regime: FelRegime;
  nitEmisor: string;
  establecimiento: number;
  maquina: string;
}

export interface FelBuildOptions {
  referencia: string;
  fecha: string;
  numeroAcceso: number | null;
}

export type DocElectronico = { DocElectronico: Record<string, unknown> };

export class FelBuildError extends Error {
  constructor(
    readonly code:
      | 'fel_total_mismatch'
      | 'fel_nit_required'
      | 'fel_empty_document'
      | 'fel_invalid_nit'
      | 'fel_invalid_cui'
      | 'fel_invalid_line',
    message: string,
  ) {
    super(message);
    this.name = 'FelBuildError';
  }
}
