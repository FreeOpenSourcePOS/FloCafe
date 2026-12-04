export type SupportLink = {
  id: 'github_sponsors' | 'open_collective' | 'kofi' | 'buy_me_a_coffee' | 'paypal';
  label: string;
  url: string;
  enabled: boolean;
};

/** Maintainers enable placeholders only after replacing the empty URL with a verified account. */
export const SUPPORT_LINKS: readonly SupportLink[] = [
  {
    id: 'github_sponsors',
    label: 'GitHub Sponsors',
    url: 'https://github.com/sponsors/FreeOpenSourcePOS',
    enabled: true,
  },
  { id: 'open_collective', label: 'Open Collective', url: '', enabled: false },
  { id: 'kofi', label: 'Ko-fi', url: '', enabled: false },
  { id: 'buy_me_a_coffee', label: 'Buy Me a Coffee', url: '', enabled: false },
  { id: 'paypal', label: 'PayPal', url: '', enabled: false },
];

export function isSafeSupportUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const configured = SUPPORT_LINKS.find((link) => link.enabled && link.url === rawUrl);
  if (!configured) return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.port === ''
    );
  } catch {
    return false;
  }
}
