ALTER TABLE "file" ADD COLUMN "in_private_bucket" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "thumbnail_key" text;--> statement-breakpoint
ALTER TABLE "file_rendition" ADD COLUMN "in_private_bucket" boolean DEFAULT false NOT NULL;