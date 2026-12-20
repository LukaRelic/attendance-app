export function normalizeUsername(input: string): string {
  return input.trim().toLowerCase();
}

export function isValidUsername(normalized: string): boolean {
  return /^[a-z0-9._-]{3,32}$/.test(normalized);
}
