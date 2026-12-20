import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { getTranslationKeys } from '../src/i18n/index.ts';

const sourceDirectory = fileURLToPath(new URL('../src/', import.meta.url));

async function findFiles(directory: string, extension: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return findFiles(path, extension);
    return entry.isFile() && entry.name.endsWith(extension) ? [path] : [];
  }));
  return files.flat();
}

void test('all translation keys are used and all literal t() keys exist', async () => {
  const files = [
    ...await findFiles(sourceDirectory, '.ts'),
    ...await findFiles(`${sourceDirectory}/views`, '.eta')
  ];
  const references = new Set<string>();

  for (const file of files) {
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/\bt\('([a-z0-9_.-]+)'(?:\s*,[^)]*)?\)/g)) {
      if (match[1]) references.add(match[1]);
    }
  }

  const keys = new Set(getTranslationKeys());
  assert.deepEqual([...references].filter((key) => !keys.has(key)), []);
  assert.deepEqual([...keys].filter((key) => !references.has(key)), []);
});
