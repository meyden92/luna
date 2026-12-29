import { afterAll, describe, expect, test } from 'bun:test';
import { S3Client } from '@aws-sdk/client-s3';
import { setObjectAcl } from './S3Helper';

/** Answers `PutObjectAcl` as Cloudflare R2 does. */
const withoutAcls = Bun.serve({
  port: 0,
  fetch: () =>
    new Response('<?xml version="1.0"?><Error><Code>NotImplemented</Code><Message>PutObjectAcl not implemented</Message></Error>', {
      status: 501,
      headers: { 'Content-Type': 'application/xml' },
    }),
});
afterAll(() => withoutAcls.stop(true));

const client = new S3Client({
  region: 'auto',
  endpoint: withoutAcls.url.href,
  forcePathStyle: true,
  maxAttempts: 1,
  credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
});
const object = { Bucket: 'bucket', Key: 'user/file.png' };

describe('an object on storage without ACLs', () => {
  test('can be made public', async () => {
    await setObjectAcl(object, false, client);
  });

  test('cannot be made private, and the error names the private bucket', async () => {
    await expect(setObjectAcl(object, true, client)).rejects.toThrow('private bucket');
  });
});
