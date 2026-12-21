import type { FastifyInstance } from 'fastify';
import { buildApp } from './http/app.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db/pool.ts';
import { checkAppPrivileges } from './db/startup-check.ts';
import type { PrivilegeProblem } from './db/startup-check.ts';

const config = loadConfig(process.env);
let app: FastifyInstance | undefined;
// Without the error, which can hold connection details.
const pool = createPool(config.databaseUrl, () => {
  if (app) app.log.error('An idle database connection was lost');
  else process.stderr.write('An idle database connection was lost\n');
});

function describeProblem(problem: PrivilegeProblem): string {
  return problem.kind === 'owns_tables'
    ? 'Refusing to start: the database user owns tables. Use attendance_app for DATABASE_URL.'
    : `Refusing to start: the database user may delete from ${problem.table}. Use attendance_app for DATABASE_URL.`;
}

/** In production, the app must not run with the owner's or a deleting user's rights. */
async function privilegesAreSafe(): Promise<boolean> {
  if (config.nodeEnv !== 'production') return true;
  let problems: PrivilegeProblem[];
  try {
    problems = await checkAppPrivileges(pool);
  } catch {
    process.stderr.write('Database privilege check failed\n');
    return false;
  }
  for (const problem of problems) process.stderr.write(`${describeProblem(problem)}\n`);
  return problems.length === 0;
}

if (await privilegesAreSafe()) {
  const server = await buildApp({ config, pool });
  app = server;
  server.addHook('onClose', async () => {
    await pool.end();
  });

  try {
    await server.listen({ host: config.host, port: config.port });
  } catch {
    server.log.error('Server failed to start');
    await server.close();
    process.exitCode = 1;
  }
} else {
  await pool.end();
  process.exitCode = 1;
}
