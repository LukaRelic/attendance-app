import { normalizeWhitespace } from '../text/normalize-whitespace.ts';

export const NAME_MAX_LENGTH = 60;

export function normalizeName(input: string): string {
  return normalizeWhitespace(input.normalize('NFC'));
}

export function isValidName(normalized: string): boolean {
  return [...normalized].length >= 1 &&
    [...normalized].length <= NAME_MAX_LENGTH &&
    /^\p{L}[\p{L}\p{M} .'’-]*$/u.test(normalized);
}
