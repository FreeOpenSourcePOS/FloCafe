import { CUSTOMER_CSV_MAX_BYTES } from '../../shared/customer-csv';
import { CsvImportError, parseCSV } from './csv';

export function parseCustomerCsv(csv: string) {
  const [header = [], ...rows] = parseCSV(csv, {
    maxBytes: CUSTOMER_CSV_MAX_BYTES,
    maxColumns: 256,
  });
  const columns = header.map((column) => column.trim().toLowerCase());
  const phoneColumns = columns.filter((column) => /^(phone|phone \d+ - value)$/.test(column));
  const emailColumns = columns.filter((column) => /^(email|e-?mail \d+ - value)$/.test(column));
  const nameColumns = ['name', 'first name', 'given name', 'last name', 'surname', 'family name'];

  if (
    !rows.length ||
    !columns.some((column) => nameColumns.includes(column)) ||
    (!phoneColumns.length && !emailColumns.length) ||
    rows.some((row) => row.length > columns.length)
  ) {
    throw new CsvImportError('Expected customer records with name and phone or email columns');
  }

  const indexes = new Map(columns.map((column, index) => [column, index]));
  return rows.map((row) => {
    const value = (column: string) => row[indexes.get(column) ?? -1]?.trim() || '';
    const first = (...candidates: string[]) => candidates.map(value).find(Boolean) || '';
    const name =
      value('name') ||
      [
        value('name prefix'),
        first('first name', 'given name'),
        first('middle name', 'additional name'),
        first('last name', 'surname', 'family name'),
        value('name suffix'),
      ]
        .filter(Boolean)
        .join(' ');
    const address =
      first('address', 'address 1 - formatted') ||
      ['street', 'extended address', 'po box', 'city', 'region', 'postal code', 'country']
        .map((part) => value(`address 1 - ${part}`))
        .filter(Boolean)
        .join(', ');

    return {
      name,
      phone: first(...phoneColumns),
      email: first(...emailColumns),
      address: address || null,
      notes: value('notes') || null,
      profile: {
        birthday: first('birthday', 'date of birth'),
        anniversary: value('anniversary'),
        nickname: value('nickname'),
        dietary_note: first('dietary note', 'dietary_note', 'allergies'),
      },
    };
  });
}
