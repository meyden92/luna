import { getStoredFile } from '@/db/queries/files';
import type { GenerationOutput } from '@/db/queries/generations';
import { fileLocation, mainBucketObject, type ObjectLocation } from '@/libs/S3Helper';

/** The object of an unexpired Output: its own, or once saved to Files the file's, which moves with the file's privacy. */
export async function outputLocation(output: Pick<GenerationOutput, 's3Key' | 'savedFileId'>): Promise<ObjectLocation> {
  const file = output.savedFileId ? await getStoredFile(output.savedFileId) : undefined;
  return file ? fileLocation(file) : mainBucketObject(output.s3Key);
}
