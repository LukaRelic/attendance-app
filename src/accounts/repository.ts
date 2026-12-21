import type { Queryable } from '../db/pool.ts';
import {
  TEMP_PASSWORD_TTL_MS,
  generateTemporaryPassword,
  hashPassword
} from '../auth/passwords.ts';
import { isValidUsername, normalizeUsername } from './username.ts';

export type Role = 'administrator' | 'educator' | 'resident';

export const ROLES: readonly Role[] = Object.freeze([
  'administrator',
  'educator',
  'resident'
]);

export interface Account {
  id: string;
  username: string;
  role: Role;
  passwordHash: string;
  mustChangePassword: boolean;
  tempPasswordExpiresAt: Date | null;
  tempPasswordUsedAt: Date | null;
  /** When the account was deactivated; null while it is active. */
  deactivatedAt: Date | null;
  /** When the account was erased (design section 9); null otherwise. */
  erasedAt: Date | null;
}

interface AccountRow {
  id: string;
  username: string;
  role: Role;
  password_hash: string;
  must_change_password: boolean;
  temp_password_expires_at: Date | null;
  temp_password_used_at: Date | null;
  deactivated_at: Date | null;
  erased_at: Date | null;
}

export class InvalidUsernameError extends Error {
  constructor() {
    super('Invalid username');
    this.name = 'InvalidUsernameError';
  }
}

export class UsernameTakenError extends Error {
  constructor() {
    super('Username is already taken');
    this.name = 'UsernameTakenError';
  }
}

export class AccountNotFoundError extends Error {
  constructor() {
    super('Account not found');
    this.name = 'AccountNotFoundError';
  }
}

function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    passwordHash: row.password_hash,
    mustChangePassword: row.must_change_password,
    tempPasswordExpiresAt: row.temp_password_expires_at,
    tempPasswordUsedAt: row.temp_password_used_at,
    deactivatedAt: row.deactivated_at,
    erasedAt: row.erased_at
  };
}

function isUsernameConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'users_username_key'
  );
}

export async function createAccount(
  db: Queryable,
  input: { username: string; role: Role }
): Promise<{ account: Account; temporaryPassword: string }> {
  const username = normalizeUsername(input.username);
  if (!isValidUsername(username)) throw new InvalidUsernameError();
  if (!ROLES.includes(input.role)) throw new TypeError('Invalid account role');

  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  try {
    const result = await db.query<AccountRow>(
      `INSERT INTO users
        (username, role, password_hash, must_change_password, temp_password_expires_at)
       VALUES ($1, $2, $3, true, now() + ($4 * interval '1 millisecond'))
       RETURNING id, username, role, password_hash, must_change_password,
         temp_password_expires_at, temp_password_used_at, deactivated_at, erased_at`,
      [username, input.role, passwordHash, TEMP_PASSWORD_TTL_MS]
    );
    const row = result.rows[0];
    if (!row) throw new Error('Account insert returned no row');
    return { account: toAccount(row), temporaryPassword };
  } catch (error) {
    if (isUsernameConflict(error)) throw new UsernameTakenError();
    throw error;
  }
}

export async function findAccountById(db: Queryable, id: string): Promise<Account | null> {
  const result = await db.query<AccountRow>(
    `SELECT id, username, role, password_hash, must_change_password,
       temp_password_expires_at, temp_password_used_at, deactivated_at, erased_at
     FROM users WHERE id = $1`,
    [id]
  );
  const row = result.rows[0];
  return row ? toAccount(row) : null;
}

export async function findAccountByUsername(
  db: Queryable,
  username: string
): Promise<Account | null> {
  const result = await db.query<AccountRow>(
    `SELECT id, username, role, password_hash, must_change_password,
       temp_password_expires_at, temp_password_used_at, deactivated_at, erased_at
     FROM users WHERE username = $1`,
    [normalizeUsername(username)]
  );
  const row = result.rows[0];
  return row ? toAccount(row) : null;
}

export async function listAccounts(
  db: Queryable,
  roles: readonly Role[]
): Promise<Pick<Account, 'id' | 'username' | 'role' | 'deactivatedAt' | 'erasedAt'>[]> {
  const result = await db.query<Pick<Account, 'id' | 'username' | 'role' | 'deactivatedAt' | 'erasedAt'>>(
    `SELECT id, username, role, deactivated_at AS "deactivatedAt", erased_at AS "erasedAt" FROM users
     WHERE role = ANY($1::text[]) ORDER BY username`,
    [roles]
  );
  return result.rows;
}

export async function issueTemporaryPassword(db: Queryable, userId: string): Promise<string> {
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const result = await db.query(
    `UPDATE users
     SET password_hash = $2, must_change_password = true,
       temp_password_expires_at = now() + ($3 * interval '1 millisecond'),
       temp_password_used_at = NULL, updated_at = now()
     WHERE id = $1
     RETURNING id`,
    [userId, passwordHash, TEMP_PASSWORD_TTL_MS]
  );
  if (result.rowCount !== 1) throw new AccountNotFoundError();

  await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  return temporaryPassword;
}

export async function anyAdministratorExists(db: Queryable): Promise<boolean> {
  const result = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM users WHERE role = 'administrator'
     ) AS exists`
  );
  return result.rows[0]?.exists ?? false;
}
