import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { withTransaction } from './pool.ts';

const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url));

export async function migrate(pool: Pool): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const rows = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations'
  );
  const appliedVersions = new Set(rows.rows.map((row) => row.version));
  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const applied: string[] = [];

  for (const file of files) {
    const version = file.slice(0, -4);
    if (appliedVersions.has(version)) continue;

    const sql = await readFile(new URL(`../../migrations/${file}`, import.meta.url), 'utf8');
    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
    });
    applied.push(version);
  }

  return applied;
}
