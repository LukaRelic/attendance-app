import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkNewPassword,
  generateTemporaryPassword,
  hashPassword,
  verifyAgainstDummy,
  verifyPassword
} from '../../src/auth/passwords.ts';

void test('password hashes use the configured Argon2id parameters', async () => {
  const hash = await hashPassword('a sufficiently long test password');
  assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(await verifyPassword(hash, 'a sufficiently long test password'), true);
  assert.equal(await verifyPassword(hash, 'a different test password'), false);
  assert.equal(await verifyAgainstDummy('a different test password'), false);
});

void test('password hashing and verification normalize Unicode to NFC', async () => {
  const nfcPassword = 'café password';
  const nfdPassword = nfcPassword.normalize('NFD');
  const hash = await hashPassword(nfcPassword);

  assert.equal(await verifyPassword(hash, nfcPassword), true);
  assert.equal(await verifyPassword(hash, nfdPassword), true);
});

void test('temporary passwords use the required format and distinct secure randomness', () => {
  const passwords = new Set(Array.from({ length: 1000 }, generateTemporaryPassword));
  assert.equal(passwords.size, 1000);
  for (const password of passwords) {
    assert.match(password, /^[a-hjkmnp-z2-9]{6}-[a-hjkmnp-z2-9]{6}-[a-hjkmnp-z2-9]{6}$/);
  }
});

void test('checkNewPassword enforces code-point length and username inequality', () => {
  assert.equal(checkNewPassword('a'.repeat(11), 'mia.muster'), 'too_short');
  assert.equal(checkNewPassword('😀'.repeat(129), 'mia.muster'), 'too_long');
  assert.equal(checkNewPassword('Resident.User', 'resident.user'), 'equals_username');
  assert.equal(checkNewPassword('a valid new password', 'mia.muster'), null);
});

void test('checkNewPassword refuses what people try first', () => {
  for (const password of ['123456789012', '098765432109', 'aaaaaaaaaaaa', 'Passwort2026!', 'password123456', 'qwertzuiopas', 'PasswortPasswort1']) {
    assert.equal(checkNewPassword(password, 'mia.muster'), 'too_simple', password);
  }
  for (const password of ['vier Lampen im Garten', 'mein Passwort ist lang', '7391-5820-4466']) {
    assert.equal(checkNewPassword(password, 'mia.muster'), null, password);
  }
});
