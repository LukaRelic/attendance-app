import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidUsername, normalizeUsername } from '../../src/accounts/username.ts';

void test('normalizeUsername trims and lowercases usernames', () => {
  assert.equal(normalizeUsername(' Mia.Muster '), 'mia.muster');
});

void test('isValidUsername accepts only 3 to 32 allowed lowercase characters', () => {
  for (const username of ['ab', 'a'.repeat(33), 'a b', '<script>', "x'; drop table users;--"]) {
    assert.equal(isValidUsername(normalizeUsername(username)), false, username);
  }

  assert.equal(isValidUsername('mia.muster'), true);
  assert.equal(isValidUsername('user_123-name'), true);
});
