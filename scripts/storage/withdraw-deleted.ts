/**
 * Takes the direct storage links of every file in the recycle bin offline.
 *
 *   bun scripts/storage/withdraw-deleted.ts
 *
 * Deleting a file does this by itself; run it when objects in the recycle bin are public anyway. Safe to repeat.
 * It needs the app's full environment, so run it where the app runs.
 */
import { listDeletedFilesWithOwner } from '../../src/db/queries/admin';
import { withdrawObjects } from '../../src/libs/deleted-file-access';
import { ensureVaultLoaded } from '../../src/libs/vault/vault';

await ensureVaultLoaded();
const files = await listDeletedFilesWithOwner();
// `private: true` keeps a failed run from making any of them public again.
await withdrawObjects(files.map((file) => ({ ...file, private: true })));
console.log(`Withdrew the storage links of ${files.length} deleted file(s).`);
process.exit(0);
