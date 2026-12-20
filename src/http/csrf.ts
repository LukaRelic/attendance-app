import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';
import { csrfCookieName } from '../auth/sessions.ts';
import { t } from '../i18n/index.ts';
import { render } from './render.ts';

export function tokensMatch(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string' || expected.length === 0) return false;
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(actual, 'utf8');
  if (expectedBuffer.length !== actualBuffer.length) return false;
  return timingSafeEqual(expectedBuffer, actualBuffer);
}

function submittedToken(request: FastifyRequest): unknown {
  const body = request.body;
  if (typeof body !== 'object' || body === null) return undefined;
  return (body as Record<string, unknown>)._csrf;
}

function refuse(reply: FastifyReply): FastifyReply {
  return render(reply.code(403), 'error', {
    title: t('common.forbidden.title'),
    message: t('common.forbidden.csrf')
  });
}

/**
 * Design section 8, step 2. Runs after the session is loaded and before the
 * access check. Only POST changes state in this application.
 */
export function csrfPreHandler(config: Config) {
  return async function checkCsrf(request: FastifyRequest, reply: FastifyReply) {
    if (request.method !== 'POST') return;

    const origin = request.headers.origin;
    if (origin !== undefined && origin !== config.publicOrigin) return refuse(reply);

    const token = submittedToken(request);
    if (request.routeOptions.config.access === 'public') {
      // The login form: a double-submit token from the pre-login cookie.
      const cookieToken = request.cookies[csrfCookieName(config)] ?? '';
      if (!tokensMatch(cookieToken, token)) return refuse(reply);
      return;
    }

    if (request.session) {
      if (!tokensMatch(request.session.csrfToken, token)) return refuse(reply);
      return;
    }
    // Protected route without a session: the access check answers 401 and the
    // route never runs, so there is nothing to protect here.
  };
}

export function installCsrf(app: FastifyInstance, config: Config): void {
  app.addHook('preHandler', csrfPreHandler(config));
}
