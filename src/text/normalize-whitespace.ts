const whitespaceCharacter = /^\s$/u;
const controlCharacter = /\p{C}/u;

export function normalizeWhitespace(input: string): string {
  const characters = [...input];
  let normalized = '';

  for (let index = 0; index < characters.length;) {
    if (!whitespaceCharacter.test(characters[index]!)) {
      normalized += characters[index];
      index += 1;
      continue;
    }

    const start = index;
    while (index < characters.length && whitespaceCharacter.test(characters[index]!)) {
      index += 1;
    }
    const whitespace = characters.slice(start, index).join('');
    if (controlCharacter.test(whitespace)) {
      normalized += whitespace;
    } else if (start > 0 && index < characters.length) {
      normalized += ' ';
    }
  }

  return normalized;
}
