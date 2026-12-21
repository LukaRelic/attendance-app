import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { findAccountById } from '../accounts/repository.ts';
import type { Account } from '../accounts/repository.ts';
import { roleLabel } from '../accounts/routes.ts';
import { recordRefusal } from '../audit/audit.ts';
import { formatDate, formatTime, viennaDateTime } from '../check/check-day.ts';
import { withTransaction } from '../db/pool.ts';
import { UUID_PATTERN } from '../http/ids.ts';
import { render } from '../http/render.ts';
import { t } from '../i18n/index.ts';
import { erasePerson } from './erase.ts';

export interface ErasureRouteOptions {
  pool: Pool;
}

interface EraseBody {
  username?: string;
  _csrf?: string;
}

const eraseSchema = {
  body: {
    type: 'object',
    required: ['username', '_csrf'],
    properties: {
      username: { type: 'string', maxLength: 64 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

type ErrorKey = 'not_found' | 'forbidden' | 'active' | 'last_administrator' | 'busy' | 'bad_request';

const errorTexts: Record<ErrorKey, () => { title: string; message: string }> = {
  not_found: () => ({ title: t('accounts.not_found.title'), message: t('accounts.not_found.message') }),
  forbidden: () => ({ title: t('common.forbidden.title'), message: t('common.forbidden.message') }),
  active: () => ({ title: t('erasure.errors.active.title'), message: t('erasure.errors.active.message') }),
  last_administrator: () => ({
    title: t('erasure.errors.last_administrator.title'),
    message: t('erasure.errors.last_administrator.message')
  }),
  busy: () => ({ title: t('erasure.errors.busy.title'), message: t('erasure.errors.busy.message') }),
  bad_request: () => ({ title: t('common.bad_request.title'), message: t('common.bad_request.message') })
};

function renderError(reply: FastifyReply, statusCode: number, key: ErrorKey): FastifyReply {
  return render(reply.code(statusCode), 'error', errorTexts[key]());
}

function formatInstant(instant: Date): string {
  return `${formatDate(viennaDateTime(instant).date)}, ${formatTime(instant)}`;
}

function renderPage(reply: FastifyReply, statusCode: number, account: Account, error?: string): FastifyReply {
  return render(reply.code(statusCode), 'erase', {
    title: t('erasure.page.title'),
    id: account.id,
    usernameLine: t('erasure.page.username', { username: account.username }),
    roleLine: t('erasure.page.role', { role: roleLabel(account.role) }),
    deactivatedLine: account.deactivatedAt
      ? t('erasure.page.deactivated_since', { date: formatInstant(account.deactivatedAt) })
      : '',
    error
  });
}

export function registerErasureRoutes(app: FastifyInstance, options: ErasureRouteOptions): void {
  const { pool } = options;

  function requireUserId(request: FastifyRequest): string {
    if (!request.user) throw new Error('Access check let a request without a user through');
    return request.user.id;
  }

  /** The own account is refused before anything is read, as in stage 4a. */
  async function refuseOwn(request: FastifyRequest, actorId: string): Promise<void> {
    await withTransaction(pool, (client) => recordRefusal(client, {
      action: 'access.denied',
      actorUserId: actorId,
      targetUserId: actorId,
      details: { method: request.method, route: request.routeOptions.url ?? '' }
    }));
  }

  app.get<{ Params: { id: string } }>(
    '/accounts/:id/erase',
    { config: { access: ['administrator'] } },
    async (request, reply) => {
      const actorId = requireUserId(request);
      const targetId = request.params.id;
      if (!UUID_PATTERN.test(targetId)) return renderError(reply, 404, 'not_found');
      if (targetId === actorId) {
        await refuseOwn(request, actorId);
        return renderError(reply, 403, 'forbidden');
      }
      const account = await findAccountById(pool, targetId);
      if (!account || account.erasedAt !== null) return renderError(reply, 404, 'not_found');
      if (account.deactivatedAt === null) return renderError(reply, 409, 'active');
      return renderPage(reply, 200, account);
    }
  );

  // Only `username` and `_csrf` are read from the body. Every check that
  // decides the erasure runs again inside erase_person, under its locks.
  app.post<{ Params: { id: string }; Body: EraseBody }>(
    '/accounts/:id/erase',
    {
      config: { access: ['administrator'] },
      schema: eraseSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const actorId = requireUserId(request);
      const targetId = request.params.id;
      if (!UUID_PATTERN.test(targetId)) return renderError(reply, 404, 'not_found');
      if (targetId === actorId) {
        await refuseOwn(request, actorId);
        return renderError(reply, 403, 'forbidden');
      }
      if (request.validationError) return renderError(reply, 400, 'bad_request');

      const result = await erasePerson(pool, {
        targetId,
        actorId,
        confirmUsername: (request.body.username ?? '').trim()
      });
      switch (result) {
        case 'erased':
          return reply.redirect('/accounts', 303);
        case 'wrong_username': {
          const account = await findAccountById(pool, targetId);
          if (!account || account.erasedAt !== null) return renderError(reply, 404, 'not_found');
          return renderPage(reply, 400, account, t('erasure.errors.wrong_username'));
        }
        case 'active':
          return renderError(reply, 409, 'active');
        case 'last_administrator':
          return renderError(reply, 409, 'last_administrator');
        case 'busy':
          return renderError(reply, 409, 'busy');
        case 'not_found':
          return renderError(reply, 404, 'not_found');
        case 'own_account':
        case 'actor_inactive':
          return renderError(reply, 403, 'forbidden');
      }
    }
  );
}
