import { Readable } from 'node:stream';
import { ObjectNotFoundError, type ObjectStore } from './object-store.js';

/** In-memory ObjectStore for tests. Not used by the running service. */
export function createMemoryObjectStore(): ObjectStore & {
  objects: Map<string, { data: Buffer; contentType: string }>;
} {
  const objects = new Map<string, { data: Buffer; contentType: string }>();

  const read = async (body: Buffer | Readable): Promise<Buffer> => {
    if (Buffer.isBuffer(body)) return body;
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  };

  return {
    objects,
    async put(key, body, contentType) {
      objects.set(key, { data: await read(body), contentType });
    },
    getBuffer(key) {
      const object = objects.get(key);
      return object ? Promise.resolve(object.data) : Promise.reject(new ObjectNotFoundError(key));
    },
    getStream(key) {
      const object = objects.get(key);
      if (!object) return Promise.reject(new ObjectNotFoundError(key));
      return Promise.resolve({
        body: Readable.from(object.data),
        contentType: object.contentType,
        contentLength: object.data.length,
      });
    },
    delete(key) {
      objects.delete(key);
      return Promise.resolve();
    },
    ensureBucket: () => Promise.resolve(),
    ping: () => Promise.resolve(),
  };
}
