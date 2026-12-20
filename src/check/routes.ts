import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';

export interface CheckRouteOptions {
  pool: Pool;
  now: () => Date;
}

export function registerCheckRoutes(_app: FastifyInstance, _options: CheckRouteOptions): void {
  void _app;
  void _options;
}
