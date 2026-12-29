-- Only a moderation case may quarantine a file.
UPDATE "file" SET "moderation_status" = 'clear', "updated_at" = now()
WHERE lower("moderation_status") = 'quarantined'
	AND NOT EXISTS (SELECT 1 FROM "moderation_case" WHERE "moderation_case"."file_id" = "file"."id");
