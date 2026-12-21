import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { DATABASE_ROLES, RIGHTS_MATRIX } from '../../src/db/rights.ts';
import type { TableRights } from '../../src/db/rights.ts';
import { createTestDatabase, withRole } from '../helpers/db.ts';

const TABLE_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] as const;
const COLUMN_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] as const;
const CHECKED_ROLES = [
  { key: 'app', name: DATABASE_ROLES.app },
  { key: 'retention', name: DATABASE_ROLES.retention },
  { key: 'purger', name: DATABASE_ROLES.purger }
] as const;

function expectedTableRights(rights: TableRights, role: (typeof CHECKED_ROLES)[number]['key']): string[] {
  if (role === 'app') return rights.app;
  if (role === 'purger') return rights.purger;
  return [];
}

/** Every difference between the schema's tables and RIGHTS_MATRIX, as readable lines. */
async function compareWithMatrix(pool: Pool, schema: string): Promise<string[]> {
  const differences: string[] = [];
  const tables = await pool.query<{ oid: number; name: string }>(
    `SELECT c.oid, c.relname AS name FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
     ORDER BY c.relname`,
    [schema]
  );
  const tableNames = new Set(tables.rows.map((row) => row.name));
  for (const name of Object.keys(RIGHTS_MATRIX)) {
    if (!tableNames.has(name)) differences.push(`${name} is in RIGHTS_MATRIX but not in the schema`);
  }

  for (const table of tables.rows) {
    const rights = RIGHTS_MATRIX[table.name];
    if (!rights) {
      differences.push(`${table.name} is missing from RIGHTS_MATRIX`);
      continue;
    }
    const columns = await pool.query<{ attnum: number; name: string }>(
      `SELECT attnum, attname AS name FROM pg_attribute
       WHERE attrelid = $1 AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
      [table.oid]
    );
    for (const role of CHECKED_ROLES) {
      const expected = new Set<string>(expectedTableRights(rights, role.key));
      for (const privilege of TABLE_PRIVILEGES) {
        const result = await pool.query<{ granted: boolean }>(
          'SELECT has_table_privilege($1, $2::oid, $3) AS granted',
          [role.name, table.oid, privilege]
        );
        const granted = result.rows[0]?.granted === true;
        if (granted !== expected.has(privilege)) {
          differences.push(`${role.name} ${granted ? 'has' : 'lacks'} ${privilege} on ${table.name}`);
        }
      }
      for (const column of columns.rows) {
        for (const privilege of COLUMN_PRIVILEGES) {
          const result = await pool.query<{ granted: boolean }>(
            'SELECT has_column_privilege($1, $2::oid, $3::smallint, $4) AS granted',
            [role.name, table.oid, column.attnum, privilege]
          );
          const granted = result.rows[0]?.granted === true;
          const shouldHave = expected.has(privilege) || (
            role.key === 'app' && privilege === 'UPDATE'
            && (rights.appUpdateColumns ?? []).includes(column.name)
          );
          if (granted !== shouldHave) {
            differences.push(
              `${role.name} ${granted ? 'has' : 'lacks'} ${privilege} on ${table.name}.${column.name}`
            );
          }
        }
      }
    }
  }
  return differences;
}

void test('every table has exactly the rights of RIGHTS_MATRIX, and a table missing from it fails', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  assert.deepEqual(await compareWithMatrix(database.superPool, database.schema), []);

  await withRole(database.superPool, DATABASE_ROLES.owner, (owner) =>
    owner.query('CREATE TABLE extra_table (id integer)'));
  assert.deepEqual(
    await compareWithMatrix(database.superPool, database.schema),
    ['extra_table is missing from RIGHTS_MATRIX']
  );
});

void test('a right beyond the matrix, or a missing one, fails the comparison', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await owner.query(`GRANT UPDATE (first_date) ON excused_absences TO ${DATABASE_ROLES.app}`);
    await owner.query(`GRANT SELECT ON rooms TO ${DATABASE_ROLES.retention}`);
    await owner.query(`REVOKE DELETE ON presence_reports FROM ${DATABASE_ROLES.purger}`);
  });
  const differences = await compareWithMatrix(database.superPool, database.schema);
  assert.ok(differences.includes('attendance_app has UPDATE on excused_absences.first_date'), differences.join('\n'));
  assert.ok(differences.includes('attendance_retention has SELECT on rooms'), differences.join('\n'));
  assert.ok(differences.includes('attendance_purger lacks DELETE on presence_reports'), differences.join('\n'));
});

void test('PROTECTED_TABLES and the excused_absences columns match the plan', () => {
  for (const table of ['audit_log', 'presence_reports', 'attendance_corrections', 'excused_absences',
    'attendance_marks', 'residents', 'users']) {
    assert.equal(RIGHTS_MATRIX[table]?.app.includes('DELETE'), false, table);
  }
  assert.deepEqual(RIGHTS_MATRIX.excused_absences?.appUpdateColumns,
    ['last_date', 'cancelled_by', 'cancelled_at', 'ended_by', 'ended_at']);
});
