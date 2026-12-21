import type { Pool } from 'pg';
import type { PoolClient } from 'pg';

export const RETENTION_KINDS = [
  'marks',
  'corrections',
  'reports',
  'excuses',
  'deactivated_residents',
  'deactivated_staff',
  'login_traces',
  'audit'
] as const;

export type RetentionKind = (typeof RETENTION_KINDS)[number];
export interface KindResult { kind: RetentionKind; cutoff: string; count: number }
export type RetentionFailure = 'missing_period' | 'invalid_period' | 'placeholder' | 'busy' | 'error';
export type RetentionOutcome =
  | { kind: 'done'; results: KindResult[] }
  | { kind: 'failed'; results: KindResult[]; failedKind: RetentionKind | null; reason: RetentionFailure };

type SqlError = { code?: unknown };

function failureFor(error: unknown): RetentionFailure {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as SqlError).code
    : undefined;
  switch (code) {
    case 'AR001': return 'missing_period';
    case 'AR002': return 'invalid_period';
    case 'AR003': return 'placeholder';
    case 'AR004': return 'busy';
    default: return 'error';
  }
}

function functionFor(kind: RetentionKind, dryRun: boolean): 'retention_count' | 'purge_expired' | 'erase_expired_accounts' {
  if (dryRun) return 'retention_count';
  return kind === 'deactivated_residents' || kind === 'deactivated_staff'
    ? 'erase_expired_accounts'
    : 'purge_expired';
}

export async function runRetention(
  pool: Pool,
  options: { dryRun: boolean; allowPlaceholder: boolean }
): Promise<RetentionOutcome> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    return { kind: 'failed', results: [], failedKind: null, reason: 'error' };
  }

  const results: KindResult[] = [];
  let locked = false;
  let discardClient = false;
  try {
    const lock = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtextextended('attendance.retention:' || current_schema(), 0)) AS locked`
    );
    if (!lock.rows[0]?.locked) {
      return { kind: 'failed', results, failedKind: null, reason: 'busy' };
    }
    locked = true;

    for (const kind of RETENTION_KINDS) {
      try {
        await client.query('BEGIN');
        const functionName = functionFor(kind, options.dryRun);
        const countColumn = options.dryRun ? 'matching' : 'purged';
        const result = await client.query<{ cutoff: string; count: string }>(
          `SELECT cutoff::text AS cutoff, ${countColumn} AS count
           FROM ${functionName}($1, $2)`,
          [kind, options.allowPlaceholder]
        );
        if (!result.rows[0]) throw new Error('Retention function returned no result');
        await client.query('COMMIT');
        results.push({
          kind,
          cutoff: result.rows[0].cutoff,
          count: Number(result.rows[0].count)
        });
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discardClient = true;
        }
        return { kind: 'failed', results, failedKind: kind, reason: failureFor(error) };
      }
    }
    return { kind: 'done', results };
  } catch (error) {
    return { kind: 'failed', results, failedKind: null, reason: failureFor(error) };
  } finally {
    let discard = discardClient;
    if (locked) {
      try {
        await client.query(
          `SELECT pg_advisory_unlock(hashtextextended('attendance.retention:' || current_schema(), 0))`
        );
      } catch {
        discard = true;
      }
    }
    client.release(discard);
  }
}
