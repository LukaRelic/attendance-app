import type { Pool, PoolClient } from 'pg';
import { roleLabel } from '../accounts/routes.ts';
import type { Role } from '../accounts/repository.ts';
import { recordAudit } from '../audit/audit.ts';
import { viennaDateTime } from '../check/check-day.ts';
import { withTransaction } from '../db/pool.ts';
import { t } from '../i18n/index.ts';
import { reportStateLabel } from '../presence/labels.ts';
import type { ReportState } from '../presence/repository.ts';

export interface ExportFile {
  filename: string;
  body: string;
}

type MarkState = 'present' | 'absent';
type Reason = 'mistap' | 'returned_later' | 'other';

const markStateLabels: Record<MarkState, () => string> = {
  present: () => t('check.states_inline.present'),
  absent: () => t('check.states_inline.absent')
};

const reasonLabels: Record<Reason, () => string> = {
  mistap: () => t('check.reasons.mistap'),
  returned_later: () => t('check.reasons.returned_later'),
  other: () => t('check.reasons.other')
};

const rangeActionLabels: Record<'created' | 'cancelled' | 'ended', () => string> = {
  created: () => t('export.range_action.created'),
  cancelled: () => t('export.range_action.cancelled'),
  ended: () => t('export.range_action.ended')
};

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

interface AccountRow {
  username: string;
  role: Role;
  created_at: Date;
  updated_at: Date;
  deactivated_at: Date | null;
  erased_at: Date | null;
}

/**
 * Only columns of the person's own rows are read. Other people's IDs (the
 * marking educator, the resident of a staff action, audit actors and targets)
 * are used in WHERE clauses only and never selected.
 */
async function residentSections(client: PoolClient, userId: string) {
  const record = await client.query<{
    id: string;
    first_name: string;
    family_name: string;
    room: string;
    created_at: Date;
  }>(
    `SELECT residents.id, residents.first_name, residents.family_name, rooms.name AS room, residents.created_at
     FROM residents JOIN rooms ON rooms.id = residents.room_id
     WHERE residents.user_id = $1`,
    [userId]
  );
  const resident = record.rows[0];
  if (!resident) return null;

  const marks = await client.query<{ date: string; state: MarkState; marked_at: Date }>(
    `SELECT to_char(check_date, 'YYYY-MM-DD') AS date, state, marked_at
     FROM attendance_marks WHERE resident_id = $1 ORDER BY check_date`,
    [resident.id]
  );
  const corrections = await client.query<{
    date: string; from_state: MarkState; to_state: MarkState; reason: Reason; corrected_at: Date;
  }>(
    `SELECT to_char(check_date, 'YYYY-MM-DD') AS date, from_state, to_state, reason, corrected_at
     FROM attendance_corrections WHERE resident_id = $1 ORDER BY corrected_at, id`,
    [resident.id]
  );
  const reports = await client.query<{ state: ReportState; reported_at: Date }>(
    `SELECT state, reported_at FROM presence_reports
     WHERE resident_id = $1 ORDER BY reported_at, id`,
    [resident.id]
  );
  const ranges = await client.query<{
    first_date: string; last_date: string; created_at: Date; cancelled_at: Date | null; ended_at: Date | null;
  }>(
    `SELECT to_char(first_date, 'YYYY-MM-DD') AS first_date, to_char(last_date, 'YYYY-MM-DD') AS last_date,
       created_at, cancelled_at, ended_at
     FROM excused_absences WHERE resident_id = $1 ORDER BY first_date, id`,
    [resident.id]
  );

  return {
    bewohnerdaten: {
      vorname: resident.first_name,
      nachname: resident.family_name,
      zimmer: resident.room,
      angelegt_am: resident.created_at.toISOString()
    },
    kontrollen: marks.rows.map((row) => ({
      datum: row.date,
      status: markStateLabels[row.state](),
      quelle: t('export.source.mark'),
      zeit: row.marked_at.toISOString()
    })),
    korrekturen: corrections.rows.map((row) => ({
      datum: row.date,
      vorher: markStateLabels[row.from_state](),
      nachher: markStateLabels[row.to_state](),
      grund: reasonLabels[row.reason](),
      zeit: row.corrected_at.toISOString()
    })),
    selbstmeldungen: reports.rows.map((row) => ({
      zeit: row.reported_at.toISOString(),
      meldung: reportStateLabel(row.state),
      quelle: t('export.source.report')
    })),
    entschuldigte_abwesenheiten: ranges.rows.map((row) => ({
      von: row.first_date,
      bis: row.last_date,
      eingetragen_am: row.created_at.toISOString(),
      storniert_am: iso(row.cancelled_at),
      beendet_am: iso(row.ended_at)
    }))
  };
}

