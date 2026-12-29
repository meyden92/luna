import { GetObjectCommand, PutObjectAclCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { UserFacingError } from './user-facing-error';
import { getConfig, vaultVersion } from './vault/vault';

export class StorageNotConfiguredError extends UserFacingError {
  override status = 503;

  constructor(message = 'Storage is not configured yet. An admin sets it up under Settings → Vault.') {
    super(message, 'StorageNotConfiguredError');
  }
}

interface Storage {
  client: S3Client;
  /** The bucket CDN_URL serves. */
  bucket: string;
  /** Undefined until an admin sets one that differs from `bucket`. */
  privateBucket: string | undefined;
}

let cached: (Storage & { version: number }) | undefined;

/** The S3 client and buckets for the current Vault values; fetch it per operation, never keep it. */
export function getS3(): Storage {
  const version = vaultVersion();
  if (cached?.version === version) return cached;
  const region = getConfig('AWS_REGION');
  const endpoint = getConfig('AWS_ENDPOINT');
  const accessKeyId = getConfig('AWS_ACCESS_KEY_ID');
  const secretAccessKey = getConfig('AWS_SECRET_ACCESS_KEY');
  const bucket = getConfig('AWS_BUCKET_NAME');
  if (!region || !endpoint || !accessKeyId || !secretAccessKey || !bucket) throw new StorageNotConfiguredError();
  const client = new S3Client({ region, endpoint, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } });
  const privateBucket = getConfig('AWS_PRIVATE_BUCKET_NAME');
  cached = { version, client, bucket, privateBucket: privateBucket === bucket ? undefined : privateBucket };
  return cached;
}

/** An object's address, spread into any S3 command. */
export interface ObjectLocation {
  Bucket: string;
  Key: string;
}

export function bucketName(inPrivateBucket: boolean): string {
  const { bucket, privateBucket } = getS3();
  if (!inPrivateBucket) return bucket;
  if (!privateBucket) throw new StorageNotConfiguredError('This file is in the private bucket, which is no longer set in the Vault.');
  return privateBucket;
}

/**
 * Where a new object goes and the ACL it gets. Without a private bucket, private
 * objects rely on the ACL alone, which some providers ignore or lack.
 */
export function objectPlacement(isPrivate: boolean): { inPrivateBucket: boolean; Bucket: string; ACL: 'public-read' | 'private' } {
  const inPrivateBucket = isPrivate && getS3().privateBucket !== undefined;
  return { inPrivateBucket, Bucket: bucketName(inPrivateBucket), ACL: isPrivate ? 'private' : 'public-read' };
}

// File.url is stored URI-encoded, but the S3 object key uses the raw filename.
// Use this for any S3 key built from File.url.
export function fileS3Key(ownerId: string, url: string): string {
  return `${ownerId}/${decodeURIComponent(url)}`;
}

/** An object kept outside the Files area, such as a Studio Output: always in the main bucket. */
export function mainBucketObject(key: string): ObjectLocation {
  return { Bucket: bucketName(false), Key: key };
}

/** Changes who may read an object that stays in its bucket. Throws when the provider cannot keep it private. */
export async function setObjectAcl(object: ObjectLocation, isPrivate: boolean, client = getS3().client): Promise<void> {
  try {
    await client.send(new PutObjectAclCommand({ ...object, ACL: isPrivate ? 'private' : 'public-read' }));
  } catch (error) {
    // Cloudflare R2 has no ACLs: every object is as public as its bucket.
    if (!(error instanceof Error && error.name === 'NotImplemented')) throw error;
    if (isPrivate) {
      throw new UserFacingError(
        'This storage cannot take single files offline. An admin has to set a private bucket under Settings → Vault.',
      );
    }
  }
}

/** The original of a file. */
export function fileLocation(file: { ownerId: string; url: string; inPrivateBucket: boolean }): ObjectLocation {
  return { Bucket: bucketName(file.inPrivateBucket), Key: fileS3Key(file.ownerId, file.url) };
}

export async function getPrivateSignedUrl(object: ObjectLocation, expiresInSeconds = 900): Promise<string> {
  return getSignedUrl(getS3().client, new GetObjectCommand({ ...object }), { expiresIn: expiresInSeconds });
}

function attachmentContentDisposition(filename: string): string {
  const clean = filename.trim().replace(/[\r\n"\\/:*?<>|]+/g, '_') || 'download';
  const fallback = clean.replace(/[^\x20-\x7e]+/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

export async function getDownloadSignedUrl(object: ObjectLocation, filename: string, expiresInSeconds = 60): Promise<string> {
  return getSignedUrl(
    getS3().client,
    new GetObjectCommand({ ...object, ResponseContentDisposition: attachmentContentDisposition(filename) }),
    { expiresIn: expiresInSeconds },
  );
}
