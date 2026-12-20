import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { Config } from '../config.ts';
import { findAccountById, findAccountByUsername } from '../accounts/repository.ts';
import { normalizeUsername } from '../accounts/username.ts';
import { recordAudit } from '../audit/audit.ts';
import { withTransaction } from '../db/pool.ts';
import { t } from '../i18n/index.ts';
import { render } from '../http/render.ts';
import {
  checkNewPassword,
  hashPassword,
  verifyAgainstDummy,
  verifyPassword
} from './passwords.ts';
import type { PasswordProblem } from './passwords.ts';
import {
  checkRateLimit,
  clearUsernameFailures,
  deleteOldFailures,
  recordLoginFailure
} from './rate-limit.ts';
import {
  cookieOptions,
  createSession,
  csrfCookieName,
  deleteExpiredSessions,
  deleteSession,
  deleteSessionByToken,
  deleteUserSessions,
  randomToken,
  sessionCookieName
} from './sessions.ts';

export interface AuthRouteOptions {
  config: Config;
  pool: Pool;
}

interface LoginBody {
  username: string;
  password: string;
  _csrf: string;
}

interface PasswordBody {
  current_password?: string;
  new_password: string;
  _csrf: string;
}

const loginSchema = {
  body: {
    type: 'object',
    required: ['username', 'password', '_csrf'],
    properties: {
      username: { type: 'string', minLength: 1, maxLength: 64 },
      password: { type: 'string', minLength: 1, maxLength: 128 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const passwordSchema = {
  body: {
    type: 'object',
    required: ['new_password', '_csrf'],
    properties: {
      current_password: { type: 'string', maxLength: 128 },
      // Longer than the rule allows, so that "too long" gets its own message;
      // still bounded so no huge input reaches the hash function.
      new_password: { type: 'string', maxLength: 256 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const passwordProblemMessages: Record<PasswordProblem, () => string> = {
  too_short: () => t('auth.password.errors.too_short'),
  too_long: () => t('auth.password.errors.too_long'),
  equals_username: () => t('auth.password.errors.equals_username')
};

export function registerAuthRoutes(app: FastifyInstance, options: AuthRouteOptions): void {
  const { config, pool } = options;
  const sessionCookie = sessionCookieName(config);
  const csrfCookie = csrfCookieName(config);

  function preLoginToken(request: FastifyRequest, reply: FastifyReply): string {
    const existing = request.cookies[csrfCookie];
    if (existing && /^[A-Za-z0-9_-]{43}$/.test(existing)) return existing;
    const token = randomToken();
    reply.setCookie(csrfCookie, token, cookieOptions(config));
    return token;
  }

  function renderLogin(
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: number,
    error?: string
  ): FastifyReply {
    return render(reply.code(statusCode), 'login', {
      title: t('auth.login.title'),
      error,
      csrfToken: preLoginToken(request, reply)
    });
  }

  app.get('/login', { config: { access: 'public' } }, async (request, reply) => {
    if (request.user) return reply.redirect('/', 303);
    return renderLogin(request, reply, 200);
  });

  app.post<{ Body: LoginBody }>(
    '/login',
    { config: { access: 'public' }, schema: loginSchema, attachValidation: true },
    async (request, reply) => {
      if (request.validationError) {
        return renderLogin(request, reply, 400, t('auth.login.invalid_input'));
      }

      await deleteExpiredSessions(pool);
      await deleteOldFailures(pool);

      const username = normalizeUsername(request.body.username);
      const password = request.body.password;
      const address = request.ip;

      const limitedScope = await checkRateLimit(pool, username, address);
      if (limitedScope) {
        const account = await findAccountByUsername(pool, username);
        await recordAudit(pool, {
          action: 'login.rate_limited',
          targetUserId: account?.id ?? null,
          details: { scope: limitedScope }
        });
        return renderLogin(request, reply, 429, t('auth.login.rate_limited'));
      }

      const fail = async (
        reason: 'credentials' | 'temporary_password_invalid',
        targetUserId: string | null
      ) => {
        await recordLoginFailure(pool, username, address);
        await recordAudit(pool, { action: 'login.failed', targetUserId, details: { reason } });
        return renderLogin(request, reply, 401, t('auth.login.failed'));
      };

      const account = await findAccountByUsername(pool, username);
      if (!account) {
        await verifyAgainstDummy(password);
        return fail('credentials', null);
      }
      if (!await verifyPassword(account.passwordHash, password)) {
        return fail('credentials', account.id);
      }

      const plantedToken = request.cookies[sessionCookie];
      const result = await withTransaction(pool, async (client) => {
        if (account.mustChangePassword) {
          // One-time use and expiry, decided atomically with database time.
          const used = await client.query(
            `UPDATE users SET temp_password_used_at = now(), updated_at = now()
             WHERE id = $1 AND must_change_password
               AND temp_password_used_at IS NULL AND temp_password_expires_at > now()
             RETURNING id`,
            [account.id]
          );
          if (used.rowCount !== 1) return null;
        }
        await clearUsernameFailures(client, username);
        if (plantedToken) await deleteSessionByToken(client, plantedToken);
        const created = await createSession(client, account.id, {
          forcedChange: account.mustChangePassword
        });
        await recordAudit(client, {
          action: 'login.succeeded',
          actorUserId: account.id,
          targetUserId: account.id,
          details: { temporary: account.mustChangePassword }
        });
        return created;
      });
      if (!result) return fail('temporary_password_invalid', account.id);

      reply.setCookie(sessionCookie, result.token, cookieOptions(config));
      reply.clearCookie(csrfCookie, cookieOptions(config));
      return reply.redirect(account.mustChangePassword ? '/password' : '/', 303);
    }
  );

  app.post('/logout', { config: { access: ['administrator', 'educator', 'resident'] } }, async (request, reply) => {
    const { user, session } = request;
    if (user && session) {
      await withTransaction(pool, async (client) => {
        await deleteSession(client, session.idHash);
        await recordAudit(client, { action: 'logout', actorUserId: user.id, targetUserId: user.id });
      });
    }
    reply.clearCookie(sessionCookie, cookieOptions(config));
    return reply.redirect('/login', 303);
  });

  function renderPasswordForm(
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: number,
    error?: string
  ): FastifyReply {
    return render(reply.code(statusCode), 'password', {
      title: t('auth.password.title'),
      forced: request.user?.mustChangePassword ?? false,
      error
    });
  }

  app.get('/password', { config: { access: ['administrator', 'educator', 'resident'] } }, async (request, reply) =>
    renderPasswordForm(request, reply, 200));

  app.post<{ Body: PasswordBody }>(
    '/password',
    {
      config: { access: ['administrator', 'educator', 'resident'] },
      schema: passwordSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = request.user;
      if (!user) throw new Error('Access check let a request without a user through');
      if (request.validationError) {
        return renderPasswordForm(request, reply, 400, t('auth.password.errors.invalid_input'));
      }

      const account = await findAccountById(pool, user.id);
      if (!account) throw new Error('Session user has no account');
      const forced = account.mustChangePassword;
      const newPassword = request.body.new_password;

      if (!forced) {
        const current = request.body.current_password ?? '';
        if (current.length === 0 || !await verifyPassword(account.passwordHash, current)) {
          return renderPasswordForm(request, reply, 400, t('auth.password.errors.wrong_current'));
        }
      }

      const problem = checkNewPassword(newPassword, account.username);
      if (problem) {
        return renderPasswordForm(request, reply, 400, passwordProblemMessages[problem]());
      }
      if (await verifyPassword(account.passwordHash, newPassword)) {
        return renderPasswordForm(request, reply, 400, t('auth.password.errors.same_as_current'));
      }

      const passwordHash = await hashPassword(newPassword);
      const created = await withTransaction(pool, async (client) => {
        await client.query(
          `UPDATE users SET password_hash = $2, must_change_password = false,
             temp_password_expires_at = NULL, temp_password_used_at = NULL, updated_at = now()
           WHERE id = $1`,
          [account.id, passwordHash]
        );
        await deleteUserSessions(client, account.id);
        const session = await createSession(client, account.id, { forcedChange: false });
        await recordAudit(client, {
          action: 'password.changed',
          actorUserId: account.id,
          targetUserId: account.id
        });
        return session;
      });

      reply.setCookie(sessionCookie, created.token, cookieOptions(config));
      request.session = created.session;
      request.user = { ...user, mustChangePassword: false };
      return render(reply, 'password-changed', { title: t('auth.password.changed_title') });
    }
  );
}
