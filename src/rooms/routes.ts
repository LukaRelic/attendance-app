import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { recordAudit } from '../audit/audit.ts';
import { withTransaction } from '../db/pool.ts';
import { UUID_PATTERN } from '../http/ids.ts';
import { render } from '../http/render.ts';
import { t } from '../i18n/index.ts';
import {
  createResident,
  findActiveResidentById,
  InvalidUsernameError,
  listResidentsByRoom,
  moveResident,
  renameResident,
  ResidentNotFoundError,
  RoomNotFoundError,
  UsernameTakenError
} from '../residents/repository.ts';
import type { Resident } from '../residents/repository.ts';
import { isValidName, normalizeName } from '../residents/names.ts';
import {
  createRoom,
  isValidRoomName,
  listRooms,
  normalizeRoomName,
  parsePosition,
  RoomNameTakenError,
  RoomPositionTakenError,
  updateRoom
} from './repository.ts';

export interface RoomRouteOptions {
  pool: Pool;
}

interface RoomBody {
  name?: string;
  position?: string;
  _csrf?: string;
}

interface ResidentBody {
  username?: string;
  firstName?: string;
  familyName?: string;
  roomId?: string;
  _csrf?: string;
}

interface MoveBody {
  roomId?: string;
  _csrf?: string;
}

interface RenameResidentBody {
  firstName?: string;
  familyName?: string;
  _csrf?: string;
}

