import { buildApp } from './http/app.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db/pool.ts';

const config = loadConfig(process.env);
// Without the error, which can hold connection details.
const pool = createPool(config.databaseUrl, () => app.log.error('An idle database connection was lost'));
const app = await buildApp({ config, pool });
app.addHook('onClose', async () => {
  await pool.end();
});

try {
  await app.listen({ host: config.host, port: config.port });
} catch {
  app.log.error('Server failed to start');
  await app.close();
  process.exitCode = 1;
}
