import type { Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { AccessTokenVerifier, Logger } from '@yoursarthi/common';
import { Role, type AccessTokenClaims, type EvaluationProgressEvent } from '@yoursarthi/contracts';
import type { Channel } from 'amqp-connection-manager';
import type { ConsumeMessage } from 'amqplib';
import { Server } from 'socket.io';
import { Topology } from '../queue/topology.js';

export const PROGRESS_EVENT = 'sheet:progress';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Live batch progress for browsers (Socket.io at /socket.io).
 *
 * Workers publish to the `eval.progress` fanout exchange; every API replica consumes it through
 * its own exclusive, auto-deleted queue and pushes to the sockets connected to it, so no Redis
 * adapter is needed. Delivery is best effort: clients re-fetch state on (re)connect.
 *
 * Protocol: connect with `auth: { token: <access token> }`, then
 * `emit('subscribe', { batchId }, ack)`; events arrive as `sheet:progress`.
 */
export function createProgressHub(options: {
  verifier: AccessTokenVerifier;
  canAccessBatch: (user: { id: string; role: Role }, batchId: string) => Promise<boolean>;
  corsOrigins: string[];
  logger: Logger;
}) {
  const { logger } = options;
  let io: Server | undefined;
  /** Unique per process, so each replica gets every progress message. */
  const queueName = `eval.progress.${hostname()}.${randomUUID().slice(0, 8)}`;

  function broadcast(event: EvaluationProgressEvent): void {
    io?.to(`batch:${event.batchId}`).emit(PROGRESS_EVENT, event);
  }

  return {
    queueName,
    broadcast,

    attach(server: HttpServer): Server {
      io = new Server(server, {
        path: '/socket.io',
        cors: { origin: options.corsOrigins },
        serveClient: false,
      });

      io.use((socket, next) => {
        const token: unknown = (socket.handshake.auth as { token?: unknown }).token;
        if (typeof token !== 'string') {
          next(new Error('UNAUTHENTICATED'));
          return;
        }
        options.verifier.verify(token).then(
          (claims: AccessTokenClaims) => {
            (socket.data as { user?: { id: string; role: Role } }).user = {
              id: claims.sub,
              role: claims.role,
            };
            next();
          },
          () => {
            next(new Error('INVALID_TOKEN'));
          },
        );
      });

      io.on('connection', (socket) => {
        const user = (socket.data as { user: { id: string; role: Role } }).user;
        socket.on(
          'subscribe',
          (payload: unknown, ack?: (reply: { ok: boolean; error?: string }) => void) => {
            const batchId = (payload as { batchId?: unknown } | null)?.batchId;
            const reply = typeof ack === 'function' ? ack : () => undefined;
            if (typeof batchId !== 'string' || !UUID.test(batchId) || user.role === Role.STUDENT) {
              reply({ ok: false, error: 'NOT_FOUND' });
              return;
            }
            options.canAccessBatch(user, batchId).then(
              (allowed) => {
                if (!allowed) {
                  reply({ ok: false, error: 'NOT_FOUND' });
                  return;
                }
                void socket.join(`batch:${batchId}`);
                reply({ ok: true });
              },
              (error: unknown) => {
                logger.warn({ err: error }, 'subscribe check failed');
                reply({ ok: false, error: 'INTERNAL_ERROR' });
              },
            );
          },
        );
        socket.on('unsubscribe', (payload: unknown) => {
          const batchId = (payload as { batchId?: unknown } | null)?.batchId;
          if (typeof batchId === 'string') void socket.leave(`batch:${batchId}`);
        });
      });
      return io;
    },

    /** Broker channel setup (re-run after reconnects): this replica's progress queue + consumer. */
    async setupConsumer(channel: Channel): Promise<void> {
      await channel.assertQueue(queueName, { exclusive: true, autoDelete: true, durable: false });
      await channel.bindQueue(queueName, Topology.progressExchange, '');
      await channel.consume(
        queueName,
        (message: ConsumeMessage | null) => {
          if (!message) return;
          try {
            broadcast(JSON.parse(message.content.toString('utf8')) as EvaluationProgressEvent);
          } catch (error) {
            logger.debug({ err: error }, 'ignoring malformed progress message');
          }
        },
        { noAck: true },
      );
    },

    close(): Promise<void> {
      return new Promise((resolve) => {
        if (!io) {
          resolve();
          return;
        }
        void io.close(() => {
          resolve();
        });
      });
    },
  };
}

export type ProgressHub = ReturnType<typeof createProgressHub>;
