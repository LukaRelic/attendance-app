import { createPool } from '../db/pool.ts';
import { migrate } from '../db/migrate.ts';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  process.stderr.write('DATABASE_URL is required\n');
  process.exitCode = 1;
} else {
  const pool = createPool(databaseUrl);
  try {
    const applied = await migrate(pool);
    process.stdout.write(
      applied.length > 0
        ? `Applied migrations: ${applied.join(', ')}\n`
        : 'No migrations to apply\n'
    );
  } catch {
    process.stderr.write('Database migration failed\n');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
