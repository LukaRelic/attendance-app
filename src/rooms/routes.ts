import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';

export interface RoomRouteOptions {
  pool: Pool;
}

export function registerRoomRoutes(_app: FastifyInstance, _options: RoomRouteOptions): void {
  void _app;
  void _options;
}
