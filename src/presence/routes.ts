import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import {
  addDays,
  formatTime,
  formatWeekdayDate,
  openCheckDate,
  viennaDateTime,
  viennaInstant
} from '../check/check-day.ts';
import { render } from '../http/render.ts';
import { t } from '../i18n/index.ts';
import { reportStateLabel } from './labels.ts';
import {
  HISTORY_DAYS,
  REPORT_STATES,
  findLatestReport,
  findMarkForResident,
  findResidentByUserId,
  listReportsSince,
  storeReport
} from './repository.ts';
import type { ReportState } from './repository.ts';

export interface PresenceRouteOptions {
  pool: Pool;
  now: () => Date;
}

const RESIDENTS = ['resident'] as const;

interface ReportBody {
  state?: string;
  _csrf?: string;
}

// Only these fields are read; anything else in the body is ignored.
const reportSchema = {
  body: {
    type: 'object',
    properties: {
      state: { type: 'string', maxLength: 16 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

function isReportState(value: unknown): value is ReportState {
  return typeof value === 'string' && REPORT_STATES.includes(value as ReportState);
}

/** The status line shown at the top of the residents' page. Never holds an educator's name. */
interface StatusView {
  source: 'self' | 'verified';
  stateLabel: string;
  sourceLabel: string;
  when: string;
}

export function registerPresenceRoutes(app: FastifyInstance, options: PresenceRouteOptions): void {
  const { pool, now } = options;

  function errorPage(reply: FastifyReply, statusCode: number, title: string, message: string): FastifyReply {
    return render(reply.code(statusCode), 'error', { title, message });
  }

  function noResident(reply: FastifyReply): FastifyReply {
    return errorPage(reply, 404, t('check.errors.not_found_title'), t('presence.errors.no_resident'));
  }

  function requireUserId(request: { user?: { id: string } | null }): string {
    const user = request.user;
    if (!user) throw new Error('Access check let a request without a user through');
    return user.id;
  }

  app.get('/me', { config: { access: RESIDENTS } }, async (request, reply) => {
    // The resident always comes from the session, never from the request.
    const resident = await findResidentByUserId(pool, requireUserId(request));
    if (!resident) return noResident(reply);

    const instant = now();
    const today = viennaDateTime(instant).date;
    const since = viennaInstant(addDays(today, -(HISTORY_DAYS - 1)), 0);
    const [report, mark, history] = await Promise.all([
      findLatestReport(pool, resident.id, instant),
      findMarkForResident(pool, resident.id, openCheckDate(instant)),
      listReportsSince(pool, resident.id, since, instant)
    ]);

    // Before the first report nothing is shown. After that the newer of the
    // latest report and the open check's mark; at the same time the mark wins.
    // A mark always belongs to the open check, so it shows only its time.
    let status: StatusView | null = null;
    if (report) {
      if (mark && mark.markedAt.getTime() >= report.reportedAt.getTime()) {
        status = {
          source: 'verified',
          stateLabel: mark.state === 'present' ? t('check.states.present') : t('check.states.absent'),
          sourceLabel: t('presence.source.verified'),
          when: formatTime(mark.markedAt)
        };
      } else {
        const at = report.reportedAt;
        status = {
          source: 'self',
          stateLabel: reportStateLabel(report.state),
          sourceLabel: t('presence.source.self'),
          when: viennaDateTime(at).date === today ? formatTime(at) : `${formatWeekdayDate(at)}, ${formatTime(at)}`
        };
      }
    }

    reply.header('Cache-Control', 'no-store');
    return render(reply, 'me', {
      title: t('presence.me.title'),
      heading: t('presence.me.heading'),
      currentHeading: t('presence.me.current'),
      noReport: t('presence.me.no_report'),
      status,
      actions: [
        { state: 'left', label: t('presence.actions.leave') },
        { state: 'returned', label: t('presence.actions.return') }
      ],
      historyHeading: t('presence.history.heading'),
      historyEmpty: t('presence.history.empty'),
      history: history.map((entry) => ({
        date: formatWeekdayDate(entry.reportedAt),
        time: formatTime(entry.reportedAt),
        stateLabel: reportStateLabel(entry.state),
        sourceLabel: t('presence.source.self')
      }))
    });
  });

  app.post<{ Body: ReportBody }>(
    '/me/report',
    { config: { access: RESIDENTS }, schema: reportSchema, attachValidation: true },
    async (request, reply) => {
      const userId = requireUserId(request);
      const state = request.validationError ? undefined : request.body?.state;
      if (!isReportState(state)) {
        return errorPage(reply, 400, t('common.bad_request.title'), t('presence.errors.invalid_state'));
      }

      // The time comes from the server's clock, the resident from the session.
      const result = await storeReport(pool, { userId, state, now: now() });
      switch (result.kind) {
        case 'stored':
        case 'unchanged':
          return reply.redirect('/me', 303);
        case 'rate_limited':
          return errorPage(reply, 429, t('common.error.title'), t('presence.errors.rate_limited'));
        case 'no_resident':
          return noResident(reply);
      }
    }
  );
}
