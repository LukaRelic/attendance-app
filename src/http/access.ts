import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { Config } from '../config.ts';
import { recordRefusal } from '../audit/audit.ts';
import { loadSession, sessionCookieName } from '../auth/sessions.ts';
import type { SessionInfo, SessionUser } from '../auth/sessions.ts';
import { withTransaction } from '../db/pool.ts';
import { t } from '../i18n/index.ts';
import { installCsrf } from './csrf.ts';
import { render } from './render.ts';

export type Role = 'administrator' | 'educator' | 'resident';
export type AccessRule = 'public' | readonly Role[];

const roles: readonly Role[] = ['administrator', 'educator', 'resident'];

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: AccessRule;
  }
  interface FastifyRequest {
    user: SessionUser | null;
    session: SessionInfo | null;
  }
}

/** The only routes a user with a temporary password may use (design section 8, step 4). */
const forcedChangeAllowed = new Set([
  'GET /password',
  'POST /password',
  'POST /logout',
  'GET /static/app.css'
]);

export function isValidAccessRule(value: unknown): value is AccessRule {
  if (value === 'public') return true;
  return Array.isArray(value)
    && value.length > 0
    && value.every((role) => roles.includes(role as Role));
}

function routeKey(request: FastifyRequest): string {
  return `${request.method} ${request.routeOptions.url ?? ''}`;
}

function notLoggedIn(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return reply.redirect('/login', 303);
  }
  return render(reply.code(401), 'error', {
    title: t('common.unauthorized.title'),
    message: t('common.unauthorized.message')
  });
}

export interface AccessOptions {
  config: Config;
  pool?: Pool;
}

export function installAccessControl(app: FastifyInstance, options: AccessOptions): void {
  const { config, pool } = options;

  app.decorateRequest('user', null);
  app.decorateRequest('session', null);

  app.addHook('onRoute', (route) => {
    if (!isValidAccessRule(route.config?.access)) {
      throw new Error(`Route ${String(route.method)} ${route.url} must declare a valid config.access`);
    }
  });

  // Step 1: load the session and the user's current role from the database.
  app.addHook('preHandler', async (request) => {
    request.user = null;
    request.session = null;
    if (!pool) return;
    const token = request.cookies[sessionCookieName(config)];
    if (!token) return;
    const loaded = await loadSession(pool, token);
    if (!loaded) return;
    request.user = loaded.user;
    request.session = loaded.session;
  });

  // Step 2: CSRF.
  installCsrf(app, config);

  // Steps 3 and 4: access rule and forced password change.
  app.addHook('preHandler', async (request, reply) => {
    const access = request.routeOptions.config.access;
    const user = request.user;

    if (access !== 'public') {
      if (!user) return notLoggedIn(request, reply);
      // Unknown URLs have no rule; a logged-in user gets the 404 response.
      if (access !== undefined && !access.includes(user.role)) {
        if (pool) {
          await withTransaction(pool, (client) => recordRefusal(client, {
            action: 'access.denied',
            actorUserId: user.id,
            details: { method: request.method, route: request.routeOptions.url ?? '' }
          }));
        }
        return render(reply.code(403), 'error', {
          title: t('common.forbidden.title'),
          message: t('common.forbidden.message')
        });
      }
    }

    if (user?.mustChangePassword && !forcedChangeAllowed.has(routeKey(request))) {
      if (request.method === 'GET' || request.method === 'HEAD') {
        return reply.redirect('/password', 303);
      }
      return render(reply.code(403), 'error', {
        title: t('common.forbidden.title'),
        message: t('common.forbidden.password_change')
      });
    }
  });
}
