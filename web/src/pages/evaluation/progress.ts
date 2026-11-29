import type { EvaluationProgressEvent } from '@yoursarthi/contracts';
import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';

/** A live subscription to one batch's progress events. */
export interface ProgressConnection {
  close(): void;
}

export type ProgressConnector = (options: {
  batchId: string;
  /** Called on every (re)connect, so a refreshed access token is always used. */
  getToken: () => string | null;
  onEvent: (event: EvaluationProgressEvent) => void;
  onStatus: (connected: boolean) => void;
}) => ProgressConnection;

/**
 * Default connector: Socket.io at /socket.io (same origin; the dev proxy and the ingress route
 * it to the Evaluation Service). Subscribes again after every reconnect.
 */
export const socketIoConnector: ProgressConnector = ({ batchId, getToken, onEvent, onStatus }) => {
  const socket = io({
    path: '/socket.io',
    auth: (cb) => {
      cb({ token: getToken() });
    },
  });
  socket.on('connect', () => {
    socket.emit('subscribe', { batchId }, (reply: { ok: boolean } | undefined) => {
      onStatus(reply?.ok === true);
    });
  });
  socket.on('disconnect', () => {
    onStatus(false);
  });
  socket.on('connect_error', () => {
    onStatus(false);
  });
  socket.on('sheet:progress', onEvent);
  return {
    close: () => {
      socket.disconnect();
    },
  };
};

let connector: ProgressConnector = socketIoConnector;

/** Tests replace the transport; the app never calls this. */
export function setProgressConnector(next: ProgressConnector): void {
  connector = next;
}

/**
 * Subscribes to live progress for a batch while the page is open. Returns whether the live
 * connection is up, so the page can fall back to polling when it is not.
 */
export function useBatchProgress(
  batchId: string,
  getToken: () => string | null,
  onEvent: (event: EvaluationProgressEvent) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  // Keep the latest callbacks without re-subscribing on every render.
  const handlers = useRef({ getToken, onEvent });
  useEffect(() => {
    handlers.current = { getToken, onEvent };
  });

  useEffect(() => {
    const connection = connector({
      batchId,
      getToken: () => handlers.current.getToken(),
      onEvent: (event) => {
        if (event.batchId === batchId) handlers.current.onEvent(event);
      },
      onStatus: setConnected,
    });
    return () => {
      connection.close();
      setConnected(false);
    };
  }, [batchId]);

  return connected;
}