async function staffSections(client: PoolClient, userId: string) {
  const marks = await client.query<{ date: string; state: MarkState; marked_at: Date }>(
    `SELECT to_char(check_date, 'YYYY-MM-DD') AS date, state, marked_at
     FROM attendance_marks WHERE marked_by = $1 ORDER BY check_date, marked_at`,
    [userId]
  );
  const corrections = await client.query<{
    date: string; from_state: MarkState; to_state: MarkState; reason: Reason; corrected_at: Date;
  }>(
    `SELECT to_char(check_date, 'YYYY-MM-DD') AS date, from_state, to_state, reason, corrected_at
     FROM attendance_corrections WHERE corrected_by = $1 ORDER BY corrected_at, id`,
    [userId]
  );
  const ranges = await client.query<{
    first_date: string; last_date: string; action: 'created' | 'cancelled' | 'ended'; at: Date;
  }>(
    `SELECT to_char(first_date, 'YYYY-MM-DD') AS first_date,
       to_char(last_date, 'YYYY-MM-DD') AS last_date, action, at
     FROM (
       SELECT id, first_date, last_date, 'created' AS action, created_at AS at
       FROM excused_absences WHERE created_by = $1
       UNION ALL
       SELECT id, first_date, last_date, 'cancelled', cancelled_at
       FROM excused_absences WHERE cancelled_by = $1
       UNION ALL
       SELECT id, first_date, last_date, 'ended', ended_at
       FROM excused_absences WHERE ended_by = $1
     ) actions
     ORDER BY at, id`,
    [userId]
  );

  return {
    eigene_kontrollen: marks.rows.map((row) => ({
      datum: row.date,
      status: markStateLabels[row.state](),
      zeit: row.marked_at.toISOString()
    })),
    eigene_korrekturen: corrections.rows.map((row) => ({
      datum: row.date,
      vorher: markStateLabels[row.from_state](),
      nachher: markStateLabels[row.to_state](),
      grund: reasonLabels[row.reason](),
      zeit: row.corrected_at.toISOString()
    })),
    eigene_abwesenheitseintraege: ranges.rows.map((row) => ({
      von: row.first_date,
      bis: row.last_date,
      aktion: rangeActionLabels[row.action](),
      zeit: row.at.toISOString()
    }))
  };
}

async function auditSection(client: PoolClient, userId: string) {
  const entries = await client.query<{ action: string; occurred_at: Date; own: boolean }>(
    `SELECT action, occurred_at, actor_user_id IS NOT DISTINCT FROM $1::uuid AS own
     FROM audit_log
     WHERE actor_user_id = $1 OR target_user_id = $1
     ORDER BY occurred_at, id`,
    [userId]
  );
  return entries.rows.map((row) => ({
    aktion: row.action,
    zeit: row.occurred_at.toISOString(),
    rolle: row.own ? t('export.audit_role.actor') : t('export.audit_role.target')
  }));
}

/**
 * Design section 8. Reads everything in one REPEATABLE READ transaction and
 * records `account.exported` in it; the file exists only after the commit.
 * null for an unknown or erased account, which writes no entry.
 */
export async function exportAccount(
  pool: Pool,
  input: { targetId: string; actorId: string; now: Date }
): Promise<ExportFile | null> {
  const data = await withTransaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const accountResult = await client.query<AccountRow>(
      `SELECT username, role, created_at, updated_at, deactivated_at, erased_at
       FROM users WHERE id = $1`,
      [input.targetId]
    );
    const account = accountResult.rows[0];
    if (!account || account.erased_at !== null) return null;

    const resident = account.role === 'resident' ? await residentSections(client, input.targetId) : null;
    const staff = account.role === 'resident' ? null : await staffSections(client, input.targetId);
    const protokoll = await auditSection(client, input.targetId);

    await recordAudit(client, {
      action: 'account.exported',
      actorUserId: input.actorId,
      targetUserId: input.targetId
    });

    return {
      format: 'auskunft-1',
      erstellt_am: input.now.toISOString(),
      konto: {
        benutzername: account.username,
        rolle: roleLabel(account.role),
        angelegt_am: account.created_at.toISOString(),
        geaendert_am: account.updated_at.toISOString(),
        deaktiviert_am: iso(account.deactivated_at)
      },
      bewohnerdaten: resident?.bewohnerdaten ?? null,
      kontrollen: resident?.kontrollen ?? [],
      korrekturen: resident?.korrekturen ?? [],
      selbstmeldungen: resident?.selbstmeldungen ?? [],
      entschuldigte_abwesenheiten: resident?.entschuldigte_abwesenheiten ?? [],
      eigene_kontrollen: staff?.eigene_kontrollen ?? [],
      eigene_korrekturen: staff?.eigene_korrekturen ?? [],
      eigene_abwesenheitseintraege: staff?.eigene_abwesenheitseintraege ?? [],
      protokoll
    };
  });
  if (data === null) return null;
  return {
    filename: `auskunft-${viennaDateTime(input.now).date}.json`,
    body: JSON.stringify(data, null, 2)
  };
}
