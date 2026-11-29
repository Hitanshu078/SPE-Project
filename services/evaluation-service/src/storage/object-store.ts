import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import type { AppConfig } from '../config/env.js';

export class ObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`object ${key} does not exist`);
    this.name = 'ObjectNotFoundError';
  }
}

export interface StoredObject {
  body: Readable;
  contentType: string | undefined;
  contentLength: number | undefined;
}

/**
 * Answer-sheet storage. The code speaks only the S3 API, so the backend (MinIO, SeaweedFS,
 * Garage, AWS S3) is a configuration choice. Files never travel on the message queue.
 */
export interface ObjectStore {
  put(
    key: string,
    body: Buffer | Readable,
    contentType: string,
    contentLength: number,
  ): Promise<void>;
  /** Whole object in memory: the worker needs the bytes to send them to the model. */
  getBuffer(key: string): Promise<Buffer>;
  getStream(key: string): Promise<StoredObject>;
  delete(key: string): Promise<void>;
  /** Creates the bucket if it does not exist (local/dev convenience; idempotent). */
  ensureBucket(): Promise<void>;
  /** Health check. */
  ping(): Promise<void>;
}

/** Key layout: batches/<batchId>/<sheetId>.<ext>. Ids are server-generated UUIDs, never user input. */
export function sheetObjectKey(batchId: string, sheetId: string, extension: string): string {
  return `batches/${batchId}/${sheetId}.${extension}`;
}

export function createS3ObjectStore(config: AppConfig['s3']): ObjectStore {
  const client = new S3Client({
    region: config.region,
    ...(config.endpoint && { endpoint: config.endpoint }),
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  const Bucket = config.bucket;

  const isNotFound = (error: unknown) =>
    error instanceof NoSuchKey ||
    (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404);

  async function getStream(key: string): Promise<StoredObject> {
    try {
      const out = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      if (!out.Body) throw new ObjectNotFoundError(key);
      return {
        body: out.Body as Readable,
        contentType: out.ContentType,
        contentLength: out.ContentLength,
      };
    } catch (error) {
      if (isNotFound(error)) throw new ObjectNotFoundError(key);
      throw error;
    }
  }

  return {
    async put(key, body, contentType, contentLength) {
      await client.send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ContentLength: contentLength,
        }),
      );
    },
    async getBuffer(key) {
      const { body } = await getStream(key);
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    },
    getStream,
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch (error) {
        if (!isNotFound(error)) throw error;
        await client.send(new CreateBucketCommand({ Bucket }));
      }
    },
    async ping() {
      await client.send(new HeadBucketCommand({ Bucket }));
    },
  };
}
