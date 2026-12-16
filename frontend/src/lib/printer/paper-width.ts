/** Maps legacy paper-width values to the column setting the printer form offers. */
export const normalizePrinterWidthValue = (value?: string | null): string => {
  if (value === '58mm') return 'cols-32';
  if (value === '58mm-36') return 'cols-36';
  if (value === '80mm-42') return 'cols-42';
  if (value === '80mm') return 'cols-48';
  return /^cols-(32|36|40|42|44|48)$/.test(value || '') ? value! : 'cols-42';
};
