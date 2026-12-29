import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import sharp from 'sharp';
import { createRendition, findRenditionByParamHash, touchRendition } from '@/db/queries/delivery';
import { getPlatformSettings } from '@/db/queries/platform-settings';
import type { JsonValue } from '@/db/schema/json';
import { deriveSigningKey } from '@/libs/crypto/signing-keys';
import { canonicalRenditionParams, type RenditionParams } from '@/libs/rendition-params';
import { fileLocation, getS3, objectPlacement } from '@/libs/S3Helper';
import { renderStoragePath } from '@/libs/storage-paths';
import { getConfig } from '@/libs/vault/vault';

const PRIVATE_RENDITION_TTL_MS = 15 * 60_000;

export function renditionParamHash(fileId: string, canonicalParams: string): string {
  return createHash('sha256').update(`${fileId}:${canonicalParams}`).digest('hex');
}

export function signRendition(fileId: string, canonicalParams: string, expiresAt?: number): string {
  return createHmac('sha256', renditionSecret())
    .update(`${fileId}:${canonicalParams}:${expiresAt ?? ''}`)
    .digest('base64url');
}

export function verifyRenditionSignature(
  fileId: string,
  canonicalParams: string,
  signature: string | null,
  expiresAt: string | null,
): boolean {
  if (!signature) return false;
  const exp = Number(expiresAt);
  if (!Number.isInteger(exp) || exp <= Date.now()) return false;
  const expected = signRendition(fileId, canonicalParams, exp);
  const expectedBuffer = Buffer.from(expected, 'base64url');
  const actualBuffer = Buffer.from(signature, 'base64url');
  return expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer);
}

export function buildRenditionUrl(fileId: string, params: RenditionParams, needsSignature: boolean): string {
  const canonical = canonicalRenditionParams(params);
  const exp = Date.now() + PRIVATE_RENDITION_TTL_MS;
  const query = needsSignature ? `?exp=${exp}&sig=${encodeURIComponent(signRendition(fileId, canonical, exp))}` : '';
  return `/cdn/${encodeURIComponent(fileId)}/${encodeURIComponent(canonical)}${query}`;
}

type RenditionSource = { id: string; ownerId: string; url: string; private: boolean; inPrivateBucket: boolean };

const paramHashOf = (file: RenditionSource, params: RenditionParams) => renditionParamHash(file.id, canonicalRenditionParams(params));

/** The cached rendition, or undefined when it has to be made. */
export async function findRendition(file: RenditionSource, params: RenditionParams) {
  const existing = await findRenditionByParamHash(paramHashOf(file, params));
  if (existing) void touchRendition(existing.id).catch(() => undefined);
  return existing;
}

/** Makes a rendition and caches it. Only the app serves renditions, so they are stored privately whatever the file is. */
export async function makeRendition(file: RenditionSource, params: RenditionParams) {
  const paramHash = paramHashOf(file, params);
  const { client } = getS3();
  const original = await client.send(new GetObjectCommand(fileLocation(file)));
  const source = Buffer.from(await original.Body!.transformToByteArray());
  const transformed = await transformImage(source, params);
  const { renditionPath } = await getPlatformSettings();
  const s3Key = renderStoragePath<'renditionPath'>(renditionPath, {
    userId: file.ownerId,
    fileId: file.id,
    hash: paramHash,
    ext: params.fmt,
  });

  const { inPrivateBucket, ...placement } = objectPlacement(true);
  await new Upload({
    client,
    params: {
      ...placement,
      Key: s3Key,
      Body: transformed.buffer,
      ContentType: transformed.contentType,
    },
  }).done();

  return createRendition({
    sourceFileId: file.id,
    paramHash,
    // Optional params are `undefined` rather than absent; jsonb serialisation
    // drops them, exactly as Prisma's InputJsonValue cast did.
    params: params as unknown as JsonValue,
    s3Key,
    contentType: transformed.contentType,
    size: transformed.buffer.byteLength,
    width: transformed.width,
    height: transformed.height,
    private: file.private,
    inPrivateBucket,
  });
}

async function transformImage(source: Buffer, params: RenditionParams) {
  let pipeline = sharp(source, { animated: false }).autoOrient().rotate(params.rot);
  if (params.w || params.h) {
    pipeline = pipeline.resize({
      width: params.w,
      height: params.h,
      fit: params.fit,
      withoutEnlargement: true,
    });
  }

  if (params.fmt === 'avif') pipeline = pipeline.avif({ quality: params.q });
  else if (params.fmt === 'webp') pipeline = pipeline.webp({ quality: params.q });
  else if (params.fmt === 'jpeg') pipeline = pipeline.jpeg({ quality: params.q, mozjpeg: true });
  else pipeline = pipeline.png({ quality: params.q });

  const buffer = await pipeline.toBuffer();
  const metadata = await sharp(buffer).metadata();
  return {
    buffer,
    width: metadata.width ?? null,
    height: metadata.height ?? null,
    contentType: `image/${params.fmt}`,
  };
}

function renditionSecret(): Buffer {
  return deriveSigningKey('rendition-url', getConfig('RENDITION_SIGNING_SECRET'));
}
