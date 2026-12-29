import type { SQL } from 'drizzle-orm';
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, isNull, lte, not, notExists, or, sql, sum } from 'drizzle-orm';
import { type FileKind, isMediaKind, type StorageKind } from '@/libs/file-kinds';
import { mergeTags } from '@/libs/file-tags';
import { type AuditHandle, updatedPairs, writeAuditLog, writeAuditLogs } from '../audit';
import { db, type Tx } from '../client';
import { file, fileAnalysis, fileMetadata, folder } from '../schema/files';
import { generation, generationOutput } from '../schema/studio';
import { containsInsensitive } from './like';
import { ensureStorageQuotaAvailable } from './storage';

/**
 * Query module for files (issue #15). Call sites import these functions and
 * never the `db` handle — that boundary is what makes "no Prisma imports
 * remain" provable rather than assumed, gives the collation remedies one
 * reviewable place each instead of ~200 inline reads, and makes audited writes
 * unforgettable because the audit call lives inside the write function.
 *
 * Functions take the handle last and default it to the module's own `db`, so a
 * caller composes a write into its transaction by passing `tx` and otherwise
 * passes nothing. The exception is `getFileWithOwner`, which uses the relational
 * query API: that must be called on the concrete `db` handle, because a
 * `Db | Tx` union widens jsonb columns back to `unknown` and TanStack Start then
 * refuses to serialise the row.
 */

/**
 * Hex hashes are normalised here rather than relying on the column type.
 * MariaDB's utf8mb4_unicode_ci matched case-insensitively; Postgres `text` does
 * not, and issue #23 showed the moderation denylist then fails OPEN. Normalising
 * in one reviewable place beats remembering `citext` at each site.
 */
export function normaliseHash(hash: string): string {
  return hash.toLowerCase();
}

/**
 * Hashes must be normalised on the WRITE path too, not just on read. Proven by
 * the reference slice: with a value stored uppercase, a case-normalised *read*
 * still returns zero rows. Normalising one side is a silent half-fix, which is
 * the failure mode issue #23 warned about.
 */
export function normaliseFileHashes<T extends { sha256?: string | null; md5?: string | null; phash?: string | null }>(values: T): T {
  return {
    ...values,
    sha256: values.sha256 ? normaliseHash(values.sha256) : values.sha256,
    md5: values.md5 ? normaliseHash(values.md5) : values.md5,
    phash: values.phash ? normaliseHash(values.phash) : values.phash,
  };
}

export type GalleryFilters = {
  cursor?: string;
  limit?: number;
  search?: string;
  startDate?: string;
  endDate?: string;
  fileType?: FileKind;
  fileTypeOperator?: 'is' | 'is not';
  folderId?: string | null;
  privacy?: 'public' | 'private';
  /** Only images that have no Analysis. */
  analysis?: 'missing';
  tags?: string[];
  tagsOperator?: 'is' | 'is not' | 'one of' | 'none of';
  excludeFoldered?: boolean;
  sortBy?: 'createdAt' | 'updatedAt' | 'name' | 'size';
  sortDirection?: 'asc' | 'desc';
};

const SORT_COLUMNS = {
  createdAt: file.createdAt,
  updatedAt: file.updatedAt,
  name: file.title,
  size: file.size,
} as const;

/**
 * Everything that narrows the gallery except the cursor — shared so the page
 * query and the total count cannot drift apart. The head used to read "30+"
 * beside a sidebar total of 4256 precisely because they were computed
 * differently.
 *
 * A core select rather than the relational API: the filter set needs OR-groups
 * and negation the relational `where` DSL cannot express.
 */
