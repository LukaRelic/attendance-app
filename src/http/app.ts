import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyFormbody from '@fastify/formbody';
import { readFile } from 'node:fs/promises';
import type { Writable } from 'node:stream';
import type { Pool } from 'pg';
import type { Config } from '../config.ts';
import { registerAbsenceRoutes } from '../absences/routes.ts';
import { registerAccountRoutes, registerHomeRoute } from '../accounts/routes.ts';
import { registerAuthRoutes } from '../auth/routes.ts';
import { registerCheckRoutes } from '../check/routes.ts';
import { registerErasureRoutes } from '../erasure/routes.ts';
import { registerExportRoutes } from '../export/routes.ts';
import { registerHistoryRoutes } from '../history/routes.ts';
import { registerPresenceRoutes } from '../presence/routes.ts';
import { registerRoomRoutes } from '../rooms/routes.ts';
import { installAccessControl } from './access.ts';
import { installSecurity } from './security.ts';

const stylesheet = await readFile(new URL('../public/app.css', import.meta.url));

export interface AppOptions {
  config: Config;
  pool?: Pool;
  now?: () => Date;
  logStream?: Writable;
  registerRoutes?: (app: FastifyInstance) => void;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const proxies = options.config.trustProxy;
  const app = Fastify({
    trustProxy: proxies !== false && ((_address: string, hop: number) => hop < proxies),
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

  await app.register(fastifyCookie);
  await app.register(fastifyFormbody);

  installAccessControl(app, { config: options.config, pool: options.pool });
  installSecurity(app, options.config);

  app.get('/static/app.css', { config: { access: 'public' } }, (_request, reply) => {
    return reply.type('text/css; charset=utf-8').send(stylesheet);
  });

  registerHomeRoute(app);

  if (options.pool) {
    registerAuthRoutes(app, { config: options.config, pool: options.pool });
    const now = options.now ?? (() => new Date());
    registerAccountRoutes(app, { pool: options.pool, now });
    registerRoomRoutes(app, { pool: options.pool });
    registerCheckRoutes(app, { pool: options.pool, now });
    registerPresenceRoutes(app, { pool: options.pool, now });
    registerAbsenceRoutes(app, { pool: options.pool, now });
    registerHistoryRoutes(app, { pool: options.pool, now });
    registerExportRoutes(app, { pool: options.pool, now });
    registerErasureRoutes(app, { pool: options.pool });
  }

  options.registerRoutes?.(app);
  return app;
}
