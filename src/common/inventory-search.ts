export function normalizeSearch(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function searchTokens(query: string): string[] {
  return normalizeSearch(query)
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

export function matchesSearch(haystack: string, query: string): boolean {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return true;
  const hay = normalizeSearch(haystack);
  return tokens.every((token) => hay.includes(token));
}

export function inventorySearchHaystack(parts: Array<string | number | null | undefined>): string {
  return parts
    .filter((part) => part != null && String(part).trim() !== '')
    .join(' ');
}
