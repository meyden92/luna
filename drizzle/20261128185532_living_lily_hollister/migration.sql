CREATE TABLE "file_analysis" (
	"id" text PRIMARY KEY,
	"file_id" text NOT NULL CONSTRAINT "file_analysis_fileId_key" UNIQUE,
	"description" text NOT NULL,
	"text" text NOT NULL,
	"set_title" text,
	"set_tags" jsonb NOT NULL,
	"language" text NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "token" ADD COLUMN "allow_assistant" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "assistant_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "assistant_language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "file_analysis" ADD CONSTRAINT "file_analysis_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE ON UPDATE CASCADE;