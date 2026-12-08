import Decimal from 'decimal.js';
import { allocateMinorUnits } from '../bill-item-projection';
import { assertReceiverAllowed, isCui, isValidCui, isValidNit } from './receiver';
import {
  FelBuildError,
  type DocElectronico,
  type FelBuildOptions,
  type FelEmitterConfig,
  type FelReceiver,
  type FelRegime,
  type FelSourceBill,
} from './types';

const FelDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const IVA_DIVISOR = new FelDecimal('1.12');
const EMPTY_PRODUCT_CODE = '00000000000000';

export function tipoDocFor(regime: FelRegime): 1 | 3 {
  return regime === 'pequeno' ? 3 : 1;
}

interface LineAmounts {
  exento: Decimal;
  neto: Decimal;
  iva: Decimal;
  total: Decimal;
}

/**
 * The only place where régimen-specific line math lives. Amounts are in quetzales. SAT refuses any
 * IVA on a FPEQ, even zero, and Ainnova emits one for every taxable amount, so FPEQ goes as exempt.
 */
function regimeLineAmounts(regime: FelRegime, gross: Decimal, discount: Decimal): LineAmounts {
  const base = gross.minus(discount);
  const zero = new FelDecimal(0);
  if (regime === 'pequeno') {
    return { exento: base, neto: zero, iva: zero, total: base };
  }
  const neto = base.div(IVA_DIVISOR).toDecimalPlaces(2);
  const iva = base.minus(neto).toDecimalPlaces(2);
  return { exento: zero, neto, iva, total: neto.plus(iva).toDecimalPlaces(2) };
}

function cents(value: number): Decimal {
  return new FelDecimal(value).div(100);
}

function num(value: Decimal, places: number): number {
  return value.toDecimalPlaces(places).toNumber();
}

export function buildDocElectronico(
  source: FelSourceBill,
  receiver: FelReceiver,
  emitter: FelEmitterConfig,
  opts: FelBuildOptions,
): { doc: DocElectronico; totalCents: number } {
  if (source.lines.length === 0) {
    throw new FelBuildError('fel_empty_document', 'The bill has no lines to certify');
  }
  source.lines.forEach((line, index) => {
    let quantity: Decimal;
    try {
      quantity = new FelDecimal(line.quantity);
    } catch {
      quantity = new FelDecimal(NaN);
    }
    if (!quantity.isFinite() || quantity.lte(0)) {
      throw new FelBuildError('fel_invalid_line', `Line ${index + 1} has an invalid quantity`);
    }
    if (!Number.isInteger(line.grossCents) || line.grossCents < 0) {
      throw new FelBuildError('fel_invalid_line', `Line ${index + 1} has an invalid amount`);
    }
  });
  if (!receiver.isCf) {
    if (!receiver.nit) throw new FelBuildError('fel_nit_required', 'Receiver NIT is required');
    if (isCui(receiver.nit)) {
      if (!isValidCui(receiver.nit)) {
        throw new FelBuildError('fel_invalid_cui', 'Receiver CUI is not a valid DPI number');
      }
    } else if (!isValidNit(receiver.nit)) {
      throw new FelBuildError('fel_invalid_nit', 'Receiver NIT is not a valid NIT');
    }
  }

  const discounts = allocateMinorUnits(
    source.billDiscountCents,
    source.lines.map((line) => line.grossCents),
  );

  const zero = new FelDecimal(0);
  const sums = { bruto: zero, descuento: zero, exento: zero, neto: zero, iva: zero, total: zero };

  const productos = source.lines.map((line, index) => {
    const gross = cents(line.grossCents);
    const discount = cents(discounts[index]);
    const quantity = new FelDecimal(line.quantity);
    const amounts = regimeLineAmounts(emitter.regime, gross, discount);

    sums.bruto = sums.bruto.plus(gross);
    sums.descuento = sums.descuento.plus(discount);
    sums.exento = sums.exento.plus(amounts.exento);
    sums.neto = sums.neto.plus(amounts.neto);
    sums.iva = sums.iva.plus(amounts.iva);
    sums.total = sums.total.plus(amounts.total);

    return {
      Producto: (line.code || '').slice(0, 14) || EMPTY_PRODUCT_CODE,
      Descripcion: line.description,
      Medida: '1',
      Cantidad: num(quantity, 5),
      Precio: num(gross.div(quantity), 6),
      PorcDesc: gross.isZero() ? 0 : num(discount.times(100).div(gross), 4),
      ImpOtros: 0,
      ImpBruto: num(gross, 2),
      ImpDescuento: num(discount, 2),
      ImpExento: num(amounts.exento, 2),
      ImpNeto: num(amounts.neto, 2),
      ImpIsr: 0,
      ImpIva: num(amounts.iva, 2),
      ImpTotal: num(amounts.total, 2),
      TipoVentaDet: line.kind,
    };
  });

  const totalCents = sums.total.times(100).toDecimalPlaces(0).toNumber();
  if (totalCents !== source.expectedTotalCents) {
    throw new FelBuildError(
      'fel_total_mismatch',
      `FEL total ${totalCents} does not match bill total ${source.expectedTotalCents}`,
    );
  }
  assertReceiverAllowed(receiver, totalCents);

  const doc: DocElectronico = {
    DocElectronico: {
      Encabezado: {
        Receptor: {
          NITReceptor: receiver.isCf ? 'CF' : receiver.nit,
          Nombre: receiver.isCf ? 'Consumidor Final' : receiver.name,
          Direccion: receiver.isCf ? 'Ciudad' : receiver.address || 'Ciudad',
        },
        InfoDoc: {
          TipoVenta: 'B',
          DestinoVenta: 1,
          Fecha: opts.fecha,
          Moneda: 1,
          Tasa: 1,
          Referencia: opts.referencia,
          NumeroAcceso: opts.numeroAcceso === null ? '' : String(opts.numeroAcceso),
          SerieAdmin: '',
          NumeroAdmin: '',
          Reversion: 'N',
        },
        Totales: {
          Bruto: num(sums.bruto, 2),
          Descuento: num(sums.descuento, 2),
          Exento: num(sums.exento, 2),
          Otros: 0,
          Neto: num(sums.neto, 2),
          Isr: 0,
          Iva: num(sums.iva, 2),
          Total: num(sums.total, 2),
        },
        DatosAdicionales: {
          NumeroAcceso: '',
          SerieAdmin: '',
          NumeroAdmin: '',
          INCOTERM: '',
          DESTINATARIO: '',
          CODIGODESTINA: '',
          NOMBCOMPRADOR: '',
          DIRCOMPRADOR: '',
          CODCOMPRADOR: '',
          OTRAREF: '',
          CODEXPORT: '',
          DIRDEST: '',
          TipoReceptor: !receiver.isCf && isCui(receiver.nit) ? 2 : 4,
        },
      },
      Detalles: { Productos: productos },
    },
  };

  return { doc, totalCents };
}