function galleryConditions(ownerId: string, filters: GalleryFilters): (SQL | undefined)[] {
  const { search, startDate, endDate, fileType, fileTypeOperator, folderId, privacy, analysis, tags, tagsOperator, excludeFoldered } =
    filters;

  const conditions: (SQL | undefined)[] = [eq(file.ownerId, ownerId), eq(file.isDeleted, false)];

  if (folderId) conditions.push(eq(file.folderId, folderId));
  else if (excludeFoldered) conditions.push(sql`${file.folderId} IS NULL`);

  if (search) {
    const analysisMatches = db
      .select({ one: sql`1` })
      .from(fileAnalysis)
      .where(
        and(
          eq(fileAnalysis.fileId, file.id),
          or(containsInsensitive(fileAnalysis.description, search), containsInsensitive(fileAnalysis.text, search)),
        ),
      );
    conditions.push(or(containsInsensitive(file.title, search), containsInsensitive(file.tags, search), exists(analysisMatches)));
  }
  if (startDate) conditions.push(gte(file.createdAt, new Date(startDate)));
  if (endDate) conditions.push(lte(file.createdAt, new Date(endDate)));

  if (fileType) {
    const negated = fileTypeOperator === 'is not';
    const byKind = {
      image: ilike(file.contentType, 'image/%'),
      video: ilike(file.contentType, 'video/%'),
      audio: ilike(file.contentType, 'audio/%'),
      model3d: ilike(file.contentType, 'model/gltf%'),
    };
    // 'file' is the toolbar's "Documents": none of the recognised media kinds,
    // so it matches the same expression with its polarity inverted.
    const matcher = fileType === 'file' ? or(...Object.values(byKind)) : byKind[fileType];
    const wantsMatch = fileType === 'file' ? negated : !negated;
    conditions.push(wantsMatch ? matcher : not(matcher as SQL));
  }

  if (privacy) conditions.push(eq(file.private, privacy === 'private'));

  if (analysis === 'missing') {
    conditions.push(
      ilike(file.contentType, 'image/%'),
      notExists(db.select({ one: sql`1` }).from(fileAnalysis).where(eq(fileAnalysis.fileId, file.id))),
    );
  }

  const tagList = (tags ?? []).map((tag) => tag.trim()).filter(Boolean);
  if (tagList.length > 0) {
    const anyTag = or(...tagList.map((tag) => containsInsensitive(file.tags, tag)));
    const negated = tagsOperator === 'is not' || tagsOperator === 'none of';
    conditions.push(negated ? not(anyTag as SQL) : anyTag);
  }

  return conditions;
}

/**
 * How many files the current scope and filters match, regardless of how many
 * pages have been loaded. This is what the page head counts.
 */
export async function countGallery(ownerId: string, filters: GalleryFilters, handle: AuditHandle = db): Promise<number> {
  const [row] = await handle
    .select({ total: count() })
    .from(file)
    .where(and(...galleryConditions(ownerId, filters)));
  return row?.total ?? 0;
}

/**
 * One page of the gallery — the heaviest query in the application.
 *
 * The keyset cursor is written explicitly to keep using the composite index
 * `file_ownerId_isDeleted_createdAt_id_idx`: Prisma's offset-style `cursor` +
 * `skip: 1` became a row-value comparison against the cursor row's sort key.
 * That is the same result and it stays on the index, where a growing OFFSET
 * would not.
 */
export async function listGallery(ownerId: string, filters: GalleryFilters, handle: AuditHandle = db) {
  const { cursor, limit = 10, sortBy = 'createdAt', sortDirection = 'desc' } = filters;

  const conditions = galleryConditions(ownerId, filters);
  const sortColumn = SORT_COLUMNS[sortBy] ?? file.createdAt;
  const descending = sortDirection === 'desc';

  if (cursor) {
    // Row-value comparison, so the pair (sortColumn, id) is compared as a tuple
    // and ties on the sort column cannot drop or repeat a row across pages.
    const cursorRow = sql`(SELECT ${sortColumn} FROM ${file} WHERE ${file.id} = ${cursor})`;
    conditions.push(
      descending
        ? sql`(${sortColumn}, ${file.id}) < (${cursorRow}, ${cursor})`
        : sql`(${sortColumn}, ${file.id}) > (${cursorRow}, ${cursor})`,
    );
  }

  const direction = descending ? desc : asc;
  const rows = await handle
    .select({
      id: file.id,
      title: file.title,
      createdAt: file.createdAt,
      ownerId: file.ownerId,
      folderId: file.folderId,
      tags: file.tags,
      url: file.url,
      private: file.private,
      thumbnailKey: file.thumbnailKey,
      size: file.size,
      contentType: file.contentType,
      originalName: file.originalName,
      analysis: { description: fileAnalysis.description, text: fileAnalysis.text },
      metadata: { width: fileMetadata.width, height: fileMetadata.height, duration: fileMetadata.duration },
      folder: { id: folder.id, name: folder.name, color: folder.color },
    })
    .from(file)
    .leftJoin(fileMetadata, eq(fileMetadata.fileId, file.id))
    .leftJoin(folder, eq(folder.id, file.folderId))
    .leftJoin(fileAnalysis, eq(fileAnalysis.fileId, file.id))
    .where(and(...conditions))
    .orderBy(direction(sortColumn), direction(file.id))
    .limit(limit + 1);

  const hasNextPage = rows.length > limit;
  const files = hasNextPage ? rows.slice(0, limit) : rows;
  return { files, nextCursor: hasNextPage ? (files[files.length - 1]?.id ?? null) : null };
}

