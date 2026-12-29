ALTER TABLE "token" RENAME COLUMN "key" TO "key_hash";--> statement-breakpoint
UPDATE "token" SET "key_hash" = encode(sha256(convert_to(lower("key_hash"), 'UTF8')), 'hex');
