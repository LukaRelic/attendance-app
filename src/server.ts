import { buildApp } from './http/app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig(process.env);
const app = await buildApp({ config });

try {
  await app.listen({ host: config.host, port: config.port });
} catch {
  app.log.error('Server failed to start');
  await app.close();
  process.exitCode = 1;
}