/** One active file the owner owns, or undefined. */
export async function getOwnedFile(id: string, ownerId: string, handle: AuditHandle = db) {
  const [row] = await handle
    .select()
    .from(file)
    .where(and(eq(file.id, id), eq(file.ownerId, ownerId)));
  return row;
}

/** Where one file's objects are, in whatever state the file is. */
export async function getStoredFile(id: string, handle: AuditHandle = db) {
  const [row] = await handle
    .select({
      id: file.id,
      ownerId: file.ownerId,
      url: file.url,
      thumbnailKey: file.thumbnailKey,
      inPrivateBucket: file.inPrivateBucket,
    })
    .from(file)
    .where(eq(file.id, id));
  return row;
}

/** Records which bucket holds a file's objects. Unaudited: it follows from the audited change of privacy or deletion. */
export async function setFileInPrivateBucket(id: string, inPrivateBucket: boolean, handle: AuditHandle = db): Promise<void> {
  await handle.update(file).set({ inPrivateBucket }).where(eq(file.id, id));
}

type ThumbnailTarget = { id: string; private: boolean; inPrivateBucket: boolean };

/** The file, as long as it is neither deleted nor changed in privacy or bucket. */
const unchangedFile = ({ id, private: isPrivate, inPrivateBucket }: ThumbnailTarget) =>
  and(eq(file.id, id), eq(file.isDeleted, false), eq(file.private, isPrivate), eq(file.inPrivateBucket, inPrivateBucket));

/** Whether a Thumbnail made for the file as given still belongs to it. */
export async function acceptsThumbnail(target: ThumbnailTarget): Promise<boolean> {
  const rows = await db.select({ id: file.id }).from(file).where(unchangedFile(target));
  return rows.length > 0;
}

/**
 * Records a file's Thumbnail. False when the file was deleted, or its privacy
 * or bucket changed, while the Thumbnail was made. Unaudited, a derived artifact.
 */
export async function setThumbnailKey(
  { thumbnailKey, ...target }: ThumbnailTarget & { thumbnailKey: string },
  handle: AuditHandle = db,
): Promise<boolean> {
  const updated = await handle.update(file).set({ thumbnailKey }).where(unchangedFile(target)).returning({ id: file.id });
  return updated.length > 0;
}

/** A file with its owner and optional folder — the dominant include shape. */
export function getFileWithOwner(id: string) {
  return db.query.file.findFirst({ where: { id }, with: { owner: true, folder: true } });
}

/** The owner's active files among `ids`. Used before any bulk mutation. */
export async function listOwnedActiveFiles(ids: string[], ownerId: string, handle: AuditHandle = db) {
  if (ids.length === 0) return [];
  return handle
    .select()
    .from(file)
    .where(and(inArray(file.id, ids), eq(file.ownerId, ownerId), eq(file.isDeleted, false)));
}

/** The owner's live files created within a range, id and title only. */
export function listOwnedFilesInRange({ ownerId, from, to }: { ownerId: string; from: Date; to: Date }, handle: AuditHandle = db) {
  return handle
    .select({ id: file.id, title: file.title })
    .from(file)
    .where(and(eq(file.ownerId, ownerId), eq(file.isDeleted, false), gte(file.createdAt, from), lte(file.createdAt, to)));
}

