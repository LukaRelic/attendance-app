import type { Pool } from 'pg';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { withRole } from './db.ts';
import type { TestDatabase } from './db.ts';

/** The retention lock key of design section 5, computed in the caller's schema. */
export const RETENTION_LOCK_KEY = `hashtextextended('attendance.retention:' || current_schema(), 0)`;

/** Sets a period as the owner, who alone may change the table. */
export async function setPeriod(
  database: TestDatabase,
  kind: string,
  days: number,
  status: 'placeholder' | 'approved' = 'approved'
): Promise<void> {
  await withRole(database.superPool, DATABASE_ROLES.owner, (owner) =>
    owner.query('UPDATE retention_periods SET days = $2, status = $3 WHERE kind = $1', [kind, days, status]));
}

export async function insertUser(
  pool: Pool,
  input: { username: string; role: 'administrator' | 'educator' | 'resident'; deactivatedAt?: string | null }
): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password, deactivated_at)
     VALUES ($1, $2, 'invented-hash', false, $3) RETURNING id`,
    [input.username, input.role, input.deactivatedAt ?? null]
  );
  return result.rows[0]!.id;
}

export async function insertRoom(pool: Pool, name: string, position: number): Promise<string> {
  const result = await pool.query<{ id: string }>(
    'INSERT INTO rooms (name, position) VALUES ($1, $2) RETURNING id',
    [name, position]
  );
  return result.rows[0]!.id;
}

/** A resident account with its record. */
export async function insertResident(
  pool: Pool,
  input: { username: string; firstName: string; familyName: string; roomId: string; deactivatedAt?: string | null }
): Promise<{ userId: string; residentId: string }> {
  const userId = await insertUser(pool, {
    username: input.username, role: 'resident', deactivatedAt: input.deactivatedAt ?? null
  });
  const result = await pool.query<{ id: string }>(
    `INSERT INTO residents (user_id, first_name, family_name, room_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [userId, input.firstName, input.familyName, input.roomId]
  );
  return { userId, residentId: result.rows[0]!.id };
}

/** Every row of every table of the schema, read as superuser. */
export async function snapshotAll(database: TestDatabase): Promise<Record<string, string[]>> {
  const tables = await database.superPool.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    [database.schema]
  );
  const result: Record<string, string[]> = {};
  for (const { name } of tables.rows) {
    const rows = await database.superPool.query<{ row: string }>(
      `SELECT t::text AS row FROM "${name.replaceAll('"', '""')}" t ORDER BY 1`
    );
    result[name] = rows.rows.map((entry) => entry.row);
  }
  return result;
}

export async function openCheckDateNow(database: TestDatabase): Promise<string> {
  const result = await database.superPool.query<{ date: string }>(
    `SELECT to_char(open_check_date(now()), 'YYYY-MM-DD') AS date`
  );
  return result.rows[0]!.date;
}
