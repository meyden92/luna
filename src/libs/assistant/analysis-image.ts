import { GetObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { isHeldByModeration } from '@/db/queries/moderation';
import { fileS3Key, getS3 } from '@/libs/S3Helper';

/** The vendor scales anything larger down to this long edge itself, so sending more only costs upload time. */
const ANALYSIS_LONG_EDGE_PX = 1568;

/**
 * A file's original from storage as the JPEG the Assistant looks at: upright,
 * at most 1568 px on the long edge, the first frame of an animation, and
 * transparency on white. Nothing is stored. Every image the Assistant gets
 * passes through here, so this refuses a file moderation holds.
 */
export async function analysisImage(file: { id: string; ownerId: string; url: string; title: string }): Promise<Buffer> {
  if (await isHeldByModeration(file.id)) throw new Error(`“${file.title}” may not be sent to the Assistant: moderation holds it.`);
  const { client, bucket } = getS3();
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: fileS3Key(file.ownerId, file.url) }));
  if (!object.Body) throw new Error('Empty S3 response body');
  const original = Buffer.from(await object.Body.transformToByteArray());
  return sharp(original, { animated: false })
    .rotate()
    .resize({ width: ANALYSIS_LONG_EDGE_PX, height: ANALYSIS_LONG_EDGE_PX, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer();
}