/** Exact hash lookup, case-normalised. Mirrors the moderation gate's shape. */
export function findBySha256(sha256: string, handle: AuditHandle = db) {
  return handle
    .select({ id: file.id })
    .from(file)
    .where(eq(file.sha256, normaliseHash(sha256)));
}

/** Total bytes and file count for an owner — an aggregate, so a core select. */
/**
 * Bytes per media kind, for the Storage bar. One grouped aggregate rather than
 * summing the rows the gallery happens to have loaded — which could only ever
 * report a floor.
 */
export async function storageByKind(ownerId: string, handle: AuditHandle = db): Promise<Record<StorageKind, number>> {
  const kind = sql<string>`case when ${file.contentType} ilike 'model/gltf%' then 'model3d' else split_part(${file.contentType}, '/', 1) end`;
  const rows = await handle
    .select({ kind, bytes: sum(file.size) })
    .from(file)
    .where(and(eq(file.ownerId, ownerId), eq(file.isDeleted, false)))
    .groupBy(kind);

  const totals: Record<StorageKind, number> = { image: 0, video: 0, audio: 0, model3d: 0, other: 0 };
  for (const row of rows) {
    totals[isMediaKind(row.kind) ? row.kind : 'other'] += Number(row.bytes ?? 0);
  }
  return totals;
}

/**
 * Bytes an owner holds against the quota: their live files plus their Studio
 * Outputs that are neither expired nor saved (a saved one is counted as its file).
 */
export async function storageUsage(ownerId: string, handle: AuditHandle = db) {
  const [row] = await handle
    .select({ totalBytes: sum(file.size), fileCount: count() })
    .from(file)
    .where(and(eq(file.ownerId, ownerId), eq(file.isDeleted, false)));
  const [outputs] = await handle
    .select({ totalBytes: sum(generationOutput.sizeBytes) })
    .from(generationOutput)
    .innerJoin(generation, eq(generation.id, generationOutput.generationId))
    .where(and(eq(generation.userId, ownerId), isNull(generationOutput.expiredAt), isNull(generationOutput.savedFileId)));
  return { totalBytes: Number(row?.totalBytes ?? 0) + Number(outputs?.totalBytes ?? 0), fileCount: Number(row?.fileCount ?? 0) };
}

/**
 * Updates a file the owner owns, auditing the change. Returns the updated row.
 *
 * `updatedAt` is set here because Prisma applied `@updatedAt` at query level
 * rather than in the database, so the data-access layer owns it now (issue #23).
 */
export async function updateOwnedFile(
  {
    id,
    ownerId,
    values,
  }: {
    id: string;
    ownerId: string;
    values: Partial<typeof file.$inferInsert>;
  },
  userId: string | null,
  handle: AuditHandle = db,
) {
  const before = await getOwnedFile(id, ownerId, handle);
  if (!before) return undefined;

  const [after] = await handle
    .update(file)
    .set({ ...normaliseFileHashes(values), updatedAt: new Date() })
    .where(and(eq(file.id, id), eq(file.ownerId, ownerId)))
    .returning();

  if (after) await writeAuditLog(handle, { model: 'File', action: 'update', before, after, userId });
  return after;
}

/**
 * Adds `tags` to a file's current tags through the audited update. The row
 * stays locked from reading its tags to writing them, the same way an Analysis
 * is saved, so tags written meanwhile (the Assistant's keywords, say) are kept
 * rather than overwritten. Returns the merged tags, or undefined when the file
 * is not the owner's.
 */
export async function addOwnedFileTags({ id, ownerId, tags }: { id: string; ownerId: string; tags: string[] }, userId: string | null) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ tags: file.tags })
      .from(file)
      .where(and(eq(file.id, id), eq(file.ownerId, ownerId)))
      .for('update');
    if (!current) return undefined;
    const merged = mergeTags(current.tags, tags);
    await updateOwnedFile({ id, ownerId, values: { tags: merged } }, userId, tx);
    return merged;
  });
}

/**
 * Soft-deletes files, setting the flag and the timestamp together, and audits
 * each one. Returns the rows as they were before deletion, which is what the
 * callers hand back to the client.
 */
