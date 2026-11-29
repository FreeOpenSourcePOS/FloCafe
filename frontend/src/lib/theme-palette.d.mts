export const accents: ReadonlyArray<{ name: string; color: string }>;
export function normalizeColor(value: unknown): string | null;
export function accentTokens(value: unknown): Record<string, string> | null;
