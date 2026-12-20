import type { FastifyInstance, FastifyRequest } from 'fastify';

export type Role = 'administrator' | 'educator' | 'resident';
export type AccessRule = 'public' | readonly Role[];

const roles: readonly Role[] = ['administrator', 'educator', 'resident'];

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: AccessRule;
  }
}

export function isValidAccessRule(value: unknown): value is AccessRule {
  if (value === 'public') return true;
  return Array.isArray(value)
    && value.length > 0
    && value.every((role) => roles.includes(role as Role));
}

export function installAccessControl(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    if (!isValidAccessRule(route.config?.access)) {
      throw new Error(`Route ${String(route.method)} ${route.url} must declare a valid config.access`);
    }
  });

  app.addHook('preHandler', async (request: FastifyRequest, reply) => {
    const access = request.routeOptions.config.access;
    if (access === 'public') return;
    return reply.code(401).send();
  });
}
