export const NAME_MAX_LENGTH = 60;

export function normalizeName(input: string): string {
  const normalized = input.normalize('NFC')
    .replace(/^\s+|\s+$/gu, (whitespace) => /\p{C}/u.test(whitespace) ? whitespace : '');
  return normalized.replace(/\s+/gu, (whitespace) =>
    /\p{C}/u.test(whitespace) ? whitespace : ' '
  );
}

export function isValidName(normalized: string): boolean {
  return [...normalized].length >= 1 &&
    [...normalized].length <= NAME_MAX_LENGTH &&
    /^\p{L}[\p{L}\p{M} .'’-]*$/u.test(normalized);
}
