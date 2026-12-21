import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { render } from '../http/render.ts';
import { UUID_PATTERN } from '../http/ids.ts';
import { t } from '../i18n/index.ts';
import { reportStateLabel } from '../presence/labels.ts';
import { findActiveResidentById } from '../residents/repository.ts';
import { findRoomById } from '../rooms/repository.ts';
import {
  CHECK_DATE_PATTERN,
  formatDate,
  formatTime,
  formatWeekdayDate,
  checkWindow,
  isCheckOpen,
  lastClosedCheckDate,
  openCheckDate
} from './check-day.ts';
import type { CheckDate } from './check-day.ts';
import {
  MARK_STATES,
  REASON_CODES,
  applyMark,
  findNeighbourRooms,
  findNextRoomWithUnchecked,
  listCheckOverview,
  listRoomMarks,
  roomHasUnchecked
} from './repository.ts';
import type { LatestReport, MarkState, ReasonCode, SavedMark } from './repository.ts';

export interface CheckRouteOptions {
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

const changeLabels: Record<MarkState, () => string> = {
  present: () => t('check.actions.change_to_present'),
  absent: () => t('check.actions.change_to_absent')
};

const reasonLabels: Record<ReasonCode, () => string> = {
  mistap: () => t('check.reasons.mistap'),
  returned_later: () => t('check.reasons.returned_later'),
  other: () => t('check.reasons.other')
};

function isMarkState(value: unknown): value is MarkState {
  return typeof value === 'string' && MARK_STATES.includes(value as MarkState);
}

function isReasonCode(value: unknown): value is ReasonCode {
  return typeof value === 'string' && REASON_CODES.includes(value as ReasonCode);
}

interface MarkBody {
  state?: string;
  version?: string;
  reason?: string;
  _csrf?: string;
}

// Only these fields are read; anything else in the body is ignored.
const markSchema = {
  body: {
    type: 'object',
    required: ['state', 'version', '_csrf'],
    properties: {
      state: { type: 'string', maxLength: 16 },
      version: { type: 'string', maxLength: 10 },
      reason: { type: 'string', maxLength: 32 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

function savedMarkView(mark: SavedMark) {
  return {
    state: mark.state,
    stateLabel: stateLabels[mark.state](),
    markedBy: t('check.room.marked_by', { username: mark.markedByUsername, time: formatTime(mark.markedAt) })
  };
}

function reportLine(report: LatestReport | null, date: CheckDate): string | null {
  if (!report) return null;
  const { start, end } = checkWindow(date);
  const state = reportStateLabel(report.state);
  return report.reportedAt >= start && report.reportedAt < end
    ? t('check.report.line', { state, time: formatTime(report.reportedAt) })
    : t('check.report.line_dated', {
      state,
      date: formatWeekdayDate(report.reportedAt),
      time: formatTime(report.reportedAt)
    });
}

function excusedLine(excusedUntil: CheckDate | null): string | null {
  return excusedUntil ? t('check.excused.until', { date: formatDate(excusedUntil) }) : null;
}

export function registerCheckRoutes(app: FastifyInstance, options: CheckRouteOptions): void {
  const { pool, now } = options;

  /** The open or the last closed check; any other value is not a visible date. */
  function visibleDate(value: string, instant: Date): CheckDate | null {
    if (!CHECK_DATE_PATTERN.test(value)) return null;
    if (value === openCheckDate(instant) || value === lastClosedCheckDate(instant)) return value;
    return null;
  }

  function notFound(reply: FastifyReply): FastifyReply {
    return render(reply.code(404), 'error', {
      title: t('check.errors.not_found_title'),
      message: t('check.errors.not_found')
    });
  }

  function badRequest(reply: FastifyReply, message: string): FastifyReply {
    return render(reply.code(400), 'error', {
      title: t('check.errors.invalid_title'),
      message
    });
  }

  function roomUrl(date: CheckDate, roomId: string): string {
    return `/check/${date}/rooms/${roomId}`;
  }

  async function renderRoomPage(
    reply: FastifyReply,
    statusCode: number,
    page: {
      date: CheckDate;
      roomId: string;
      open: boolean;
      doneRoomId?: string | null;
      title?: string;
      notice?: string;
      noticeResidentId?: string;
    }
  ): Promise<FastifyReply> {
    const room = await findRoomById(pool, page.roomId);
    if (!room) return notFound(reply);
    const [marks, neighbours, doneRoom] = await Promise.all([
      listRoomMarks(pool, page.date, room.id, now()),
      findNeighbourRooms(pool, room.position),
      page.doneRoomId ? findRoomById(pool, page.doneRoomId) : Promise.resolve(null)
    ]);

    return render(reply.code(statusCode), 'check-room', {
      title: page.title ?? t('check.room.title', { room: room.name }),
      heading: t('check.room.heading', { room: room.name }),
      dateLine: t('check.room.date', { date: formatDate(page.date) }),
      statusLabel: page.open ? t('check.room.open') : t('check.room.closed'),
      open: page.open,
      notice: page.notice ?? null,
      done: doneRoom
        ? {
          message: t('check.room.done', { room: doneRoom.name }),
          link: t('check.room.done_link', { room: doneRoom.name }),
          url: roomUrl(page.date, doneRoom.id)
        }
        : null,
      overview: { url: `/check/${page.date}`, label: t('check.room.overview') },
      previous: neighbours.previous
        ? { url: roomUrl(page.date, neighbours.previous.id), label: t('check.room.previous', { room: neighbours.previous.name }) }
        : null,
      next: neighbours.next
        ? { url: roomUrl(page.date, neighbours.next.id), label: t('check.room.next', { room: neighbours.next.name }) }
        : null,
      residents: marks.map((entry) => {
        const other: MarkState | null = entry.mark ? (entry.mark.state === 'present' ? 'absent' : 'present') : null;
        return {
          id: entry.residentId,
          name: t('check.room.resident_name', { familyName: entry.familyName, firstName: entry.firstName }),
          mark: entry.mark ? savedMarkView(entry.mark) : null,
          reportLine: reportLine(entry.latestReport, page.date),
          excusedLine: excusedLine(entry.excusedUntil),
          absencesUrl: page.open ? `/absences/residents/${entry.residentId}` : null,
          uncheckedLabel: stateLabels.unchecked(),
          version: entry.mark?.version ?? 0,
          changeTo: other,
          changeLabel: other ? changeLabels[other]() : '',
          notice: page.noticeResidentId === entry.residentId ? page.notice ?? null : null
        };
      }),
      actionUrl: (residentId: string) => `/check/${page.date}/residents/${residentId}/mark`,
      presentLabel: t('check.actions.present'),
      absentLabel: t('check.actions.absent'),
      reasonLabel: t('check.actions.reason_label'),
      reasonPlaceholder: t('check.actions.reason_placeholder'),
      reasons: REASON_CODES.map((code) => ({ value: code, label: reasonLabels[code]() })),
      absencesLinkLabel: t('check.room.absences_link'),
      residentsLabel: t('check.room.residents'),
      roomsNavLabel: t('check.room.rooms_nav'),
      emptyLabel: t('check.room.empty')
    });
  }

  app.get('/check', { config: { access: EDUCATORS } }, async (_request, reply) =>
    reply.redirect(`/check/${openCheckDate(now())}`, 303));

  app.get<{ Params: { date: string }; Querystring: Record<string, unknown> }>(
    '/check/:date',
    { config: { access: EDUCATORS } },
    async (request, reply) => {
      const instant = now();
      const date = visibleDate(request.params.date, instant);
      if (!date) return notFound(reply);
      const rooms = await listCheckOverview(pool, date, instant);
      const done = request.query.done;
      const doneRoom = typeof done === 'string' && UUID_PATTERN.test(done)
        ? rooms.find((room) => room.id === done) ?? null
        : null;
      const residents = rooms.flatMap((room) => room.residents.map((resident) => ({
        ...resident,
        roomName: room.name,
        reportLine: reportLine(resident.latestReport, date),
        excusedLine: excusedLine(resident.excusedUntil),
        name: t('check.room.resident_name', {
          familyName: resident.familyName,
          firstName: resident.firstName
        })
      })));
      const counts = {
        present: residents.filter((resident) => resident.state === 'present').length,
        absent: residents.filter((resident) => resident.state === 'absent').length,
        unchecked: residents.filter((resident) => resident.state === null).length,
        total: residents.length
      };
      return render(reply, 'check-overview', {
        title: t('check.overview.title'),
        heading: t('check.overview.heading'),
        roomsHeading: t('check.overview.rooms'),
        dateLine: t('check.room.date', { date: formatDate(date) }),
        statusLabel: isCheckOpen(date, instant) ? t('check.room.open') : t('check.room.closed'),
        counts: [
          { label: t('check.overview.present'), value: counts.present },
          { label: t('check.overview.absent'), value: counts.absent },
          { label: t('check.overview.unchecked'), value: counts.unchecked },
          { label: t('check.overview.total'), value: counts.total }
        ],
        rooms: rooms.map((room) => ({
          ...room,
          url: roomUrl(date, room.id),
          status: room.residents.length === 0
            ? t('check.overview.empty')
            : room.residents.some((resident) => resident.state === null)
              ? t('check.overview.open_room', {
                count: room.residents.filter((resident) => resident.state === null).length
              })
              : t('check.overview.complete')
        })),
        uncheckedResidents: residents.filter((resident) => resident.state === null),
        absentUnreportedResidents: residents.filter(
          (resident) => resident.state === 'absent' && resident.excusedUntil === null
            && resident.latestReport?.state !== 'left'
        ),
        absentReportedOutResidents: residents.filter(
          (resident) => resident.state === 'absent' && resident.excusedUntil === null
            && resident.latestReport?.state === 'left'
        ),
        absentExcusedResidents: residents.filter(
          (resident) => resident.state === 'absent' && resident.excusedUntil !== null
        ),
        uncheckedHeading: t('check.overview.unchecked_heading'),
        absentUnreportedHeading: t('check.overview.absent_unreported'),
        absentReportedOutHeading: t('check.overview.absent_reported_out'),
        absentExcusedHeading: t('check.overview.absent_excused'),
        roomLabel: t('check.overview.room_label'),
        done: doneRoom
          ? {
            message: t('check.room.done', { room: doneRoom.name }),
            link: t('check.room.done_link', { room: doneRoom.name }),
            url: roomUrl(date, doneRoom.id)
          }
          : null
      });
    }
  );

  app.get<{ Params: { date: string; roomId: string }; Querystring: Record<string, unknown> }>(
    '/check/:date/rooms/:roomId',
    { config: { access: EDUCATORS } },
    async (request, reply) => {
      const instant = now();
      const date = visibleDate(request.params.date, instant);
      if (!date || !UUID_PATTERN.test(request.params.roomId)) return notFound(reply);
      const done = request.query.done;
      return renderRoomPage(reply, 200, {
        date,
        roomId: request.params.roomId,
        open: isCheckOpen(date, instant),
        doneRoomId: typeof done === 'string' && UUID_PATTERN.test(done) ? done : null
      });
    }
  );

  app.post<{ Params: { date: string; residentId: string }; Body: MarkBody }>(
    '/check/:date/residents/:residentId/mark',
    { config: { access: EDUCATORS }, schema: markSchema, attachValidation: true },
    async (request, reply) => {
      const user = request.user;
      if (!user) throw new Error('Access check let a request without a user through');

      // 1. The body.
      if (request.validationError) return badRequest(reply, t('check.errors.invalid_input'));
      const { state, version, reason } = request.body;
      if (!isMarkState(state) || typeof version !== 'string' || !/^\d{1,9}$/.test(version)) {
        return badRequest(reply, t('check.errors.invalid_input'));
      }
      const reasonCode = reason === undefined || reason === '' ? null : reason;
      if (reasonCode !== null && !isReasonCode(reasonCode)) {
        return badRequest(reply, t('check.errors.reason_required'));
      }

      // 2. The date, decided by the server's clock at this moment.
      const instant = now();
      const date = visibleDate(request.params.date, instant);
      const residentId = request.params.residentId;
      if (!date || !UUID_PATTERN.test(residentId)) return notFound(reply);

      if (!isCheckOpen(date, instant)) {
        const resident = await findActiveResidentById(pool, residentId);
        if (!resident) return notFound(reply);
        return renderRoomPage(reply, 409, {
          date,
          roomId: resident.roomId,
          open: false,
          title: t('check.closed.title'),
          notice: t('check.closed.message')
        });
      }

      // 3. Save.
      const result = await applyMark(pool, {
        checkDate: date,
        residentId,
        state,
        seenVersion: Number(version),
        reason: reasonCode,
        educatorId: user.id,
        now: instant
      });

      // 4. Answer.
      switch (result.kind) {
        case 'resident_not_found':
          return notFound(reply);
        case 'reason_required':
          return badRequest(reply, t('check.errors.reason_required'));
        case 'conflict': {
          const notice = result.current
            ? t('check.conflict.saved_by', {
              username: result.current.markedByUsername,
              time: formatTime(result.current.markedAt),
              state: inlineStateLabels[result.current.state]()
            })
            : t('check.conflict.changed');
          return renderRoomPage(reply, 409, {
            date,
            roomId: result.roomId,
            open: true,
            title: t('check.conflict.title'),
            notice,
            noticeResidentId: residentId
          });
        }
        case 'saved':
          if (result.firstMark && !await roomHasUnchecked(pool, date, result.roomId)) {
            const next = await findNextRoomWithUnchecked(pool, date, result.roomId);
            const target = next ? roomUrl(date, next.id) : `/check/${date}`;
            return reply.redirect(`${target}?done=${result.roomId}`, 303);
          }
          return reply.redirect(`${roomUrl(date, result.roomId)}#resident-${residentId}`, 303);
        case 'unchanged':
          return reply.redirect(`${roomUrl(date, result.roomId)}#resident-${residentId}`, 303);
      }
    }
  );
}
