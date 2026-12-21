import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { UUID_PATTERN } from '../http/ids.ts';
import { render } from '../http/render.ts';
import { t } from '../i18n/index.ts';
import { exportAccount } from './build.ts';

export interface ExportRouteOptions {
  pool: Pool;
  now: () => Date;
}

export function registerExportRoutes(app: FastifyInstance, options: ExportRouteOptions): void {
  const { pool, now } = options;

  // Only `_csrf` is read from the body (by the CSRF step). The file is built in
  // memory, sent once and never logged or stored.
  app.post<{ Params: { id: string } }>(
    '/accounts/:id/export',
    { config: { access: ['administrator'] } },
    async (request, reply) => {
      const user = request.user;
      if (!user) throw new Error('Access check let a request without a user through');
      const notFound = () => render(reply.code(404), 'error', {
        title: t('accounts.not_found.title'),
        message: t('accounts.not_found.message')
      });
      if (!UUID_PATTERN.test(request.params.id)) return notFound();

      const file = await exportAccount(pool, { targetId: request.params.id, actorId: user.id, now: now() });
      if (!file) return notFound();

      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', `attachment; filename="${file.filename}"`)
        .type('application/json; charset=utf-8')
        .send(file.body);
    }
  );
}
