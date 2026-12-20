import assert from 'node:assert/strict';
import test from 'node:test';
import { t } from '../../src/i18n/index.ts';

void test('replaces translation placeholders', () => {
  assert.equal(t('common.home.heading', { name: 'Gast' }), 'Willkommen, Gast');
});

void test('throws an error naming an unknown translation key', () => {
  assert.throws(
    () => t('common.unknown.key'),
    new Error('Missing translation: common.unknown.key')
  );
});
