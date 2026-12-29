import type { PublicEmbedFile } from '@/libs/oembed';
import { buildViewUrl } from '@/libs/view-link';

// Server-only: reaches the database and egress. Never import this
// from a client route directly — go through getPublicEmbedFile (server fn).
export async function findPublicEmbedFile(id: string): Promise<PublicEmbedFile | null> {
  const [{ getEmbeddableFile }, { getCDNImage }, { getPublicOrigin }, { linkThumbnailUrl }] = await Promise.all([
    import('@/db/queries/delivery'),
    import('@/libs/utils'),
    import('@/libs/request-origin'),
    import('@/libs/file-urls'),
  ]);

  const file = await getEmbeddableFile(id);
  if (!file) return null;

  const origin = getPublicOrigin();
  const { recordEgress } = await import('@/libs/egress/record');
  void recordEgress({ ownerId: file.ownerId, bytes: file.size }).catch(() => undefined);
  return {
    id: file.id,
    title: file.title,
    contentType: file.contentType,
    size: file.size ?? null,
    cdnUrl: getCDNImage(`/${file.ownerId}/${file.url}`),
    thumbnailUrl: linkThumbnailUrl({ ...file, private: false }),
    viewUrl: buildViewUrl(origin, file),
    embedUrl: `${origin}/embed/${file.id}`,
    ownerName: file.ownerName,
    metadata: file.metadata
      ? {
          artist: file.metadata.artist,
          duration: file.metadata.duration,
          width: file.metadata.width,
          height: file.metadata.height,
        }
      : null,
  };
}
