import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { createPool, withTransaction } from '../../src/db/pool.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import type { DatabaseRoleNames } from '../../src/db/rights.ts';
import { ensureDatabaseRoles } from '../../src/db/roles.ts';
import { createTestDatabase, requireSuperuserUrl } from '../helpers/db.ts';

interface RoleRow {
  rolname: string;
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  rolcanlogin: boolean;
  has_password: boolean;
}

function generatedNames(): DatabaseRoleNames {
  const suffix = randomBytes(6).toString('hex');
  return {
    owner: `t_owner_${suffix}`,
    app: `t_app_${suffix}`,
    retention: `t_retention_${suffix}`,
    purger: `t_purger_${suffix}`
  };
}

async function readRoles(pool: Pool, names: DatabaseRoleNames): Promise<Map<string, RoleRow>> {
  // pg_authid shows whether a password is set. Only a superuser can read it.
  const result = await pool.query<RoleRow>(
    `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls,
            rolcanlogin, rolpassword IS NOT NULL AS has_password
     FROM pg_authid WHERE rolname = ANY($1::text[])`,
    [Object.values(names)]
  );
  return new Map(result.rows.map((row) => [row.rolname, row]));
}

async function dropRoles(pool: Pool, names: DatabaseRoleNames): Promise<void> {
  for (const name of [names.owner, names.app, names.retention, names.purger]) {
    await pool.query(`DROP ROLE IF EXISTS "${name}"`);
  }
}

void test('ensureDatabaseRoles creates four restricted roles once, with one password per login role', async (context) => {
  const pool = createPool(requireSuperuserUrl());
  const names = generatedNames();
  context.after(async () => {
    try {
      await dropRoles(pool, names);
      assert.equal((await readRoles(pool, names)).size, 0, 'generated roles are dropped');
    } finally {
      await pool.end();
    }
  });

  const first = await withTransaction(pool, (client) =>
    ensureDatabaseRoles(client, { passwords: true, names }));
  assert.deepEqual(first.created, [names.owner, names.app, names.retention, names.purger]);
  assert.deepEqual(Object.keys(first.passwords).sort(), [names.app, names.owner, names.retention].sort());
  const passwords = Object.values(first.passwords);
  assert.equal(new Set(passwords).size, 3);
  for (const password of passwords) assert.match(password, /^[A-Za-z0-9_-]{32}$/);

  const roles = await readRoles(pool, names);
  assert.equal(roles.size, 4);
  for (const role of roles.values()) {
    assert.equal(role.rolsuper, false, role.rolname);
    assert.equal(role.rolcreaterole, false, role.rolname);
    assert.equal(role.rolcreatedb, false, role.rolname);
    assert.equal(role.rolreplication, false, role.rolname);
    assert.equal(role.rolbypassrls, false, role.rolname);
  }
  assert.equal(roles.get(names.purger)?.rolcanlogin, false);
  assert.equal(roles.get(names.purger)?.has_password, false);
  for (const name of [names.owner, names.app, names.retention]) {
    assert.equal(roles.get(name)?.rolcanlogin, true, name);
    assert.equal(roles.get(name)?.has_password, true, name);
  }
  const membership = await pool.query<{ member: boolean }>(
    `SELECT pg_has_role($1, $2, 'MEMBER') AS member`,
    [names.owner, names.purger]
  );
  assert.equal(membership.rows[0]?.member, true);

  const second = await withTransaction(pool, (client) =>
    ensureDatabaseRoles(client, { passwords: true, names }));
  assert.deepEqual(second, { created: [], passwords: {} });
  assert.deepEqual(await readRoles(pool, names), roles);
});

void test('ensureDatabaseRoles without passwords creates roles that cannot log in', async (context) => {
  const pool = createPool(requireSuperuserUrl());
  const names = generatedNames();
  context.after(async () => {
    try {
      await dropRoles(pool, names);
    } finally {
      await pool.end();
    }
  });

  const result = await withTransaction(pool, (client) =>
    ensureDatabaseRoles(client, { passwords: false, names }));
  assert.equal(result.created.length, 4);
  assert.deepEqual(result.passwords, {});
  for (const role of (await readRoles(pool, names)).values()) {
    assert.equal(role.rolcanlogin, false, role.rolname);
    assert.equal(role.has_password, false, role.rolname);
  }
});

void test('ensureDatabaseRoles refuses to run outside a transaction', async (context) => {
  const pool = createPool(requireSuperuserUrl());
  const names = generatedNames();
  context.after(async () => {
    try {
      await dropRoles(pool, names);
    } finally {
      await pool.end();
    }
  });
  const client = await pool.connect();
  try {
    await assert.rejects(ensureDatabaseRoles(client, { passwords: false, names }));
  } finally {
    client.release();
  }
  assert.equal((await readRoles(pool, names)).size, 0);
});

void test('two sessions creating the same roles at the same moment both succeed', async (context) => {
  const pool = createPool(requireSuperuserUrl());
  const names = generatedNames();
  context.after(async () => {
    try {
      await dropRoles(pool, names);
    } finally {
      await pool.end();
    }
  });

  const results = await Promise.all([1, 2].map(() => withTransaction(pool, (client) =>
    ensureDatabaseRoles(client, { passwords: false, names }))));
  const created = results.map((result) => result.created.length).sort();
  assert.deepEqual(created, [0, 4]);
  assert.equal((await readRoles(pool, names)).size, 4);
});

void test('two test databases created at the same moment both work', async (context) => {
  const databases = await Promise.all([createTestDatabase(), createTestDatabase()]);
  context.after(async () => { await Promise.all(databases.map((database) => database.close())); });
  for (const database of databases) {
    const result = await database.pool.query<{ users: number }>('SELECT count(*)::int AS users FROM users');
    assert.equal(result.rows[0]?.users, 0);
  }
});

void test('the test pools run as the application and retention roles', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const app = await database.pool.query<{ current_user: string; session_user: string }>(
    'SELECT current_user AS current_user, session_user AS session_user'
  );
  assert.equal(app.rows[0]?.current_user, DATABASE_ROLES.app);
  // Production logs in as attendance_app. Here a superuser session switches to it,
  // which this assertion keeps visible.
  assert.notEqual(app.rows[0]?.session_user, DATABASE_ROLES.app);

  const retention = await database.retentionPool.query<{ name: string }>('SELECT current_user AS name');
  assert.equal(retention.rows[0]?.name, DATABASE_ROLES.retention);

  const schemaOwner = await database.superPool.query<{ owner: string }>(
    'SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname = $1',
    [database.schema]
  );
  assert.equal(schemaOwner.rows[0]?.owner, DATABASE_ROLES.owner);
});
