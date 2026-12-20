import { randomBytes, randomInt } from 'node:crypto';
import argon2, { type HashOptions } from 'argon2';

export const TEMP_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;

const PASSWORD_OPTIONS: HashOptions = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1
};
const TEMP_PASSWORD_CHARACTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const dummyHash = hashPassword(randomBytes(32).toString('base64url'));

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password.normalize('NFC'), PASSWORD_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password.normalize('NFC'));
  } catch {
    return false;
  }
}

export async function verifyAgainstDummy(password: string): Promise<false> {
  await verifyPassword(await dummyHash, password);
  return false;
}

export function generateTemporaryPassword(): string {
  return Array.from({ length: 3 }, () =>
    Array.from({ length: 6 }, () =>
      TEMP_PASSWORD_CHARACTERS[randomInt(TEMP_PASSWORD_CHARACTERS.length)]
    ).join('')
  ).join('-');
}

export type PasswordProblem = 'too_short' | 'too_long' | 'equals_username' | 'too_simple';

const COMMON_WORDS = new Set([
  'admin', 'administrator', 'changeme', 'geheim', 'hallo', 'iloveyou', 'kennwort', 'letmein',
  'passwort', 'password', 'qwertz', 'qwerty', 'schatz', 'sommer', 'test', 'welcome', 'willkommen', 'winter'
]);
const SEQUENCES = ['1234567890', 'abcdefghijklmnopqrstuvwxyz', 'qwertzuiopasdfghjklyxcvbnm', 'qwertyuiopasdfghjklzxcvbnm']
  .flatMap((sequence) => [sequence, [...sequence].reverse().join('')])
  .map((sequence) => sequence.repeat(Math.ceil(128 / sequence.length) + 1));

/** Catches what people try first. It does not replace a list of leaked passwords. */
function isTooSimple(password: string): boolean {
  const lower = password.toLowerCase();
  if (new Set(lower).size < 5 || SEQUENCES.some((sequence) => sequence.includes(lower))) return true;
  const letters = lower.replace(/[^\p{L}]/gu, '');
  return [...COMMON_WORDS].some((word) => letters !== '' && letters.replaceAll(word, '') === '');
}

export function checkNewPassword(password: string, username: string): PasswordProblem | null {
  const normalizedPassword = password.normalize('NFC');
  const passwordLength = [...normalizedPassword].length;

  if (passwordLength < 12) return 'too_short';
  if (passwordLength > 128) return 'too_long';
  if (normalizedPassword.toLowerCase() === username.normalize('NFC').toLowerCase()) {
    return 'equals_username';
  }
  if (isTooSimple(normalizedPassword)) return 'too_simple';
  return null;
}
