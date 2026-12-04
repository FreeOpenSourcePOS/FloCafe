export function isStoreBuild(): boolean {
  const mas =
    process.env.MAS_BUILD === '1' || (process as NodeJS.Process & { mas?: boolean }).mas === true;
  const msix =
    process.platform === 'win32' && process.execPath.toLowerCase().includes('windowsapps');
  return mas || msix;
}
