import assert from 'node:assert/strict';

import { CsvImportError, parseCSV } from '../main/lib/csv';
import { validateMenuCsv, type MenuCsvIssue } from '../shared/menu-csv-validation';

const codes = (issues: MenuCsvIssue[], severity?: 'error' | 'warning') =>
  issues.filter((i) => !severity || i.severity === severity).map((i) => i.code);

// The shipped templates must always pass.
const products =
  'id,sku,name,category,category_parent,price,description,cost,tax_category,tax_behavior,cashback_percent,tags,is_active\n' +
  ',,Cappuccino,Beverages,,150,"Rich, hot",50,,,,"veg,bestseller",yes\n' +
  ',,Cake,Desserts,,1,200.50,,,,,veg,no\n';
assert.deepEqual(validateMenuCsv('products', products), [], 'a valid products file passes');
assert.deepEqual(validateMenuCsv('categories', 'name,parent\nFood,\nHot,Food\n'), []);
assert.deepEqual(
  validateMenuCsv('addons', 'group_name,addon_name,price,group_required\nSize,Small,0,no\n'),
  [],
);
assert.deepEqual(validateMenuCsv('products', '﻿name,price\r\nTea,"1,200.50"\r\n'), []);

// Header problems name the column.
const noPrice = validateMenuCsv('products', 'name,category\nTea,Drinks\n');
assert.deepEqual(codes(noPrice, 'error'), ['missing_column']);
assert.equal(noPrice[0].column, 'price');
assert.deepEqual(codes(validateMenuCsv('products', 'name,price,colour\nTea,5\n'), 'warning'), [
  'unknown_column',
]);
assert.deepEqual(codes(validateMenuCsv('products', 'name,price,name\nTea,5,x\n'), 'warning'), [
  'duplicate_column',
]);

// Row problems are warnings (the importer skips just that row) and carry the spreadsheet row and column.
const bad = validateMenuCsv(
  'products',
  'name,price,cost,is_active\nTea,5,,yes\n,abc,2,maybe\nCoffee,,x,\n',
);
assert.deepEqual(
  bad.map((i) => [i.severity, i.code, i.row, i.column]),
  [
    ['warning', 'empty_required', 3, 'name'],
    ['warning', 'not_a_number', 3, 'price'],
    ['warning', 'not_a_boolean', 3, 'is_active'],
    ['warning', 'empty_required', 4, 'price'],
    ['warning', 'not_a_number', 4, 'cost'],
  ],
);
assert.equal(codes(bad, 'error').length, 0, 'one bad row never blocks the valid rows');

// Row numbers count blank rows, as a spreadsheet does.
const gap = validateMenuCsv('products', 'name,price\nTea,5\n\n\nCoffee,abc\n');
assert.deepEqual(
  gap.map((i) => [i.code, i.row]),
  [['not_a_number', 5]],
);

// Numbers follow the importer: strict for plain fields, lenient only for localized amounts.
const numbers = validateMenuCsv(
  'products',
  'name,price,cost,cashback_percent\nA,12abc,1,5\nB,-5,1,5\nC,"1.200,50",1,101\nD,5,1,2.5\n',
);
assert.deepEqual(
  numbers.map((i) => [i.row, i.column]),
  [
    [2, 'price'],
    [3, 'price'],
    [4, 'cashback_percent'],
  ],
);
assert.deepEqual(codes(validateMenuCsv('categories', 'name,sort_order\nA,1.5\n')), [
  'not_a_number',
]);
assert.deepEqual(
  codes(validateMenuCsv('addons', 'group_name,addon_name,price,group_min_select\nS,M,0,-1\n')),
  ['not_a_number'],
);

// Currency symbols, ISO codes and either separator style are fine in a price.
for (const price of ['$5', 'Rs. 1,200.50', '5 USD', '1 200,50', 'R$ 12,50', '€5', '1.200,50']) {
  assert.deepEqual(validateMenuCsv('products', `name,price\nTea,"${price}"\n`), [], price);
}
assert.deepEqual(codes(validateMenuCsv('products', 'name,price\nTea,5 abc\n')), ['not_a_number']);

// Spreadsheet padding that the importer strips is not a problem.
assert.deepEqual(
  validateMenuCsv('products', 'name,price,is_active\nTea,5,yes\u200F\nCake,\u00A06\u00A0,no\n'),
  [],
);

// Add-on id columns are supported.
assert.deepEqual(
  validateMenuCsv('addons', 'id,group_id,group_name,addon_name,price\nx,y,S,M,0\n'),
  [],
);

// Malformed quotes name the row and the field being read.
const quote = validateMenuCsv('products', 'name,price\nTea,"5\n');
assert.deepEqual(
  quote.map((i) => [i.code, i.row, i.column]),
  [['malformed_quote', 2, 'price']],
);

const wide = validateMenuCsv('categories', 'name\nFood,extra\n');
assert.deepEqual(
  wide.map((i) => [i.severity, i.code, i.row, i.found, i.expected]),
  [['error', 'row_too_many_cells', 2, 2, 1]],
);

// File-level problems.
assert.deepEqual(codes(validateMenuCsv('categories', '   \n')), ['empty_file']);
assert.deepEqual(codes(validateMenuCsv('categories', 'name,parent\n')), ['no_data_rows']);
assert.deepEqual(
  codes(validateMenuCsv('categories', ',,\n,,\n')),
  ['no_data_rows'],
  'only blank cells',
);
assert.deepEqual(codes(validateMenuCsv('categories', `name\n${'x'.repeat(100_001)}`)), [
  'too_large',
]);

// Structural verdicts agree with the server parser.
const structural = [
  'name\n"open\n',
  'name\nab"c\n',
  'name\n"ab"c\n',
  `name\n${'x'.repeat(10_001)}\n`,
  `${Array.from({ length: 65 }, (_, i) => `c${i}`).join(',')}\n`,
  'name,parent\nFood,\n',
  'name\r\nFood\r\n',
  'name\n"a ""quoted"" name"\n',
];
for (const text of structural) {
  let serverRejects = false;
  try {
    parseCSV(text);
  } catch (error) {
    assert.ok(error instanceof CsvImportError);
    serverRejects = true;
  }
  const structuralErrors = validateMenuCsv('categories', text).filter((i) =>
    ['malformed_quote', 'cell_too_long', 'too_many_columns', 'too_large', 'too_many_rows'].includes(
      i.code,
    ),
  );
  assert.equal(
    structuralErrors.length > 0,
    serverRejects,
    `validator and server agree on ${JSON.stringify(text.slice(0, 30))}`,
  );
}

console.log('menu-csv-validation: all assertions passed');
