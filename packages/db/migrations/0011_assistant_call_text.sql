ALTER TABLE "assistant_calls" ADD COLUMN "text_returned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_calls" ADD COLUMN "marked_at" timestamp with time zone;