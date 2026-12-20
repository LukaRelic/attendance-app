import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidName, normalizeName } from '../../src/residents/names.ts';
import {
  isValidRoomName,
  normalizeRoomName,
  parsePosition
} from '../../src/rooms/repository.ts';

void test('resident names normalize to NFC, trim, and collapse whitespace', () => {
  assert.equal(normalizeName('  Zoe\u0308-Marie  '), 'Zoë-Marie');
  assert.equal(normalizeName(' Anna   Lena '), 'Anna Lena');
  assert.equal(isValidName('Zoë-Marie'), true);
  assert.equal(isValidName("O'Beispiel"), true);
  assert.equal(isValidName('Anna Lena'), true);
});

void test('resident names reject invalid characters, starts, and lengths', () => {
  for (const name of ['', 'a'.repeat(61), '<script>', '-Lina', 'Anna\u0000Lena']) {
    assert.equal(isValidName(name), false, JSON.stringify(name));
  }
  assert.equal(isValidName(normalizeName('Anna\tLena')), false);
  assert.equal(isValidName(normalizeName('\nAnna Lena')), false);
});

void test('room names normalize and reject empty, overlong, or control-character values', () => {
  assert.equal(normalizeRoomName('  Zimmer   Nord  '), 'Zimmer Nord');
  assert.equal(isValidRoomName('Zimmer Nord'), true);
  assert.equal(isValidRoomName(''), false);
  assert.equal(isValidRoomName('x'.repeat(41)), false);
  assert.equal(isValidRoomName('Zimmer\u0000Nord'), false);
  assert.equal(isValidRoomName(normalizeRoomName('Zimmer\tNord')), false);
});

void test('positions accept only integers from 1 through 9999', () => {
  assert.equal(parsePosition('1'), 1);
  assert.equal(parsePosition('9999'), 9999);
  for (const value of ['0', '10000', '12a', 'zwölf']) {
    assert.equal(parsePosition(value), null, value);
  }
});
