import type { CheckDate } from '../check/check-day.ts';
import type { Queryable } from '../db/pool.ts';

export async function findCutoffDate(
  db: Queryable,
  kind: 'marks' | 'corrections' | 'excuses',
  now: Date
): Promise<CheckDate | null> {
  const result = await db.query<{ cutoff_date: CheckDate | null }>(
    `SELECT to_char(cutoff_date, 'YYYY-MM-DD') AS cutoff_date
     FROM retention_cutoffs($2::timestamptz)
     WHERE kind = $1`,
    [kind, now]
  );
  return result.rows[0]?.cutoff_date ?? null;
}
