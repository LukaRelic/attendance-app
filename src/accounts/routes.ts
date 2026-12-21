import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { recordAudit, recordRefusal } from '../audit/audit.ts';
import { withTransaction } from '../db/pool.ts';
import { render } from '../http/render.ts';
import { UUID_PATTERN } from '../http/ids.ts';
import { t } from '../i18n/index.ts';
import {
  InvalidUsernameError,
  ROLES,
  UsernameTakenError,
  createAccount,
  findAccountById,
  issueTemporaryPassword,
  listAccounts
} from './repository.ts';
import type { Role } from './repository.ts';
import { isValidUsername, normalizeUsername } from './username.ts';
import { changeRole, deactivateAccount, reactivateAccount } from './administration.ts';
import type { AccountChangeResult, RefusalContext } from './administration.ts';

export interface AccountRouteOptions {
  pool: Pool;
  now: () => Date;
}

interface ChangeRoleBody {
  role?: string;
  _csrf?: string;
}

interface CreateAccountBody {
  username?: string;
  role?: string;
  _csrf?: string;
}

const ALL_ROLES: readonly Role[] = ['administrator', 'educator', 'resident'];
// Resident accounts are created with the resident form, which also gives them a
// room. A resident account without one would never appear in the 8 p.m. check.
const ACCOUNT_FORM_ROLES: readonly Role[] = ['administrator', 'educator'];
const roleLabels: Record<Role, () => string> = {
  administrator: () => t('accounts.roles.administrator'),
  educator: () => t('accounts.roles.educator'),
  resident: () => t('accounts.roles.resident')
};

export function roleLabel(role: Role): string {
  return roleLabels[role]();
}

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && ROLES.includes(value as Role);
}

/**
 * Who may reset whose password (design section 10). The target must come from
 * the database, never from the request.
 */
export function canResetPassword(
  actor: Role,
  actorId: string,
  target: { id: string; role: Role }
): boolean {
  return actor === 'administrator' && actorId !== target.id;
}

/** The roles whose accounts a user sees in the account list. */
function visibleRoles(actor: Role): readonly Role[] {
  return actor === 'administrator' ? ROLES : [];
}

