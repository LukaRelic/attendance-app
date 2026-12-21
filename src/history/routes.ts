import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { recordAudit } from '../audit/audit.ts';
import {
  addDays,
  formatDate,
  formatTime,
  lastClosedCheckDate,
  openCheckDate,
  parseCheckDate
} from '../check/check-day.ts';
import type { CheckDate } from '../check/check-day.ts';
import type { MarkState, ReasonCode } from '../check/repository.ts';
import { render } from '../http/render.ts';
import { t } from '../i18n/index.ts';
import { findCutoffDate } from '../retention/cutoffs.ts';
import { listCorrections, listHistory } from './repository.ts';

export interface HistoryRouteOptions {
  pool: Pool;
  now: () => Date;
}

const EDUCATORS = ['educator'] as const;

const stateLabels: Record<MarkState | 'unchecked', () => string> = {
  present: () => t('check.states.present'),
  absent: () => t('check.states.absent'),
  unchecked: () => t('check.states.unchecked')
};

const inlineStateLabels: Record<MarkState, () => string> = {
  present: () => t('check.states_inline.present'),
  absent: () => t('check.states_inline.absent')
};

const reasonLabels: Record<ReasonCode, () => string> = {
  mistap: () => t('check.reasons.mistap'),
  returned_later: () => t('check.reasons.returned_later'),
  other: () => t('check.reasons.other')
};

function notFound(reply: FastifyReply): FastifyReply {
  return render(reply.code(404), 'error', {
    title: t('history.errors.not_found_title'),
    message: t('history.errors.not_found')
  });
}

function historyUrl(date: CheckDate): string {
  return `/history/${date}`;
}

function residentName(person: { familyName: string; firstName: string }): string {
  return t('check.room.resident_name', { familyName: person.familyName, firstName: person.firstName });
}

export function registerHistoryRoutes(app: FastifyInstance, options: HistoryRouteOptions): void {
  const { pool, now } = options;

  /** A real calendar date inside the marks period and before the open check. */
  async function pastDate(value: unknown, instant: Date): Promise<CheckDate | null> {
    if (typeof value !== 'string') return null;
    const date = parseCheckDate(value);
    if (date === null || date >= openCheckDate(instant)) return null;
    const cutoff = await findCutoffDate(pool, 'marks', instant);
    return cutoff !== null && date >= cutoff ? date : null;
  }

  app.get<{ Querystring: Record<string, unknown> }>(
    '/history',
    { config: { access: EDUCATORS } },
    async (request, reply) => {
      const instant = now();
      if (!Object.hasOwn(request.query, 'date')) {
        return reply.redirect(historyUrl(lastClosedCheckDate(instant)), 303);
      }
      const date = await pastDate(request.query.date, instant);
      if (!date) return notFound(reply);
      return reply.redirect(historyUrl(date), 303);
    }
  );

  app.get<{ Params: { date: string } }>(
    '/history/:date',
    { config: { access: EDUCATORS } },
    async (request, reply) => {
      const user = request.user;
      if (!user) throw new Error('Access check let a request without a user through');
      const instant = now();
      const date = await pastDate(request.params.date, instant);
      if (!date) return notFound(reply);

      // Every view is recorded before anything is shown (decision 7a).
      await recordAudit(pool, {
        action: 'history.viewed',
        actorUserId: user.id,
        details: { checkDate: date }
      });

      const [rooms, corrections] = await Promise.all([
        listHistory(pool, date, instant),
        listCorrections(pool, date, instant)
      ]);
      const residents = rooms.flatMap((room) => room.residents);
      const next = addDays(date, 1);
      const minDate = await findCutoffDate(pool, 'marks', instant);

      return render(reply, 'history', {
        title: t('history.page.title', { date: formatDate(date) }),
        heading: t('history.page.heading', { date: formatDate(date) }),
        statusLabel: t('check.room.closed'),
        date,
        minDate,
        maxDate: lastClosedCheckDate(instant),
        previous: { url: historyUrl(addDays(date, -1)), label: t('history.page.previous') },
        next: next < openCheckDate(instant)
          ? { url: historyUrl(next), label: t('history.page.next') }
          : null,
        counts: [
          { label: t('check.overview.present'), value: residents.filter((r) => r.mark?.state === 'present').length },
          { label: t('check.overview.absent'), value: residents.filter((r) => r.mark?.state === 'absent').length },
          { label: t('check.overview.unchecked'), value: residents.filter((r) => r.mark === null).length },
          { label: t('check.overview.total'), value: residents.length }
        ],
        rooms: rooms.map((room) => ({
          id: room.id,
          heading: t('check.room.heading', { room: room.name }),
          residents: room.residents.map((resident) => ({
            id: resident.id,
            name: residentName(resident),
            state: resident.mark?.state ?? 'unchecked',
            stateLabel: stateLabels[resident.mark?.state ?? 'unchecked'](),
            markedBy: resident.mark
              ? t('check.room.marked_by', {
                username: resident.mark.markedByUsername,
                time: formatTime(resident.mark.markedAt)
              })
              : null,
            deactivated: resident.deactivated,
            excusedLine: resident.excusedUntil
              ? t('check.excused.until', { date: formatDate(resident.excusedUntil) })
              : null
          }))
        })),
        corrections: corrections.map((correction) => t('history.corrections.line', {
          time: formatTime(correction.correctedAt),
          name: residentName(correction),
          from: inlineStateLabels[correction.fromState](),
          to: inlineStateLabels[correction.toState](),
          reason: reasonLabels[correction.reason](),
          previous: correction.previousMarkedByUsername,
          corrected: correction.correctedByUsername
        })),
        emptyRoomLabel: t('check.room.empty')
      });
    }
  );
}
