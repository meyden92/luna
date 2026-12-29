import { CopyObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, HeadObjectCommand, PutObjectAclCommand } from '@aws-sdk/client-s3';
import { listRenditionsOfFiles } from '@/db/queries/delivery';
import { getStoredFile, setFileInPrivateBucket } from '@/db/queries/files';
import { deleteFileRenditions } from '@/db/queries/tasks';
import { createLogger } from '@/libs/logger';
import { withFileLock } from './file-lock';
import { bucketName, fileS3Key, getS3, type ObjectLocation, objectPlacement } from './S3Helper';

const log = createLogger('storage');

/** The columns that say where a file's objects are. */
export type StoredFile = { id: string; ownerId: string; url: string; thumbnailKey: string | null; inPrivateBucket: boolean };

const MAX_KEYS_PER_DELETE = 1000;

function isMissingObject(error: unknown): boolean {
  return error instanceof Error && error.name === 'NoSuchKey';
}

/** A CopySource is a URL path, so everything but its slashes is encoded. */
export function copySource({ Bucket, Key }: ObjectLocation): string {
  return `${Bucket}/${Key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Makes a file's objects reachable by their direct link, or takes them offline.
 * Safe to repeat, also after an interruption. Throws `NoSuchKey` when the
 * original is gone, and whenever a file that should be offline may still be reachable.
 */
export function setFileAccess(fileId: string, isPrivate: boolean): Promise<void> {
  return withFileLock(fileId, () => applyFileAccess(fileId, isPrivate));
}

/** `setFileAccess` for a caller that holds the file's lock. */
export async function applyFileAccess(fileId: string, isPrivate: boolean): Promise<void> {
  const file = await getStoredFile(fileId);
  if (!file) throw new Error(`File ${fileId} does not exist`);
  // The original last: when it is gone, its Thumbnail still has to go offline.
  const original = fileS3Key(file.ownerId, file.url);
  const keys = file.thumbnailKey ? [file.thumbnailKey, original] : [original];
  if (isPrivate) await dropPublicRenditions(file.id);

  if (file.inPrivateBucket === objectPlacement(isPrivate).inPrivateBucket) {
    if (!file.inPrivateBucket) await setAcl(keys, isPrivate);
  } else if (isPrivate) {
    await moveToPrivateBucket(file, keys);
  } else {
    await moveToPublicBucket(file, keys);
  }
}

async function dropPublicRenditions(fileId: string): Promise<void> {
  const renditions = (await listRenditionsOfFiles([fileId])).filter((rendition) => !rendition.inPrivateBucket);
  const deleted = await deleteRenditions(renditions);
  if (deleted < renditions.length) throw new Error(`Cached renditions of file ${fileId} could not be deleted`);
}

async function setAcl(keys: string[], isPrivate: boolean): Promise<void> {
  const { Bucket, ACL } = objectPlacement(isPrivate);
  for (const Key of keys) {
    await getS3()
      .client.send(new PutObjectAclCommand({ Bucket, Key, ACL }))
      .catch((error: unknown) => ignoreMissingThumbnail(error, Key, keys));
  }
}

/** The database learns of the move last, so an interrupted one is still pending there and gets finished by the next call. */
async function moveToPrivateBucket(file: StoredFile, keys: string[]): Promise<void> {
  const { client } = getS3();
  const original = keys.at(-1)!;
  const from = bucketName(false);
  try {
    await copyObjects(keys, from, objectPlacement(true));
  } catch (error) {
    if (!isMissingObject(error)) throw error;
    if (!(await objectExists({ Bucket: bucketName(true), Key: original }))) {
      if (file.thumbnailKey) await client.send(new DeleteObjectCommand({ Bucket: from, Key: file.thumbnailKey }));
      throw error;
    }
  }
  for (const Key of keys) await client.send(new DeleteObjectCommand({ Bucket: from, Key }));
  await setFileInPrivateBucket(file.id, true);
}

/** The private copies go last: until the database points at the public ones they are the file. */
async function moveToPublicBucket(file: StoredFile, keys: string[]): Promise<void> {
  const from = bucketName(true);
  const target = objectPlacement(false);
  try {
    await copyObjects(keys, from, target);
    await setFileInPrivateBucket(file.id, false);
  } catch (error) {
    await deleteQuietly(target.Bucket, keys);
    throw error;
  }
  await deleteQuietly(from, keys);
}

async function copyObjects(keys: string[], from: string, { Bucket, ACL }: ReturnType<typeof objectPlacement>): Promise<void> {
  for (const Key of keys) {
    await getS3()
      .client.send(new CopyObjectCommand({ Bucket, Key, CopySource: copySource({ Bucket: from, Key }), ACL }))
      .catch((error: unknown) => ignoreMissingThumbnail(error, Key, keys));
  }
}

function ignoreMissingThumbnail(error: unknown, key: string, keys: string[]): void {
  if (key === keys.at(-1) || !isMissingObject(error)) throw error;
}

async function objectExists(object: ObjectLocation): Promise<boolean> {
  try {
    await getS3().client.send(new HeadObjectCommand({ ...object }));
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === 'NotFound') return false;
    throw error;
  }
}

/**
 * Deletes everything stored for files for good: originals, Thumbnails and cached
 * renditions. Returns the files storage kept an object of, by id, each with the reason.
 */
export async function deleteFileObjects(files: StoredFile[]): Promise<Map<string, string>> {
  const renditions = await listRenditionsOfFiles(files.map((file) => file.id));
  const objects = [
    ...files.map((file) => ({ fileId: file.id, inPrivateBucket: file.inPrivateBucket, Key: fileS3Key(file.ownerId, file.url) })),
    ...files.flatMap((file) =>
      file.thumbnailKey ? [{ fileId: file.id, inPrivateBucket: file.inPrivateBucket, Key: file.thumbnailKey }] : [],
    ),
    ...renditions.map((rendition) => ({
      fileId: rendition.sourceFileId,
      inPrivateBucket: rendition.inPrivateBucket,
      Key: rendition.s3Key,
    })),
  ];

  const kept = new Map<string, string>();
  for (const inPrivateBucket of [false, true]) {
    const inBucket = objects.filter((object) => object.inPrivateBucket === inPrivateBucket);
    for (let i = 0; i < inBucket.length; i += MAX_KEYS_PER_DELETE) {
      const batch = inBucket.slice(i, i + MAX_KEYS_PER_DELETE);
      try {
        const result = await getS3().client.send(
          new DeleteObjectsCommand({
            Bucket: bucketName(inPrivateBucket),
            Delete: { Objects: batch.map(({ Key }) => ({ Key })), Quiet: true },
          }),
        );
        for (const { Key, Message } of result.Errors ?? []) {
          const object = batch.find((candidate) => candidate.Key === Key);
          if (object) kept.set(object.fileId, `${Key}: ${Message}`);
        }
      } catch (error) {
        for (const { fileId } of batch) kept.set(fileId, error instanceof Error ? error.message : 'Unknown error');
      }
    }
  }
  await deleteFileRenditions(renditions.filter((rendition) => !kept.has(rendition.sourceFileId)).map((rendition) => rendition.id));
  return kept;
}

/** Deletes cached renditions, which the next request makes again. Returns how many went; what storage kept stays recorded. */
export async function deleteRenditions(renditions: { id: string; s3Key: string; inPrivateBucket: boolean }[]): Promise<number> {
  const deleted: string[] = [];
  for (const { id, s3Key, inPrivateBucket } of renditions) {
    try {
      await getS3().client.send(new DeleteObjectCommand({ Bucket: bucketName(inPrivateBucket), Key: s3Key }));
      deleted.push(id);
    } catch (error) {
      log.error('Deleting a rendition failed', { key: s3Key, error });
    }
  }
  return deleteFileRenditions(deleted);
}

async function deleteQuietly(Bucket: string, keys: string[]): Promise<void> {
  for (const Key of keys) {
    await getS3()
      .client.send(new DeleteObjectCommand({ Bucket, Key }))
      .catch((error) => log.error('Deleting a leftover copy failed', { bucket: Bucket, key: Key, error }));
  }
}
