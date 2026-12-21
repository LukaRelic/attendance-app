import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { formatDate, openCheckDate, parseCheckDate } from '../check/check-day.ts';
import type { CheckDate } from '../check/check-day.ts';
import { UUID_PATTERN } from '../http/ids.ts';
import { render } from '../http/render.ts';
import { t } from '../i18n/index.ts';
import { findActiveResidentById } from '../residents/repository.ts';
import type { Resident } from '../residents/repository.ts';
import { findRoomById } from '../rooms/repository.ts';
import { cancelAbsence, listCurrentAndUpcoming, recordAbsence, validateRange } from './repository.ts';
import type { RangeProblem } from './repository.ts';

export interface AbsenceRouteOptions {
  pool: Pool;
  now: () => Date;
}

const STAFF = ['educator', 'administrator'] as const;
const ABSENCE_ID_PATTERN = /^\d{1,18}$/;

interface RangeBody {
  firstDate?: string;
  lastDate?: string;
  _csrf?: string;
}

// Only these fields are read; anything else in the body, such as a reason, is ignored.
const rangeSchema = {
  body: {
    type: 'object',
    required: ['firstDate', 'lastDate', '_csrf'],
    properties: {
      firstDate: { type: 'string', maxLength: 10 },
      lastDate: { type: 'string', maxLength: 10 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const cancelSchema = {
  body: {
    type: 'object',
    required: ['_csrf'],
    properties: {
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const problemMessages: Record<RangeProblem, () => string> = {
  in_past: () => t('absences.errors.in_past'),
  reversed: () => t('absences.errors.reversed'),
  too_long: () => t('absences.errors.too_long')
};

function requireUser(reply: FastifyReply) {
  const user = reply.request.user;
  if (!user) throw new Error('Access check let a request without a user through');
  return user;
}

function notFound(reply: FastifyReply): FastifyReply {
  return render(reply.code(404), 'error', {
    title: t('absences.errors.not_found_title'),
    message: t('absences.errors.not_found')
  });
}

function absencesUrl(residentId: string): string {
  return `/absences/residents/${residentId}`;
}

export function registerAbsenceRoutes(app: FastifyInstance, options: AbsenceRouteOptions): void {
  const { pool, now } = options;

  async function renderPage(
    reply: FastifyReply,
    statusCode: number,
    resident: Resident,
    openDate: CheckDate,
    values: { firstDate: string; lastDate: string } = { firstDate: '', lastDate: '' },
    error?: string
  ): Promise<FastifyReply> {
    const user = requireUser(reply);
    const [room, ranges] = await Promise.all([
      findRoomById(pool, resident.roomId),
      listCurrentAndUpcoming(pool, resident.id, openDate)
    ]);
    if (!room) throw new Error('Resident without a room');
    const names = { familyName: resident.familyName, firstName: resident.firstName };
    return render(reply.code(statusCode), 'absences', {
      title: t('absences.page.title', names),
      heading: t('absences.page.heading', names),
      roomLine: t('absences.page.room', { room: room.name }),
      back: user.role === 'educator'
        ? { url: `/check/${openDate}/rooms/${room.id}`, label: t('absences.page.back_check') }
        : { url: '/rooms', label: t('absences.page.back_rooms') },
      ranges: ranges.map((range) => ({
        id: range.id,
        label: t('absences.page.range', {
          first: formatDate(range.firstDate),
          last: formatDate(range.lastDate)
        }),
        cancelUrl: `/absences/${range.id}/cancel`,
        cancelLabel: range.firstDate < openDate
          ? t('absences.page.end_submit')
          : t('absences.page.cancel_submit')
      })),
      actionUrl: absencesUrl(resident.id),
      openDate,
      values,
      error
    });
  }

  app.get<{ Params: { residentId: string } }>(
    '/absences/residents/:residentId',
    { config: { access: STAFF } },
    async (request, reply) => {
      const openDate = openCheckDate(now());
      const residentId = request.params.residentId;
      if (!UUID_PATTERN.test(residentId)) return notFound(reply);
      const resident = await findActiveResidentById(pool, residentId);
      if (!resident) return notFound(reply);
      return renderPage(reply, 200, resident, openDate);
    }
  );

  app.post<{ Params: { residentId: string }; Body: RangeBody }>(
    '/absences/residents/:residentId',
    { config: { access: STAFF }, schema: rangeSchema, attachValidation: true },
    async (request, reply) => {
      const user = requireUser(reply);
      const instant = now();
      const openDate = openCheckDate(instant);
      const residentId = request.params.residentId;
      if (!UUID_PATTERN.test(residentId)) return notFound(reply);
      const resident = await findActiveResidentById(pool, residentId);
      if (!resident) return notFound(reply);

      if (request.validationError) {
        return renderPage(reply, 400, resident, openDate, undefined, t('absences.errors.invalid_date'));
      }
      const values = { firstDate: request.body.firstDate ?? '', lastDate: request.body.lastDate ?? '' };
      const firstDate = parseCheckDate(values.firstDate);
      const lastDate = parseCheckDate(values.lastDate);
      if (!firstDate || !lastDate) {
        return renderPage(reply, 400, resident, openDate, values, t('absences.errors.invalid_date'));
      }
      const problem = validateRange(firstDate, lastDate, openDate);
      if (problem) {
        return renderPage(reply, 400, resident, openDate, values, problemMessages[problem]());
      }

      const result = await recordAbsence(pool, {
        residentId,
        firstDate,
        lastDate,
        actorId: user.id,
        now: instant
      });
      switch (result.kind) {
        case 'resident_not_found':
          return notFound(reply);
        case 'overlap':
          return renderPage(reply, 400, resident, openDate, values, t('absences.errors.overlap'));
        case 'recorded':
          return reply.redirect(absencesUrl(residentId), 303);
      }
    }
  );

  app.post<{ Params: { absenceId: string } }>(
    '/absences/:absenceId/cancel',
    { config: { access: STAFF }, schema: cancelSchema, attachValidation: true },
    async (request, reply) => {
      const user = requireUser(reply);
      const instant = now();
      const absenceId = request.params.absenceId;
      if (!ABSENCE_ID_PATTERN.test(absenceId)) return notFound(reply);
      if (request.validationError) {
        return render(reply.code(400), 'error', {
          title: t('common.bad_request.title'),
          message: t('common.bad_request.message')
        });
      }

      const result = await cancelAbsence(pool, {
        absenceId,
        actorId: user.id,
        openDate: openCheckDate(instant),
        now: instant
      });
      switch (result.kind) {
        case 'not_found':
          return notFound(reply);
        case 'over':
          return render(reply.code(409), 'error', {
            title: t('absences.errors.over_title'),
            message: t('absences.errors.over')
          });
        case 'cancelled':
        case 'ended':
        case 'unchanged':
          return reply.redirect(absencesUrl(result.residentId), 303);
      }
    }
  );
}