export async function softDeleteFiles(ids: string[], ownerId: string, userId: string | null, handle: AuditHandle = db) {
  const before = await listOwnedActiveFiles(ids, ownerId, handle);
  if (before.length === 0) return [];

  const deletedAt = new Date();
  const after = await handle
    .update(file)
    .set({ isDeleted: true, deletedAt, updatedAt: deletedAt })
    .where(
      and(
        inArray(
          file.id,
          before.map((row) => row.id),
        ),
        eq(file.ownerId, ownerId),
        eq(file.isDeleted, false),
      ),
    )
    .returning();

  await writeAuditLogs(handle, 'File', 'update', updatedPairs(before, after), userId);
  return before;
}

/** Moves files into a folder, or out of one when `folderId` is null. Audited. */
export async function moveFilesToFolder(
  { ids, ownerId, folderId }: { ids: string[]; ownerId: string; folderId: string | null },
  userId: string | null,
  handle: AuditHandle = db,
) {
  const before = await listOwnedActiveFiles(ids, ownerId, handle);
  if (before.length === 0) return { updated: 0, folderId };

  const after = await handle
    .update(file)
    .set({ folderId, updatedAt: new Date() })
    .where(
      and(
        inArray(
          file.id,
          before.map((row) => row.id),
        ),
        eq(file.ownerId, ownerId),
      ),
    )
    .returning();

  await writeAuditLogs(handle, 'File', 'update', updatedPairs(before, after), userId);
  return { updated: after.length, folderId };
}

/** Clears the folder from every file in it. Used when a folder is deleted. */
export async function detachFilesFromFolder(folderId: string, ownerId: string, userId: string | null, handle: AuditHandle = db) {
  const before = await handle
    .select()
    .from(file)
    .where(and(eq(file.folderId, folderId), eq(file.ownerId, ownerId)));
  if (before.length === 0) return 0;

  const after = await handle
    .update(file)
    .set({ folderId: null, updatedAt: new Date() })
    .where(and(eq(file.folderId, folderId), eq(file.ownerId, ownerId)))
    .returning();

  await writeAuditLogs(handle, 'File', 'update', updatedPairs(before, after), userId);
  return after.length;
}

/**
 * One image file the owner owns, with its pixel dimensions — the beautifier's
 * source read.
 */
export function getOwnedImageFile(id: string, ownerId: string) {
  return db.query.file.findFirst({
    where: { id, ownerId, isDeleted: false },
    with: { metadata: { columns: { width: true, height: true } } },
  });
}

/**
 * Inserts a file the server produced (e.g. a beautifier save), taking the
 * storage quota in the same transaction.
 *
 * Admission control and the insert it guards MUST share one transaction: the
 * quota read takes a row lock, and a lock released before the insert would let
 * two concurrent saves both see the same free space and both fit.
 *
 * Short-lived by construction — the S3 upload happens before it opens, so no
 * transaction is ever held across a network round trip or across an SSE stream.
 *
 * `quota: 'already-counted'` skips admission for bytes the quota already holds:
 * a Studio Output saved to Files moves its bytes from the Output to the file.
 */
export async function createGeneratedFile(
  values: {
    ownerId: string;
    size: number;
    url: string;
    private: boolean;
    inPrivateBucket: boolean;
    tags: string;
    title: string;
    contentType: string;
    folderId?: string | null;
    dimensions?: { width: number; height: number; description: string };
  },
  userId: string | null,
  handle: AuditHandle = db,
  quota: 'check' | 'already-counted' = 'check',
) {
  const { dimensions, ...fileValues } = values;
  return handle.transaction(async (tx: Tx) => {
    if (quota === 'check') await ensureStorageQuotaAvailable(values.ownerId, values.size, tx);

    const [row] = await tx
      .insert(file)
      .values({ id: crypto.randomUUID(), ...fileValues, folderId: fileValues.folderId ?? null })
      .returning();
    if (!row) throw new Error('Failed to create file');

    if (dimensions) {
      await tx.insert(fileMetadata).values({
        id: crypto.randomUUID(),
        fileId: row.id,
        width: dimensions.width,
        height: dimensions.height,
        description: dimensions.description,
      });
    }

    await writeAuditLog(tx, { model: 'File', action: 'create', after: row, userId });
    return row;
  });
}
