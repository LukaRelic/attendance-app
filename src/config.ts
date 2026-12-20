export type Environment = 'development' | 'test' | 'production';

export interface Config {
  databaseUrl: string;
  port: number;
  host: string;
  nodeEnv: Environment;
  publicOrigin: string;
  cookieSecure: boolean;
  /** How many proxies in front of the app add to X-Forwarded-For, or false. */
  trustProxy: number | false;
}

function readBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const value = env[name];
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be true or false`);
}

/** A plain "true" would believe any address that a visitor puts into the header. */
function readProxyCount(env: NodeJS.ProcessEnv): number | false {
  const value = env.TRUST_PROXY ?? 'false';
  if (value === 'false') return false;
  if (/^[1-5]$/.test(value)) return Number(value);
  throw new Error('TRUST_PROXY must be false or the number of proxies, from 1 to 5');
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  try {
    const parsedUrl = new URL(databaseUrl);
    if (parsedUrl.protocol !== 'postgres:' && parsedUrl.protocol !== 'postgresql:') {
      throw new Error();
    }
  } catch {
    throw new Error('DATABASE_URL must be a PostgreSQL connection URL');
  }

  const nodeEnv = env.NODE_ENV ?? 'production';
  if (nodeEnv !== 'development' && nodeEnv !== 'test' && nodeEnv !== 'production') {
    throw new Error('NODE_ENV must be development, test or production');
  }

  const portValue = env.PORT ?? '3000';
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer from 1 to 65535');
  }

  const publicOrigin = env.PUBLIC_ORIGIN
    ?? (nodeEnv === 'production' ? undefined : 'http://localhost:3000');
  if (!publicOrigin) throw new Error('PUBLIC_ORIGIN is required in production');
  try {
    const parsedOrigin = new URL(publicOrigin);
    if (parsedOrigin.origin !== publicOrigin) throw new Error();
  } catch {
    throw new Error('PUBLIC_ORIGIN must be an origin URL');
  }

  return {
    databaseUrl,
    port,
    host: env.HOST ?? '127.0.0.1',
    nodeEnv,
    publicOrigin,
    cookieSecure: readBoolean(env, 'COOKIE_SECURE', nodeEnv === 'production'),
    trustProxy: readProxyCount(env)
  };
}
