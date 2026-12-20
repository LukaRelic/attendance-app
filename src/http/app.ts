import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import type { Writable } from 'node:stream';
import type { Pool } from 'pg';
import type { Config } from '../config.ts';
import { installAccessControl } from './access.ts';
import { render } from './render.ts';
import { installSecurity } from './security.ts';
import { t } from '../i18n/index.ts';

export interface AppOptions {
  config: Config;
  pool?: Pool;
  logStream?: Writable;
  registerRoutes?: (app: FastifyInstance) => void;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      ...(options.logStream ? { stream: options.logStream } : {}),
      serializers: {
        req: (request) => ({
          method: request.method,
          route: request.routeOptions.url
        }),
        res: (reply) => ({
          statusCode: reply.statusCode
        })
      }
    }
  });

  installAccessControl(app);
  installSecurity(app, options.config);

  app.get('/', { config: { access: 'public' } }, async (_request, reply) =>
    render(reply, 'home', { name: t('common.home.guest') }));

  app.get('/static/app.css', { config: { access: 'public' } }, async (_request, reply) => {
    const stylesheet = await readFile(new URL('../public/app.css', import.meta.url));
    return reply.type('text/css; charset=utf-8').send(stylesheet);
  });

  options.registerRoutes?.(app);
  return app;
}
