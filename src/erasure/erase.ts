import type { Queryable } from '../db/pool.ts';

export const ERASE_RESULTS = [
  'erased', 'own_account', 'actor_inactive', 'busy', 'not_found', 'active', 'wrong_username', 'last_administrator'
] as const;
export type EraseResult = (typeof ERASE_RESULTS)[number];

/**
 * Calls erase_person (design section 5), which checks the actor, the target
 * and the typed username under the administrator lock and the retention lock,
 * and erases in the same statement.
 */
export async function erasePerson(
  db: Queryable,
  input: { targetId: string; actorId: string; confirmUsername: string }
): Promise<EraseResult> {
  const result = await db.query<{ result: string }>(
    'SELECT erase_person($1, $2, $3) AS result',
    [input.targetId, input.actorId, input.confirmUsername]
  );
  const value = result.rows[0]?.result;
  const known = ERASE_RESULTS.find((candidate) => candidate === value);
  if (!known) throw new Error('erase_person returned an unknown result');
  return known;
}