const createAccountSchema = {
  body: {
    type: 'object',
    required: ['username', 'role', '_csrf'],
    properties: {
      username: { type: 'string', maxLength: 64 },
      role: { type: 'string', maxLength: 32 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const changeRoleSchema = {
  body: {
    type: 'object',
    required: ['role', '_csrf'],
    properties: {
      role: { type: 'string', maxLength: 32 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

function requireUser(reply: FastifyReply) {
  const user = reply.request.user;
  if (!user) throw new Error('Access check let a request without a user through');
  return user;
}

// The start page needs no database, so buildApp registers it even without a pool.
export function registerHomeRoute(app: FastifyInstance): void {
  app.get('/', { config: { access: ALL_ROLES } }, async (_request, reply) => {
    const user = requireUser(reply);
    return render(reply, 'home', {
      username: user.username,
      roleName: roleLabel(user.role),
      showAccountList: user.role === 'administrator',
      showCreateAccount: user.role === 'administrator',
      showRoomSetup: user.role === 'administrator',
      showCheck: user.role === 'educator',
      showHistory: user.role === 'educator',
      showMe: user.role === 'resident'
    });
  });
}

export function registerAccountRoutes(app: FastifyInstance, options: AccountRouteOptions): void {
  const { pool, now } = options;

  app.get('/accounts', { config: { access: ['administrator'] } }, async (_request, reply) => {
    const user = requireUser(reply);
    const accounts = await listAccounts(pool, visibleRoles(user.role));
    return render(reply, 'accounts', {
      title: t('accounts.list.title'),
      showCreateAccount: user.role === 'administrator',
      accounts: accounts.map((account) => {
        const own = account.id === user.id;
        const erased = account.erasedAt !== null;
        const active = account.deactivatedAt === null;
        // An erased placeholder gets no action at all (design section 9).
        const administers = user.role === 'administrator' && !own && !erased;
        let statusName = t('accounts.list.status_active');
        if (erased) statusName = t('erasure.list.status_erased');
        else if (!active) statusName = t('accounts.list.status_deactivated');
        return {
          id: account.id,
          username: account.username,
          roleName: roleLabel(account.role),
          statusName,
          own,
          canExport: user.role === 'administrator' && !erased,
          canErase: administers && !active,
          canReset: !erased && active && canResetPassword(user.role, user.id, account),
          canDeactivate: administers && active,
          canReactivate: administers && !active,
          roleOptions: administers && active && ACCOUNT_FORM_ROLES.includes(account.role)
            ? ACCOUNT_FORM_ROLES.map((role) => ({
              value: role,
              label: roleLabel(role),
              selected: role === account.role
            }))
            : null
        };
      })
    });
  });

  function renderError(reply: FastifyReply, statusCode: number, key: 'not_found' | 'forbidden' | 'deactivated' | 'last_administrator' | 'invalid_role'): FastifyReply {
    const texts = {
      not_found: () => ({ title: t('accounts.not_found.title'), message: t('accounts.not_found.message') }),
      forbidden: () => ({ title: t('common.forbidden.title'), message: t('common.forbidden.message') }),
      deactivated: () => ({ title: t('accounts.errors.deactivated.title'), message: t('accounts.errors.deactivated.message') }),
      last_administrator: () => ({
        title: t('accounts.errors.last_administrator.title'),
        message: t('accounts.errors.last_administrator.message')
      }),
      invalid_role: () => ({ title: t('accounts.errors.invalid_role.title'), message: t('accounts.errors.invalid_role.message') })
    };
    return render(reply.code(statusCode), 'error', texts[key]());
  }

  function answerChange(reply: FastifyReply, result: AccountChangeResult): FastifyReply {
    switch (result.kind) {
      case 'changed':
      case 'unchanged':
        return reply.redirect('/accounts', 303);
      case 'not_found':
        return renderError(reply, 404, 'not_found');
      case 'own_account':
      case 'actor_inactive':
        return renderError(reply, 403, 'forbidden');
      case 'target_deactivated':
        return renderError(reply, 409, 'deactivated');
      case 'last_administrator':
        return renderError(reply, 409, 'last_administrator');
      case 'invalid_role':
        return renderError(reply, 400, 'invalid_role');
    }
  }

  function refusalContext(request: { method: string; routeOptions: { url?: string } }): RefusalContext {
    return { method: request.method, route: request.routeOptions.url ?? '' };
  }

  // For these three routes only `_csrf` (read by the CSRF step) and `role` are
  // read from the body; every other field is ignored. The target comes from the database.
  app.post<{ Params: { id: string } }>(
    '/accounts/:id/deactivate',
    { config: { access: ['administrator'] } },
    async (request, reply) => {
      const user = requireUser(reply);
      if (!UUID_PATTERN.test(request.params.id)) return renderError(reply, 404, 'not_found');
      const result = await deactivateAccount(pool, {
        actorId: user.id,
        targetId: request.params.id,
        now: now(),
        refusal: refusalContext(request)
      });
      return answerChange(reply, result);
    }
  );

  app.post<{ Params: { id: string } }>(
    '/accounts/:id/reactivate',
    { config: { access: ['administrator'] } },
    async (request, reply) => {
      const user = requireUser(reply);
      if (!UUID_PATTERN.test(request.params.id)) return renderError(reply, 404, 'not_found');
      const result = await reactivateAccount(pool, {
        actorId: user.id,
        targetId: request.params.id,
        refusal: refusalContext(request)
      });
      return answerChange(reply, result);
    }
  );

  app.post<{ Params: { id: string }; Body: ChangeRoleBody }>(
    '/accounts/:id/role',
    {
      config: { access: ['administrator'] },
      schema: changeRoleSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      if (!UUID_PATTERN.test(request.params.id)) return renderError(reply, 404, 'not_found');
      if (request.validationError) return renderError(reply, 400, 'invalid_role');
      const result = await changeRole(pool, {
        actorId: user.id,
        targetId: request.params.id,
        role: request.body.role ?? '',
        refusal: refusalContext(request)
      });
      return answerChange(reply, result);
    }
  );

  function renderNewAccountForm(
    reply: FastifyReply,
    statusCode: number,
    values: { username?: string; role?: string } = {},
    error?: string
  ): FastifyReply {
    return render(reply.code(statusCode), 'account-new', {
      title: t('accounts.new.title'),
      error,
      username: values.username ?? '',
      selectedRole: values.role ?? '',
      roles: ACCOUNT_FORM_ROLES.map((role) => ({ value: role, label: roleLabel(role) }))
    });
  }

  app.get('/accounts/new', { config: { access: ['administrator'] } }, async (_request, reply) =>
    renderNewAccountForm(reply, 200));

  app.post<{ Body: CreateAccountBody }>(
    '/accounts',
    {
      config: { access: ['administrator'] },
      schema: createAccountSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      if (request.validationError) {
        return renderNewAccountForm(reply, 400, {}, t('accounts.new.errors.invalid_input'));
      }
      const typedUsername = request.body.username ?? '';
      const role = request.body.role;
      const values = { username: typedUsername, role: isRole(role) ? role : '' };

      if (role === 'resident') {
        return renderNewAccountForm(reply, 400, { username: typedUsername }, t('accounts.new.errors.resident_role'));
      }
      if (!isRole(role)) {
        return renderNewAccountForm(reply, 400, values, t('accounts.new.errors.invalid_role'));
      }
      if (!isValidUsername(normalizeUsername(typedUsername))) {
        return renderNewAccountForm(reply, 400, values, t('accounts.new.errors.invalid_username'));
      }

      let created: Awaited<ReturnType<typeof createAccount>>;
      try {
        created = await withTransaction(pool, async (client) => {
          const result = await createAccount(client, { username: typedUsername, role });
          await recordAudit(client, {
            action: 'account.created',
            actorUserId: user.id,
            targetUserId: result.account.id,
            details: { role }
          });
          return result;
        });
      } catch (error) {
        if (error instanceof UsernameTakenError) {
          return renderNewAccountForm(reply, 400, values, t('accounts.new.errors.username_taken'));
        }
        if (error instanceof InvalidUsernameError) {
          return renderNewAccountForm(reply, 400, values, t('accounts.new.errors.invalid_username'));
        }
        throw error;
      }

      reply.header('Cache-Control', 'no-store');
      return render(reply, 'temporary-password', {
        title: t('accounts.created.title'),
        heading: t('accounts.created.heading'),
        message: t('accounts.created.message', {
          username: created.account.username,
          role: roleLabel(created.account.role)
        }),
        temporaryPassword: created.temporaryPassword
      });
    }
  );

  app.post<{ Params: { id: string } }>(
    '/accounts/:id/password-reset',
    { config: { access: ['administrator'] } },
    async (request, reply) => {
      const user = requireUser(reply);
      const notFound = () => render(reply.code(404), 'error', {
        title: t('accounts.not_found.title'),
        message: t('accounts.not_found.message')
      });
      const targetId = request.params.id;
      if (!UUID_PATTERN.test(targetId)) return notFound();

      // Only `_csrf` is read from the body (by the CSRF step); every other field is ignored.
      const outcome = await withTransaction(pool, async (client) => {
        const target = await findAccountById(client, targetId);
        if (!target) return { kind: 'not_found' } as const;
        if (!canResetPassword(user.role, user.id, target)) {
          await recordRefusal(client, {
            action: 'access.denied',
            actorUserId: user.id,
            targetUserId: target.id,
            details: { method: request.method, route: request.routeOptions.url ?? '' }
          });
          return { kind: 'forbidden' } as const;
        }
        // Locked, so that a deactivation committed in the meantime is seen.
        const current = await client.query<{ deactivated_at: Date | null }>(
          'SELECT deactivated_at FROM users WHERE id = $1 FOR UPDATE',
          [target.id]
        );
        const locked = current.rows[0];
        if (!locked) return { kind: 'not_found' } as const;
        if (locked.deactivated_at !== null) return { kind: 'deactivated' } as const;
        const temporaryPassword = await issueTemporaryPassword(client, target.id);
        await recordAudit(client, {
          action: 'password.reset',
          actorUserId: user.id,
          targetUserId: target.id,
          details: { targetRole: target.role }
        });
        return { kind: 'reset', target, temporaryPassword } as const;
      });

      if (outcome.kind === 'not_found') return notFound();
      if (outcome.kind === 'forbidden') {
        return render(reply.code(403), 'error', {
          title: t('common.forbidden.title'),
          message: t('common.forbidden.message')
        });
      }
      if (outcome.kind === 'deactivated') return renderError(reply, 409, 'deactivated');

      reply.header('Cache-Control', 'no-store');
      return render(reply, 'temporary-password', {
        title: t('accounts.reset.title'),
        heading: t('accounts.reset.heading'),
        message: t('accounts.reset.message', { username: outcome.target.username }),
        temporaryPassword: outcome.temporaryPassword
      });
    }
  );
}