const createRoomSchema = {
  body: {
    type: 'object',
    required: ['name', 'position', '_csrf'],
    properties: {
      name: { type: 'string', maxLength: 200 },
      position: { type: 'string', maxLength: 10 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const createResidentSchema = {
  body: {
    type: 'object',
    required: ['username', 'firstName', 'familyName', 'roomId', '_csrf'],
    properties: {
      username: { type: 'string', maxLength: 64 },
      firstName: { type: 'string', maxLength: 200 },
      familyName: { type: 'string', maxLength: 200 },
      roomId: { type: 'string', maxLength: 64 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const moveResidentSchema = {
  body: {
    type: 'object',
    required: ['roomId', '_csrf'],
    properties: {
      roomId: { type: 'string', maxLength: 64 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

const renameResidentSchema = {
  body: {
    type: 'object',
    required: ['firstName', 'familyName', '_csrf'],
    properties: {
      firstName: { type: 'string', maxLength: 200 },
      familyName: { type: 'string', maxLength: 200 },
      _csrf: { type: 'string', maxLength: 128 }
    }
  }
} as const;

function requireUser(reply: FastifyReply) {
  const user = reply.request.user;
  if (!user) throw new Error('Access check let a request without a user through');
  return user;
}

function roomPageError(
  reply: FastifyReply,
  statusCode: number,
  title: string,
  message: string
): FastifyReply {
  return render(reply.code(statusCode), 'error', {
    title,
    message
  });
}

export function registerRoomRoutes(app: FastifyInstance, options: RoomRouteOptions): void {
  const { pool } = options;

  async function renderRooms(
    reply: FastifyReply,
    statusCode = 200,
    values: { name?: string; position?: string } = {},
    error?: string
  ): Promise<FastifyReply> {
    const [rooms, residents] = await Promise.all([
      listRooms(pool),
      listResidentsByRoom(pool)
    ]);
    const residentsByRoom = new Map<string, Resident[]>();
    for (const resident of residents) {
      const current = residentsByRoom.get(resident.roomId) ?? [];
      current.push(resident);
      residentsByRoom.set(resident.roomId, current);
    }

    return render(reply.code(statusCode), 'rooms', {
      title: t('rooms.list.title'),
      error,
      roomName: values.name ?? '',
      position: values.position ?? '',
      rooms: rooms.map((room) => ({
        ...room,
        residents: residentsByRoom.get(room.id) ?? [],
        roomOptions: rooms.map((option) => ({
          id: option.id,
          name: option.name,
          selected: option.id === room.id
        }))
      }))
    });
  }

  app.get('/rooms', { config: { access: ['administrator'] } }, async (_request, reply) =>
    renderRooms(reply));

  app.post<{ Body: RoomBody }>(
    '/rooms',
    {
      config: { access: ['administrator'] },
      schema: createRoomSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      if (request.validationError) {
        return renderRooms(reply, 400, {}, t('rooms.new.errors.invalid_input'));
      }

      const name = normalizeRoomName(request.body.name ?? '');
      const position = parsePosition(request.body.position ?? '');
      const values = { name: request.body.name ?? '', position: request.body.position ?? '' };
      if (!isValidRoomName(name) || position === null) {
        return renderRooms(reply, 400, values, t('rooms.new.errors.invalid_input'));
      }

      try {
        await withTransaction(pool, async (client) => {
          const room = await createRoom(client, { name, position });
          await recordAudit(client, {
            action: 'room.created',
            actorUserId: user.id,
            details: { roomId: room.id }
          });
        });
      } catch (error) {
        if (error instanceof RoomNameTakenError) {
          return renderRooms(reply, 400, values, t('rooms.new.errors.name_taken'));
        }
        if (error instanceof RoomPositionTakenError) {
          return renderRooms(reply, 400, values, t('rooms.new.errors.position_taken'));
        }
        throw error;
      }

      return reply.redirect('/rooms', 303);
    }
  );

  app.post<{ Params: { id: string }; Body: RoomBody }>(
    '/rooms/:id',
    {
      config: { access: ['administrator'] },
      schema: createRoomSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      if (request.validationError) {
        return renderRooms(reply, 400, {}, t('rooms.update.errors.invalid_input'));
      }

      const roomId = request.params.id;
      if (!UUID_PATTERN.test(roomId)) {
        return roomPageError(
          reply,
          404,
          t('rooms.not_found.title'),
          t('rooms.not_found.message')
        );
      }

      const name = normalizeRoomName(request.body.name ?? '');
      const position = parsePosition(request.body.position ?? '');
      const values = { name: request.body.name ?? '', position: request.body.position ?? '' };
      if (!isValidRoomName(name) || position === null) {
        return renderRooms(reply, 400, values, t('rooms.update.errors.invalid_input'));
      }

      let result: Awaited<ReturnType<typeof updateRoom>>;
      try {
        result = await withTransaction(pool, async (client) => {
          const outcome = await updateRoom(client, roomId, { name, position });
          if (outcome.kind === 'updated') {
            await recordAudit(client, {
              action: 'room.updated',
              actorUserId: user.id,
              details: { roomId }
            });
          }
          return outcome;
        });
      } catch (error) {
        if (error instanceof RoomNameTakenError) {
          return renderRooms(reply, 400, values, t('rooms.update.errors.name_taken'));
        }
        if (error instanceof RoomPositionTakenError) {
          return renderRooms(reply, 400, values, t('rooms.update.errors.position_taken'));
        }
        throw error;
      }

      if (result.kind === 'not_found') {
        return roomPageError(
          reply,
          404,
          t('rooms.not_found.title'),
          t('rooms.not_found.message')
        );
      }
      return reply.redirect('/rooms', 303);
    }
  );

  app.get('/residents/new', { config: { access: ['administrator'] } }, async (_request, reply) => {
    const rooms = await listRooms(pool);
    return render(reply, 'resident-new', {
      title: t('residents.new.title'),
      rooms: rooms.map((room) => ({ id: room.id, name: room.name, position: room.position })),
      values: {},
      error: undefined
    });
  });

  app.post<{ Body: ResidentBody }>(
    '/residents',
    {
      config: { access: ['administrator'] },
      schema: createResidentSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      const rooms = await listRooms(pool);
      if (request.validationError) {
        return render(reply.code(400), 'resident-new', {
          title: t('residents.new.title'),
          rooms: rooms.map((room) => ({ id: room.id, name: room.name, position: room.position })),
          values: {},
          error: t('residents.new.errors.invalid_input')
        });
      }

      const values = {
        username: request.body.username ?? '',
        firstName: request.body.firstName ?? '',
        familyName: request.body.familyName ?? '',
        roomId: request.body.roomId ?? ''
      };
      const renderForm = (statusCode: number, error: string) => render(reply.code(statusCode), 'resident-new', {
        title: t('residents.new.title'),
        rooms: rooms.map((room) => ({ id: room.id, name: room.name, position: room.position })),
        values,
        error
      });

      if (
        !isValidName(normalizeName(values.firstName)) ||
        !isValidName(normalizeName(values.familyName))
      ) {
        return renderForm(400, t('residents.new.errors.invalid_name'));
      }
      if (!UUID_PATTERN.test(values.roomId)) {
        return renderForm(400, t('residents.new.errors.room_not_found'));
      }

      let created: Awaited<ReturnType<typeof createResident>>;
      try {
        created = await withTransaction(pool, async (client) => {
          const result = await createResident(client, {
            username: values.username,
            firstName: normalizeName(values.firstName),
            familyName: normalizeName(values.familyName),
            roomId: values.roomId
          });
          await recordAudit(client, {
            action: 'account.created',
            actorUserId: user.id,
            targetUserId: result.resident.userId,
            details: { role: 'resident' }
          });
          await recordAudit(client, {
            action: 'resident.created',
            actorUserId: user.id,
            targetUserId: result.resident.userId,
            details: { residentId: result.resident.id, roomId: result.resident.roomId }
          });
          return result;
        });
      } catch (error) {
        if (error instanceof InvalidUsernameError) {
          return renderForm(400, t('residents.new.errors.invalid_username'));
        }
        if (error instanceof UsernameTakenError) {
          return renderForm(400, t('residents.new.errors.username_taken'));
        }
        if (error instanceof RoomNotFoundError) {
          return renderForm(400, t('residents.new.errors.room_not_found'));
        }
        throw error;
      }

      reply.header('Cache-Control', 'no-store');
      return render(reply, 'temporary-password', {
        title: t('residents.created.title'),
        heading: t('residents.created.heading'),
        message: t('residents.created.message', { username: created.resident.username }),
        temporaryPassword: created.temporaryPassword
      });
    }
  );

  app.post<{ Params: { id: string }; Body: MoveBody }>(
    '/residents/:id/room',
    {
      config: { access: ['administrator'] },
      schema: moveResidentSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      if (request.validationError) {
        return roomPageError(
          reply,
          400,
          t('common.bad_request.title'),
          t('residents.move.errors.invalid_room')
        );
      }
      const residentId = request.params.id;
      const roomId = request.body.roomId ?? '';
      if (!UUID_PATTERN.test(residentId)) {
        return roomPageError(
          reply,
          404,
          t('residents.not_found.title'),
          t('residents.not_found.message')
        );
      }
      if (!UUID_PATTERN.test(roomId)) {
        return roomPageError(
          reply,
          400,
          t('common.bad_request.title'),
          t('residents.move.errors.invalid_room')
        );
      }

      try {
        await withTransaction(pool, async (client) => {
          const resident = await findActiveResidentById(client, residentId);
          if (!resident) throw new ResidentNotFoundError();
          const outcome = await moveResident(client, residentId, roomId);
          if (outcome !== 'unchanged') {
            await recordAudit(client, {
              action: 'resident.moved',
              actorUserId: user.id,
              targetUserId: resident.userId,
              details: {
                residentId,
                fromRoomId: outcome.fromRoomId,
                toRoomId: outcome.toRoomId
              }
            });
          }
        });
      } catch (error) {
        if (error instanceof ResidentNotFoundError) {
          return roomPageError(
            reply,
            404,
            t('residents.not_found.title'),
            t('residents.not_found.message')
          );
        }
        if (error instanceof RoomNotFoundError) {
          return roomPageError(
            reply,
            400,
            t('common.bad_request.title'),
            t('residents.move.errors.room_not_found')
          );
        }
        throw error;
      }

      return reply.redirect('/rooms', 303);
    }
  );

  app.post<{ Params: { id: string }; Body: RenameResidentBody }>(
    '/residents/:id/name',
    {
      config: { access: ['administrator'] },
      schema: renameResidentSchema,
      attachValidation: true
    },
    async (request, reply) => {
      const user = requireUser(reply);
      if (request.validationError) {
        return renderRooms(reply, 400, {}, t('residents.rename.errors.invalid_input'));
      }

      const residentId = request.params.id;
      if (!UUID_PATTERN.test(residentId)) {
        return roomPageError(
          reply,
          404,
          t('residents.not_found.title'),
          t('residents.not_found.message')
        );
      }

      const firstName = normalizeName(request.body.firstName ?? '');
      const familyName = normalizeName(request.body.familyName ?? '');
      if (!isValidName(firstName) || !isValidName(familyName)) {
        return renderRooms(reply, 400, {}, t('residents.rename.errors.invalid_name'));
      }

      const result = await withTransaction(pool, async (client) => {
        const outcome = await renameResident(client, residentId, { firstName, familyName });
        if (outcome.kind === 'renamed') {
          await recordAudit(client, {
            action: 'resident.renamed',
            actorUserId: user.id,
            targetUserId: outcome.userId,
            details: { residentId }
          });
        }
        return outcome;
      });

      if (result.kind === 'not_found') {
        return roomPageError(
          reply,
          404,
          t('residents.not_found.title'),
          t('residents.not_found.message')
        );
      }
      return reply.redirect('/rooms', 303);
    }
  );
}
