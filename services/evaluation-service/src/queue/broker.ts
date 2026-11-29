import type { Logger } from '@yoursarthi/common';
import amqp, {
  type AmqpConnectionManager,
  type Channel,
  type ChannelWrapper,
} from 'amqp-connection-manager';
import { assertTopology } from './topology.js';

export interface PublishOptions {
  messageId: string;
  headers?: Record<string, unknown>;
}

/**
 * What the rest of the service needs from the broker. Small on purpose, so tests can use an
 * in-memory fake and the outbox relay never sees amqplib types.
 */
export interface MessagePublisher {
  /** Resolves once the broker has confirmed the (persistent) message. */
  publish(
    exchange: string,
    routingKey: string,
    payload: unknown,
    options: PublishOptions,
  ): Promise<void>;
  sendToQueue(queue: string, payload: unknown, options: PublishOptions): Promise<void>;
  isConnected(): boolean;
}

export interface Broker extends MessagePublisher {
  connection: AmqpConnectionManager;
  /** Confirm channel with the topology asserted on every (re)connect. */
  channel: ChannelWrapper;
  /** Health check: rejects if the broker is not connected right now. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export interface BrokerOptions {
  url: string;
  /** Shown in the RabbitMQ management UI's connection list. */
  connectionName: string;
  retryDelayMs: number;
  logger: Logger;
  /** Extra per-connection setup, e.g. the API's progress consumer queue. */
  setup?: (channel: Channel) => Promise<void>;
  /** How long a publish may wait for a confirm (or a reconnect) before failing. */
  publishTimeoutMs?: number;
}

/**
 * A self-healing RabbitMQ connection (amqp-connection-manager): it reconnects with back-off and
 * re-runs the setup (topology, consumers) after every reconnect, so a broker restart needs no
 * process restart.
 */
export function createBroker(options: BrokerOptions): Broker {
  const { logger } = options;
  const connection = amqp.connect([options.url], {
    heartbeatIntervalInSeconds: 15,
    reconnectTimeInSeconds: 5,
    connectionOptions: { clientProperties: { connection_name: options.connectionName } },
  });

  connection.on('connect', () => {
    logger.info('connected to RabbitMQ');
  });
  connection.on('disconnect', ({ err }) => {
    logger.warn({ err }, 'disconnected from RabbitMQ; reconnecting');
  });
  connection.on('connectFailed', ({ err }) => {
    logger.warn({ err: err.message }, 'cannot connect to RabbitMQ; retrying');
  });
  connection.on('blocked', ({ reason }) => {
    logger.warn({ reason }, 'RabbitMQ blocked publishing (resource alarm)');
  });

  const channel = connection.createChannel({
    name: options.connectionName,
    confirm: true,
    json: false,
    publishTimeout: options.publishTimeoutMs ?? 10_000,
    setup: async (ch: Channel) => {
      await assertTopology(ch, { retryDelayMs: options.retryDelayMs });
      await options.setup?.(ch);
    },
  });
  channel.on('error', (err, { name }) => {
    logger.error({ err, channel: name }, 'RabbitMQ channel setup failed');
  });

  const encode = (payload: unknown) => Buffer.from(JSON.stringify(payload));
  const props = (opts: PublishOptions) => ({
    persistent: true,
    contentType: 'application/json',
    messageId: opts.messageId,
    timestamp: Math.floor(Date.now() / 1000),
    ...(opts.headers && { headers: opts.headers }),
  });

  return {
    connection,
    channel,
    async publish(exchange, routingKey, payload, opts) {
      await channel.publish(exchange, routingKey, encode(payload), props(opts));
    },
    async sendToQueue(queue, payload, opts) {
      await channel.sendToQueue(queue, encode(payload), props(opts));
    },
    isConnected: () => connection.isConnected(),
    ping() {
      return connection.isConnected()
        ? Promise.resolve()
        : Promise.reject(new Error('not connected to RabbitMQ'));
    },
    async close() {
      await channel.close();
      await connection.close();
    },
  };
}
