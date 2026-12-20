import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const viewsDirectory = fileURLToPath(new URL('../src/views/', import.meta.url));

void test('Eta templates use raw output only for the layout body and includes', async () => {
  const views = await readdir(viewsDirectory);

  for (const view of views.filter((file) => file.endsWith('.eta'))) {
    const contents = await readFile(`${viewsDirectory}/${view}`, 'utf8');
    for (const match of contents.matchAll(/<%~([\s\S]*?)%>/g)) {
      const expression = match[1]?.trim();
      assert.ok(
        expression === 'it.body' || expression?.startsWith('include('),
        `${view} contains an unsafe raw-output expression: ${expression}`
      );
    }
  }
});
