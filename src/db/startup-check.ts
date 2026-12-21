import type { Queryable } from './pool.ts';
import { PROTECTED_TABLES } from './rights.ts';

export type PrivilegeProblem = { kind: 'owns_tables' } | { kind: 'can_delete'; table: string };

/** Tables of current_schema() owned by current_user, and DELETE on PROTECTED_TABLES. */
export async function checkAppPrivileges(db: Queryable): Promise<PrivilegeProblem[]> {
  const problems: PrivilegeProblem[] = [];
  const owned = await db.query<{ owns: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_class
       WHERE relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
         AND relkind IN ('r', 'p')
         AND pg_has_role(current_user, relowner, 'USAGE')
     ) AS owns`
  );
  if (owned.rows[0]?.owns === true) problems.push({ kind: 'owns_tables' });

  const deletable = await db.query<{ table_name: string }>(
    `SELECT relname AS table_name FROM pg_class
     WHERE relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
       AND relname = ANY($1::text[])
       AND has_table_privilege(current_user, oid, 'DELETE')
     ORDER BY relname`,
    [[...PROTECTED_TABLES]]
  );
  for (const row of deletable.rows) problems.push({ kind: 'can_delete', table: row.table_name });
  return problems;
}
